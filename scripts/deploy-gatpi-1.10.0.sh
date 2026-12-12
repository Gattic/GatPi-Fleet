#!/usr/bin/env bash
# Deploy the GatPi 1.10.0 build to the live pi install.
#
# Order:
#   1. Stage the committed 1.10.0 tree in a temp dir on the same filesystem,
#      install from its package-lock, build, and verify the staged bundle.
#   2. Stop the two pi-GatPi-Fleet screen sessions and wait for their
#      processes to exit (SIGHUP, then SIGTERM/SIGKILL after a timeout).
#   3. Refresh the checkout's node_modules from package-lock.json, keeping the
#      old install for rollback.
#   4. Atomically rename the staged packages/coding-agent/dist into place.
#   5. Verify pi --version, pi --help, and the bundle hash; roll back on failure.
#
# It refuses to run inside a target screen and never restarts the sessions.
# Run it from a plain terminal, not from a pi session.
#
# Usage: deploy-gatpi-1.10.0.sh [--check] [--yes]

set -Eeuo pipefail
umask 022

REPO=${REPO:-/home/robert/GatPi}
EXPECTED_COMMIT=823b7be01171a5e009ce29b24b126364a209ac11
EXPECTED_VERSION=1.10.0
PKG=$REPO/packages/coding-agent
LIVE_DIST=$PKG/dist
PI_TARGET=$LIVE_DIST/bundle/cli.js
STAGE_PARENT=$REPO/.worktrees
SCREENS=(pi-GatPi-Fleet-55800625 pi-GatPi-Fleet-2556e91d)
MIN_FREE_KB=$((4 * 1024 * 1024))

MODE=deploy
ASSUME_YES=0

STAGE=
SRC=
STAGED_DIST=
STAGED_CLI_SHA=
DIST_BAK=
NM_BAK=
OLD_CLI_SHA=
NM_MOVED=0
NM_FRESH=0
SWAP_DONE=0
VERIFIED=0
ROLLED_BACK=0
SESSIONS_STOPPED=0
STOP_ATTEMPTED=0

log() { printf '%s %s\n' "$(date -Is)" "$*"; }

die() {
	printf 'ERROR: %s\n' "$*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
Usage: deploy-gatpi-1.10.0.sh [--check] [--yes]

  --check, --dry-run  verify preconditions and print the plan; change nothing
  --yes, -y           skip the "type deploy" confirmation
  -h, --help          show this help
EOF
}

for arg in "$@"; do
	case $arg in
	--check | --dry-run) MODE=check ;;
	--yes | -y) ASSUME_YES=1 ;;
	-h | --help)
		usage
		exit 0
		;;
	*) die "unknown option: $arg" ;;
	esac
done

screen_pid_for() {
	local name=$1
	screen -ls 2>/dev/null |
		sed -n "s/^[[:space:]]*\([0-9][0-9]*\)\.${name}[[:space:]].*/\1/p" |
		head -n 1
}

collect_descendants() {
	local pid=$1 child
	for child in $(pgrep -P "$pid" 2>/dev/null || true); do
		printf '%s\n' "$child"
		collect_descendants "$child"
	done
}

process_alive() {
	local pid=$1 stat
	kill -0 "$pid" 2>/dev/null || return 1
	stat=$(ps -o stat= -p "$pid" 2>/dev/null | tr -d '[:space:]')
	case $stat in
	'' | Z*) return 1 ;;
	*) return 0 ;;
	esac
}

assert_not_inside_screens() {
	local p=$$ pid
	while [ "$p" -gt 1 ]; do
		for pid in "${screen_pids[@]}"; do
			if [ "$p" = "$pid" ]; then
				die "refusing to run inside a target screen session (pid $pid); run from a plain terminal"
			fi
		done
		p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d '[:space:]')
		[ -n "$p" ] || break
	done
}

