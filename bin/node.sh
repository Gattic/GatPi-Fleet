# The Node.js that runs pi-dash on a host reached over ssh, where the login environment is not set
# up. pi-dash-relay sources this file; pi-dash-host sends it ahead of a command when the host has
# no pi-dash yet.
#
# find_node puts the PATH of a login shell before the current one and sets `node` to the first
# Node.js >= 22.19 that strips types by default (not 23.0-23.5) on that PATH or under ~/.nvm, with
# its directory first on PATH, so pi and npm installed with it are found. What the caller had on
# PATH stays behind the login PATH: an installer that starts the relay can add the tools it
# provides (screen, git) for a host that has none. It returns 1 when there is no such Node.js.
find_node() {
	login_path=$("${SHELL:-/bin/sh}" -lc 'printf "\n%s\n" "$PATH"' </dev/null 2>/dev/null | tail -n 1)
	if [ -n "$login_path" ]; then PATH=$login_path:$PATH; export PATH; fi
	for node in "$(command -v node)" $(ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -rV); do
		if [ -n "$node" ] && "$node" -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(process.features.typescript && (major > 22 || (major === 22 && minor >= 19)) ? 0 : 1)' 2>/dev/null; then
			PATH=$(dirname "$node"):$PATH
			export PATH
			return 0
		fi
	done
	return 1
}
