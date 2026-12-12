# Deploy GatPi 1.10.0 to the live pi install

Script: `scripts/deploy-gatpi-1.10.0.sh` (run from `/home/robert/GatPi-Fleet`).

The script deploys the committed 1.10.0 build to
`/home/robert/GatPi/packages/coding-agent/dist`, which is where the global
`pi` symlink points. It stages and verifies the build before stopping
anything, stops only the two named `pi-GatPi-Fleet` screens, refreshes
`node_modules` from the lockfile, swaps `dist` atomically, verifies, and rolls
back on failure. It never restarts the sessions.

## Safety properties

- Refuses to run inside either target screen (walks its own ancestor chain).
- Stages and verifies the build first; a staging failure leaves the sessions
  running and the live install untouched.
- Stops only `pi-GatPi-Fleet-55800625` and `pi-GatPi-Fleet-2556e91d`, waits for
  their process trees to exit (SIGHUP, then SIGTERM/SIGKILL after a timeout),
  and refuses to swap while any of them is still alive.
- Keeps the old `dist` and `node_modules` in the staging directory and rolls
  back automatically if verification fails.
- Never restarts sessions; restarting is a separate, deliberate step.

## Preconditions

- Run from a plain terminal, not from inside pi or either target screen. The
  script will abort if it detects a target screen in its ancestor chain.
- Both sessions are idle: finish in-flight turns and tools first. Stopping
  sends SIGHUP; sessions persist continuously under `~/.pi/agent/sessions`, so
  they are resumable.
- `/home/robert/GatPi` is on `main` at
  `823b7be01171a5e009ce29b24b126364a209ac11` with no tracked changes.
- `pi` on `PATH` resolves to
  `/home/robert/GatPi/packages/coding-agent/dist/bundle/cli.js`.
- Network access is available: the staged build runs `npm ci` and the model
  catalog generation (`npm run build` in `packages/ai`).
- At least 4 GiB free under `/home/robert/GatPi` (staged install, build, fresh
  install, and the old installs are kept during the deploy).

## Check first (no changes)

```sh
cd /home/robert/GatPi-Fleet
./scripts/deploy-gatpi-1.10.0.sh --check
```

This validates the commit, clean tree, symlink target, free space, and finds
the two screens, then prints the plan. It does not stop anything or touch the
live install.

## Deploy

```sh
cd /home/robert/GatPi-Fleet
./scripts/deploy-gatpi-1.10.0.sh
```

Type `deploy` at the prompt. `--yes` skips the prompt.

The script then:

1. Creates a staging directory under `/home/robert/GatPi/.worktrees/`
   (gitignored, same filesystem) and exports the committed tree with
   `git archive`.
2. Runs `npm ci --ignore-scripts` and `npm run build` in the staged tree.
3. Verifies the staged bundle: `--version` is `1.10.0`, `--help` exits 0, and
   records the `bundle/cli.js` sha256.
4. Quits the two screens and waits for their processes to exit.
5. Moves the live `node_modules` (root and package-level) aside and runs
   `npm ci --ignore-scripts --prefer-offline` in the checkout, then checks that
   `@earendil-works/pi-ai` resolves at 1.10.0.
6. Renames the live `packages/coding-agent/dist` aside and renames the staged
   `dist` into place.
7. Verifies `pi` resolves to the expected target, `pi --version` is `1.10.0`,
   `pi --help` exits 0, and the deployed `bundle/cli.js` sha256 matches the
   staged hash.

Staging usually takes a few minutes; stopping the screens and the in-place
`npm ci` are the remaining time.

## Success

The script prints the new dist path, `pi --version`, and the backup paths:

- `$STAGE/dist.old` — previous `packages/coding-agent/dist`
- `$STAGE/nm-bak` — previous root and package-level `node_modules`
- `$STAGE/src` — staged tree and build (safe to remove after verification)

The deployed `bundle/cli.js` hash check is the real version proof: the version
string is read from `packages/coding-agent/package.json`, so even the old
bundle reports `1.10.0` after the source merge.

## Rollback

If verification fails, the script restores `dist` and `node_modules` from the
staging directory automatically and reports the recorded old hash. If the run
was interrupted, the printed staging directory holds `dist.old` and `nm-bak`;
the manual restore is:

```sh
STAGE=/home/robert/GatPi/.worktrees/.deploy-1.10.0.<suffix>   # printed by the script
LIVE=/home/robert/GatPi/packages/coding-agent/dist

# dist
[ -e "$LIVE" ] && mv "$LIVE" "$STAGE/dist.failed"
mv "$STAGE/dist.old" "$LIVE"

# node_modules (root + package-level)
rm -rf /home/robert/GatPi/node_modules
rm -rf /home/robert/GatPi/packages/*/node_modules
mv "$STAGE/nm-bak/node_modules" /home/robert/GatPi/node_modules
for d in "$STAGE"/nm-bak/packages/*/node_modules; do
    [ -d "$d" ] || continue
    rel=${d#"$STAGE/nm-bak/"}
    mv "$d" "/home/robert/GatPi/$rel"
done
```

The `nm-bak` tree contains relative workspace symlinks that only resolve after
it is moved back into the checkout; it is restore-only.

## Restart the sessions

Restart the two sessions from the fleet dashboard, which holds their
reservation and cleanup state. Do not hand-start screen sessions unless the
dashboard is unavailable; if you must, use the same launch command as
`src/manager/actions/launch.ts` with the reservation argument.

After restart, verify a fresh session:

```sh
pi --version     # 1.10.0
pi --help        # exits 0
```

## Notes

- Only `packages/coding-agent/dist` is swapped. The bundled `pi` entry is
  self-contained; the other packages' `dist` directories are not used by the
  bundled entry and remain at the previous build. Run `npm run build` in the
  checkout later if you need them refreshed.
- The staged build regenerates model data from the live catalog, so model data
  can differ from the worktree build; in validation the `bundle/cli.js`
  launcher hash and chunk count matched the verified worktree build.
- Known upstream/live-source drift, not deploy blockers: `packages/ai` tests
  and root `tsc` name `gpt-5*` models that the live catalog no longer lists;
  `packages/env` tests require `cargo`, which is not installed here.
- After you are satisfied, remove the staging directory:
  `rm -rf "$STAGE"` (only after the backups are no longer needed).