check_preconditions() {
	local name pid free_kb target
	command -v git >/dev/null || die "git is required"
	command -v screen >/dev/null || die "screen is required"
	command -v npm >/dev/null || die "npm is required"
	command -v node >/dev/null || die "node is required"
	command -v tar >/dev/null || die "tar is required"
	[ -d "$REPO" ] || die "$REPO does not exist"

	[ "$(git -C "$REPO" rev-parse HEAD)" = "$EXPECTED_COMMIT" ] ||
		die "$REPO is not at $EXPECTED_COMMIT (found $(git -C "$REPO" rev-parse --short HEAD))"
	[ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] ||
		die "$REPO has tracked changes; commit or discard them first"

	target=$(readlink -f "$(command -v pi)" 2>/dev/null || true)
	[ "$target" = "$PI_TARGET" ] ||
		die "pi resolves to ${target:-nothing}, expected $PI_TARGET"
	[ -f "$PI_TARGET" ] || die "missing $PI_TARGET"

	free_kb=$(df -Pk "$REPO" | awk 'NR == 2 { print $4 }')
	[ "${free_kb:-0}" -ge "$MIN_FREE_KB" ] ||
		die "need at least $((MIN_FREE_KB / 1024 / 1024)) GiB free under $REPO"

	screen_pids=()
	for name in "${SCREENS[@]}"; do
		pid=$(screen_pid_for "$name")
		if [ -n "$pid" ]; then
			screen_pids+=("$pid")
			log "found screen $name (pid $pid)"
		else
			log "screen $name is not running"
		fi
	done
	assert_not_inside_screens
}

print_plan() {
	cat <<EOF
Deploy plan
  repo:       $REPO
  commit:     $EXPECTED_COMMIT
  version:    $EXPECTED_VERSION
  pi:         $(command -v pi) -> $PI_TARGET
  live dist:  $LIVE_DIST
  screens:    ${SCREENS[*]}
  staging:    $STAGE_PARENT/.deploy-1.10.0.* (same filesystem, gitignored)
  steps:      stage build -> stop screens -> npm ci -> atomic dist swap -> verify
  rollback:   old dist and node_modules are kept in the staging dir
EOF
}

stage_build() {
	local iso version
	STAGE=$(mktemp -d "$STAGE_PARENT/.deploy-1.10.0.XXXXXX") ||
		die "cannot create a staging dir under $STAGE_PARENT"
	SRC=$STAGE/src
	mkdir -p "$SRC"

	log "exporting $EXPECTED_COMMIT to $SRC"
	git -C "$REPO" archive --format=tar "$EXPECTED_COMMIT" | tar -xf - -C "$SRC" ||
		die "git archive/tar failed"

	log "installing staged node_modules (npm ci --ignore-scripts)"
	(cd "$SRC" && npm ci --ignore-scripts --prefer-offline) ||
		die "staged npm ci failed; live install untouched"

	log "building staged dist"
	(cd "$SRC" && npm run build) ||
		die "staged build failed; live install untouched"

	STAGED_DIST=$SRC/packages/coding-agent/dist
	[ -f "$STAGED_DIST/bundle/cli.js" ] || die "staged bundle is missing"
	[ -f "$STAGED_DIST/cli.js" ] || die "staged dist/cli.js is missing"

	iso=$(mktemp -d)
	version=$(PI_CODING_AGENT_DIR="$iso" node "$STAGED_DIST/bundle/cli.js" --version) ||
		die "staged bundle failed --version"
	[ "$version" = "$EXPECTED_VERSION" ] ||
		die "staged bundle reports '$version', expected $EXPECTED_VERSION"
	PI_CODING_AGENT_DIR="$iso" node "$STAGED_DIST/bundle/cli.js" --help >/dev/null ||
		die "staged bundle failed --help"

	STAGED_CLI_SHA=$(sha256sum "$STAGED_DIST/bundle/cli.js" | awk '{print $1}')
	log "staged bundle OK: version $version, sha256 $STAGED_CLI_SHA"
}

stop_sessions() {
	local name pid child p alive deadline stopped_pids=()
	for name in "${SCREENS[@]}"; do
		pid=$(screen_pid_for "$name")
		if [ -z "$pid" ]; then
			log "screen $name is not running"
			continue
		fi
		log "stopping screen $name (pid $pid)"
		while IFS= read -r child; do
			stopped_pids+=("$child")
		done < <(collect_descendants "$pid")
		stopped_pids+=("$pid")
		screen -S "$name" -X quit || log "screen -X quit returned nonzero for $name"
	done

	if [ ${#stopped_pids[@]} -eq 0 ]; then
		log "no target screens were running"
		return 0
	fi

	deadline=$((SECONDS + 30))
	alive=1
	while [ "$SECONDS" -lt "$deadline" ]; do
		alive=0
		for p in "${stopped_pids[@]}"; do
			process_alive "$p" && alive=1
		done
		if [ "$alive" -eq 0 ]; then
			log "all target processes exited"
			break
		fi
		sleep 1
	done

	if [ "$alive" -ne 0 ]; then
		log "escalating to SIGTERM"
		for p in "${stopped_pids[@]}"; do kill -TERM "$p" 2>/dev/null || true; done
		sleep 5
		for p in "${stopped_pids[@]}"; do
			process_alive "$p" && kill -KILL "$p" 2>/dev/null || true
		done
		sleep 2
	fi

	for p in "${stopped_pids[@]}"; do
		process_alive "$p" && die "process $p did not exit; refusing to swap dist"
	done
	for name in "${SCREENS[@]}"; do
		pid=$(screen_pid_for "$name")
		[ -z "$pid" ] || die "screen $name is still running; refusing to swap dist"
	done
	log "all target screens and processes are gone"
}

refresh_node_modules() {
	local d rel
	NM_BAK=$STAGE/nm-bak
	mkdir -p "$NM_BAK/packages"

	log "moving live node_modules to $NM_BAK"
	mv "$REPO/node_modules" "$NM_BAK/node_modules" ||
		die "cannot move $REPO/node_modules"
	NM_MOVED=1
	for d in "$REPO"/packages/*/node_modules; do
		[ -d "$d" ] || continue
		rel=${d#"$REPO/"}
		mkdir -p "$NM_BAK/$(dirname "$rel")"
		mv "$d" "$NM_BAK/$rel" || die "cannot move $rel"
	done

	log "npm ci --ignore-scripts (per package-lock.json)"
	if ! (cd "$REPO" && npm ci --ignore-scripts --prefer-offline); then
		restore_node_modules
		die "npm ci failed; old node_modules restored; sessions remain stopped"
	fi
	NM_FRESH=1

	(cd "$REPO" && node -e '
		const fs = require("fs");
		const p = JSON.parse(fs.readFileSync("node_modules/@earendil-works/pi-ai/package.json", "utf8"));
		if (p.version !== "1.10.0") { console.error(p.version); process.exit(1); }
	') || die "refreshed node_modules does not resolve @earendil-works/pi-ai@1.10.0"
	log "node_modules refreshed"
}

restore_node_modules() {
	local d rel
	[ -n "$NM_BAK" ] && [ -d "$NM_BAK" ] || return 0
	log "restoring old node_modules"
	rm -rf "$REPO/node_modules"
	for d in "$REPO"/packages/*/node_modules; do
		[ -d "$d" ] && rm -rf "$d"
	done
	mv "$NM_BAK/node_modules" "$REPO/node_modules" ||
		log "ERROR: could not restore $REPO/node_modules"
	for d in "$NM_BAK"/packages/*/node_modules; do
		[ -d "$d" ] || continue
		rel=${d#"$NM_BAK/"}
		mkdir -p "$REPO/$(dirname "$rel")"
		mv "$d" "$REPO/$rel" || log "ERROR: could not restore $rel"
	done
	NM_MOVED=0
	NM_FRESH=0
}

swap_dist() {
	OLD_CLI_SHA=$(sha256sum "$PI_TARGET" | awk '{print $1}')
	DIST_BAK=$STAGE/dist.old

	log "moving live dist to $DIST_BAK"
	mv "$LIVE_DIST" "$DIST_BAK" || die "cannot move $LIVE_DIST"
	if ! mv "$STAGED_DIST" "$LIVE_DIST"; then
		mv "$DIST_BAK" "$LIVE_DIST" || log "ERROR: could not restore $LIVE_DIST"
		die "cannot install staged dist"
	fi
	SWAP_DONE=1
	log "staged dist installed at $LIVE_DIST"
}

verify_deploy() {
	local target iso version sha
	target=$(readlink -f "$(command -v pi)" 2>/dev/null || true)
	[ "$target" = "$PI_TARGET" ] || {
		log "pi resolves to $target, expected $PI_TARGET"
		return 1
	}
	[ -f "$LIVE_DIST/cli.js" ] && [ -f "$PI_TARGET" ] || {
		log "deployed dist is incomplete"
		return 1
	}
	iso=$(mktemp -d)
	version=$(PI_CODING_AGENT_DIR="$iso" pi --version) || {
		log "pi --version failed"
		return 1
	}
	[ "$version" = "$EXPECTED_VERSION" ] || {
		log "pi --version = $version, expected $EXPECTED_VERSION"
		return 1
	}
	PI_CODING_AGENT_DIR="$iso" pi --help >/dev/null || {
		log "pi --help failed"
		return 1
	}
	sha=$(sha256sum "$PI_TARGET" | awk '{print $1}')
	[ "$sha" = "$STAGED_CLI_SHA" ] || {
		log "deployed cli.js sha256 $sha != staged $STAGED_CLI_SHA"
		return 1
	}
	log "verified: pi -> $target, version $version, sha256 $sha"
}

rollback() {
	local sha
	[ "$ROLLED_BACK" -eq 0 ] || return 0
	log "ROLLBACK"
	if [ -n "$DIST_BAK" ] && [ -d "$DIST_BAK" ]; then
		if [ -e "$LIVE_DIST" ]; then
			mv "$LIVE_DIST" "$STAGE/dist.failed" || log "ERROR: could not move failed dist aside"
		fi
		mv "$DIST_BAK" "$LIVE_DIST" || log "ERROR: could not restore live dist from $DIST_BAK"
		if [ -f "$PI_TARGET" ] && [ -n "$OLD_CLI_SHA" ]; then
			sha=$(sha256sum "$PI_TARGET" | awk '{print $1}')
			if [ "$sha" = "$OLD_CLI_SHA" ]; then
				log "old dist restored (sha256 $sha)"
			else
				log "WARNING: restored dist sha256 $sha != recorded old $OLD_CLI_SHA"
			fi
		fi
	fi
	restore_node_modules
	SWAP_DONE=0
	ROLLED_BACK=1
	log "rollback finished; sessions remain stopped"
}

on_exit() {
	local rc=$?
	trap - EXIT INT TERM
	if [ "$rc" -eq 0 ]; then
		exit 0
	fi
	printf '\nDeploy aborted (exit %s).\n' "$rc" >&2
	if [ "$ROLLED_BACK" -eq 0 ] && [ "$VERIFIED" -eq 0 ]; then
		if [ -n "$DIST_BAK" ] && [ -d "$DIST_BAK" ]; then
			rollback
		elif [ "$NM_FRESH" -eq 1 ] && [ "$SWAP_DONE" -eq 0 ]; then
			restore_node_modules
		elif [ "$NM_MOVED" -eq 1 ] && [ "$NM_FRESH" -eq 0 ]; then
			restore_node_modules
		fi
	fi
	[ -n "$STAGE" ] && printf 'Staging/backup dir: %s\n' "$STAGE" >&2
	if [ "$SESSIONS_STOPPED" -eq 1 ]; then
		printf 'Sessions are stopped. Restart them from the fleet dashboard once the failure is understood.\n' >&2
	elif [ "$STOP_ATTEMPTED" -eq 1 ]; then
		printf 'Session stop was attempted; check screen -ls for their state.\n' >&2
	else
		printf 'Sessions were not stopped.\n' >&2
	fi
	exit "$rc"
}

trap on_exit EXIT
trap 'exit 130' INT TERM

main() {
	check_preconditions
	print_plan
	if [ "$MODE" = check ]; then
		log "check passed; no changes made"
		return 0
	fi
	if [ "$ASSUME_YES" -eq 0 ]; then
		printf "Type 'deploy' to continue: "
		read -r answer || die "no confirmation read"
		[ "$answer" = deploy ] || die "aborted by user"
	fi
	stage_build
	STOP_ATTEMPTED=1
	stop_sessions
	SESSIONS_STOPPED=1
	refresh_node_modules
	swap_dist
	if ! verify_deploy; then
		rollback
		die "verification failed; rolled back"
	fi
	VERIFIED=1
	cat <<EOF

Deploy complete.
  pi --version: $EXPECTED_VERSION
  live dist:    $LIVE_DIST
  backups:      $DIST_BAK (old dist)
                $NM_BAK (old node_modules)
  staging src:  $SRC (safe to remove after you are satisfied)

Restart the two sessions from the fleet dashboard (it holds their
reservation cleanup), then start one fresh session and check pi --version.
EOF
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
	main "$@"
fi
