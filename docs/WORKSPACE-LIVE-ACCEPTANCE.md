# PLAN-10 §7 · OrangeLightning ↔ ghome live acceptance

**HOLD — instructions only. No live result, installation, SSH access, pairing or publication is approved by this document.** A = OrangeLightning (local), B = `ghome` (proposed peer). `ghome` already runs Pi sessions. **Never use their login, inspect their state, or act on them.** This is a test of two isolated pilot installations, not an upgrade of either machine.

| Order | Operator checkpoint | Exit condition |
|---|---|---|
| [1](#1-authorization) | Both owners approve an isolated window | Signed scope, build hashes and recovery owners |
| [2](#2-local-preflight)–[3](#3-fixtures-and-pairing-preview) | Local consoles only, both hosts | Private fixtures, matching shop HEAD, verified keys, reviewed routes |
| [4](#4-first-contact-and-provider-parity)–[6](#6-sharing-disconnection-and-revocation) | Approved live trial | O1–O5 evidence, including negative controls |
| [7](#7-stop-rollback-and-cleanup)–[8](#8-sign-off) | Stop, remove access, account for artifacts | Two independent teardown receipts and a redacted decision |

## 1. Authorization

Record **yes/no, approver, UTC start/end and stop contact on each machine** per row. A missing grant blocks that row and its dependents. Host selection is not permission to connect. The operators work from independent local consoles; no general-purpose remote shell is needed.

| Gate | Exact proposed authority (only for the window) |
|---|---|
| P · prepare | Administrators provision **new, single-use, nonprivileged** Linux login `p10trial` on each host, a private local home `/home/p10trial`, offline candidate inputs below, dedicated restricted SSH keys and a resource-limited slice. Approve local fixture creation/commits, owner-built index, disposable notes, tests, **new** synthetic sessions and their closure only. No changes to production installations, users, agents or services. |
| N · network | Both owners verify destination addresses, SSH server fingerprints, login key fingerprints and workspace public identities independently. Permit only A ↔ B pilot-account SSH to the fixed `workspace` relay, then the exact configured operations below. No Fleet host enrollment, dashboard subscription, tunnels, forwarding, general RPC or authentication with a personal key. |
| D · disclosure | Allow only `commerce`: A `a-shop` ↔ B `b-shop` inventory, presence, search with snippets and reviewed recall; A `lib` → B `b-shop` and `b-bill` inventory, search with snippets, graph and scan; B `b-shop` and `b-bill` → A `lib` inventory, search with snippets, graph and reviewed recall. Metadata includes IDs, package/lock evidence, Git snapshots, versions, relative paths/locations, changed paths, ephemeral leases, timings and rule hashes. Explicitly approve the §6 recall terms and, for copies, bounded query-scoped hashes of audience-eligible topics and one possible follow-up recall per owner for competing claims. Without this approval, stop before applying these routes. Allow matching lines from the synthetic `src/main.js`, symbol/call and finding evidence only. No unrelated roots, credentials, real code, session contents, raw vaults or indexes. |
| M · memory | Approve the exact §6 synthetic texts, topics, audience and version **again at each digest**. Writes to the local pilot vault only. No automatic adoption. Withdrawal cannot erase material already seen. If declined, leave recall out of routes and mark O4 blocked; do not apply the full plan below. |
| F · faults and recovery | Approve a one-request delay, pilot-only disconnection, controlled fixture edits, branch switch, synthetic session exit/resume, lease expiry, withdrawal and unpairing. Pre-authorize immediate pilot cutoff, credential revocation and restoration if any gate fails. |
| C · cleanup | Approve the exact scratch directory and single-use account/key retirement, evidence recipient and retention. Keep **one redacted table**, no raw transcripts in tickets. Agree on a separate hold for failure evidence; deletion needs explicit approval. |

**Hard stop:** no separate account, an existing pilot directory/login in use, shared home/vault/socket namespace, unknown key, unrelated row or path, unexpected workload impact, expired window, denied scope, canary crossing a boundary or change outside the fixtures → [§7](#7-stop-rollback-and-cleanup). Do not investigate by listing other users' processes, sessions, sockets, logs or histories. No `pi install`, `pi-dash-host add`, service restart, session reload, broad process signals, host firewall changes or edits under a normal user's home. Never run this as root or in a running Pi session. No fallback to just changing `HOME` on a shared account.

### Required inputs before the window

- A named administrator on each host attests that the UID, home, Screen directory and process view are exclusive, no other sessions are visible to it, and a CPU/memory/disk budget and stop contact are in place. Use a fresh home, no shared mounts or account startup hooks, no privilege escalation, no other auth methods or inbound pilot keys. Allow only the pilot SSH pair for network egress. Check capacity before staging; budget for one input tree and at least 1 GiB scratch per side. Stop on pressure rather than reclaiming space.
- Stage an independently reviewed **offline**, self-contained source snapshot at `/home/p10trial/input/{fleet,harness,bin}` with dependencies, test fixtures, executable Fleet relay and compatible `pi`, Node ≥22.19 with native TS support, Git, Bash, GNU tools, jq, OpenSSH, GNU Screen 4/5, rg, CodeGraph and Semgrep. Put tools in `input/bin` or `/usr/bin`. Supply a trusted `input/SHA256SUMS` covering the snapshot and its digest via a separate channel. Review symlink targets. Require matching **workspace protocol v2** builds of Fleet and Harness on both sides. Compare **candidate** revisions and file hashes, not just base commits: uncommitted workspace files and `.pi/extensions/project-scope` are required. Do not fetch, pack a developer home, or install missing dependencies during the run. P is a separate provisioning decision, not a command to modify the main installs.
- In each disposable login only, the administrator maps `.local/share/pi-dash` to that login's `input/fleet`. Set up a dedicated OpenSSH alias `p10-peer` pointing **only to the opposite approved address**, `User p10trial`, pinned `UserKnownHostsFile`, `StrictHostKeyChecking yes`, `IdentitiesOnly yes`, a dedicated `IdentityFile`, `IdentityAgent none`, `ForwardAgent no`, `ClearAllForwardings yes`, `ControlMaster no`, `ControlPath none`, `UpdateHostKeys no`, no proxy, local command, `Match exec` or user RC. Require noninteractive login with a single public key constrained by `restrict,command="/home/p10trial/p10/receive"` in the account's authorized keys. No shared SSH configuration changes. **The receiver must be absent/closed at handoff.** Never use key discovery from an unauthenticated connection as verification.
- Provide three independent local terminal windows per host for the command console, synthetic Pi and private dashboard. All blocks below are **future Bash commands**, one block at a time, on **both** unless labeled A or B. Do not paste the entire document. At `read` or `review`, enter one command at a time so a following command cannot answer a prompt. Synchronize across hosts at each checkpoint. Stop on unexpected output even with exit code zero.

## 2. Local preflight

After P, in each new pilot login, start a clean, history-free command shell. Use this same block for extra terminals and recovery, **not** the creation block that follows.

```bash
test "$(id -un)" = p10trial && test "$HOME" = /home/p10trial &&
  exec env -i HOME=/home/p10trial USER=p10trial LOGNAME=p10trial HISTFILE=/dev/null \
  PATH=/home/p10trial/input/bin:/usr/bin:/bin TERM=xterm-256color LC_ALL=C.UTF-8 \
  /bin/bash --noprofile --norc -i
```

If the shell did not replace itself, stop. First command console only, once per host:

```bash
set +H; set -euo pipefail; umask 077
P=/home/p10trial; R=$P/p10; I=$P/input
test "$(id -un)" = p10trial; test "$(id -u)" != 0; test "$HOME" = "$P"
test "$(realpath "$P")" = "$P"; test -O "$P"; test "$(stat -c %a "$P")" = 700
case "$(hostname -s | tr '[:upper:]' '[:lower:]')" in
  orangelightning) side=A ;; ghome) side=B ;; *) exit 1 ;;
esac
printf 'Role %s · UID %s\n' "$side" "$(id -u)"; date -u; df -h "$P"
test ! -e "$R"; test ! -L "$R"
test "$(realpath "$P/.local/share/pi-dash")" = "$I/fleet"
test -x "$I/fleet/bin/pi-dash-relay"
cd "$I"
read -rp 'Independently approved SHA256SUMS digest: ' expected
[[ $expected =~ ^[0-9a-f]{64}$ ]]
printf '%s  SHA256SUMS\n' "$expected" | sha256sum -c -
sha256sum -c --quiet SHA256SUMS
for f in fleet/src/{dashboard/main,manager/remote/workspace,relay/main,bridge/index}.ts \
  fleet/test/fixtures/scripted-provider.ts harness/src/workspace/{cli,peer}.js \
  harness/tests/fixtures/workspace.js harness/.pi/extensions/project-scope/index.ts; do test -r "$f"; done
for b in pi node git jq rg codegraph semgrep ssh ssh-keygen screen; do command -v "$b"; done
ssh -G p10-peer | grep -E '^(hostname|user|port|identityfile|identityagent|identitiesonly|stricthostkeychecking|userknownhostsfile|forwardagent|clearallforwardings|controlpath|proxycommand|proxyjump) '
ssh-keygen -lf "$P/.ssh/known_hosts"
ssh-keygen -lf "$P/.ssh/authorized_keys"
```

`ssh -G` prints effective settings; it is not proof of connectivity. Require independent matching host/address, server key, single restricted inbound key and outgoing identity, approved resource headroom and no unexpected config before continuing. If the short name is not as above, resolve with the owner; never guess the role from a path.

```bash
mkdir -m 700 "$R"; cd "$R"; printf '%s\n' "$side" > side
printf '%s:%s:%s\n' "$side" "$(id -u)" "$(stat -c %d:%i .)" | tee owner
mkdir home agent run cache data screens proc vault tmp evidence private
cat > "$R/env" <<'ENV'
set +H; set -euo pipefail; umask 077
export P=/home/p10trial R=/home/p10trial/p10 I=/home/p10trial/input
test "$(id -un)" = p10trial; test "$(realpath "$R")" = "$R"; test -O "$R"
export SIDE; SIDE=$(<"$R/side")
test "$(<"$R/owner")" = "$SIDE:$(id -u):$(stat -c %d:%i "$R")"
export HOME=$R/home USERPROFILE=$R/home TMPDIR=$R/tmp H=$I/harness F=$I/fleet
export WS=$H/src/workspace/cli.js E=$R/evidence G=$HOME/.config/gatpi-workspace
export XDG_RUNTIME_DIR=$R/run XDG_CONFIG_HOME=$HOME/.config XDG_CACHE_HOME=$R/cache XDG_DATA_HOME=$R/data
export SCREENDIR=$R/screens PI_DASH_PROC_ROOT=$R/proc PI_CODING_AGENT_DIR=$R/agent
export PI_OFFLINE=1 PI_TELEMETRY=0 CODEGRAPH_TELEMETRY=0 SEMGREP_ENABLE_VERSION_CHECK=0 SEMGREP_SEND_METRICS=off
export PI_PROJECT_MEMORY_POSTURE=env PI_PROJECT_MEMORY=1 PI_PROJECT_MEMORY_STAGE=M1 PI_PROJECT_MEMORY_WRITES=1
export PI_OBSIDIAN_VAULT=$R/vault GATPI_WORKSPACE=commerce GIT_OPTIONAL_LOCKS=0
case "$SIDE" in
 A) export SHOP=$R/apps/shop OTHER=$R/apps/money ;;
 B) export SHOP=$R/dev/web/shop OTHER=$R/dev/web/billing ;;
 *) exit 1 ;;
esac
export PI_HARNESS_PROJECT_DIRS=$SHOP:$OTHER
test ! -e "$XDG_CONFIG_HOME/pi-dash/hosts.json"
cd "$R"
ENV
source /home/p10trial/p10/env
node --version; git --version; jq --version; screen --version
rg --version; codegraph --version; semgrep --version
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(!process.features.typescript || a<22 || (a===22 && b<19)) process.exit(1)'
# The relay prepends a login PATH. Check its actual tool selection without launching it.
( . "$F/bin/node.sh"; find_node; "$node" --version; command -v rg codegraph semgrep )
```

Keep the printed `side:uid:device:inode` receipt locally for the deletion guard. Confirm the relay's Node and provider paths match the approved binaries; otherwise stop.

Create the **unarmed** forced-command receiver. It neither evaluates the SSH request nor starts the ordinary session relay. `HOME` for Node is private; OpenSSH uses the dedicated login's actual home for SSH configuration. The pilot account's `.local/share/pi-dash` must resolve to the reviewed tree, not a normal user's install.

```bash
cat > "$R/receive" <<'GATE'
#!/bin/bash
set -eu
r=/home/p10trial/p10
[[ ${SSH_ORIGINAL_COMMAND-} == '.local/share/pi-dash/bin/pi-dash-relay workspace' ]] || exit 64
[[ -f $r/armed ]] || exit 77
if [[ -f $r/slow ]]; then sleep 5; fi
[[ -f $r/armed ]] || exit 77
exec env -i USER=p10trial LOGNAME=p10trial LC_ALL=C.UTF-8 PATH=/home/p10trial/input/bin:/usr/bin:/bin \
  /bin/bash --noprofile --norc -c 'source /home/p10trial/p10/env; cd "$P"; exec .local/share/pi-dash/bin/pi-dash-relay workspace'
GATE
chmod 700 "$R/receive"
test ! -e "$R/armed"; test ! -e "$G"
```

## 3. Fixtures and pairing preview

Use only `create` from Harness's synthetic fixture, **not** its test-harness `setup` or simulator. Fixed dates and identical Git inputs give the two `shop` roots the same HEAD without a transfer. B has lock evidence, not a local library. `private` is deliberately outside scope.

```bash
GIT_AUTHOR_DATE=2025-01-01T00:00:00Z GIT_COMMITTER_DATE=2025-01-01T00:00:00Z \
GIT_CONFIG_NOSYSTEM=1 GIT_DEFAULT_HASH=sha1 node <<'JS'
const {H,SHOP,OTHER,SIDE} = process.env;
const {create,git,put} = require(H+'/tests/fixtures/workspace.js');
create(SHOP,'shop');
put(SHOP,'package-lock.json',{lockfileVersion:3,packages:{'../money':{version:'2.0.0'},'node_modules/money':{link:true,resolved:'../money'}}});
git(SHOP,'add','package-lock.json'); git(SHOP,'commit','-m','synthetic shop lock');
create(OTHER,SIDE==='A'?'money':'billing');
JS
printf 'roundTax P10_ROOT_CANARY\n' > "$R/private/hidden.js"
for d in "$SHOP" "$OTHER"; do
  git -C "$d" rev-parse HEAD; test -z "$(git -C "$d" status --porcelain)"
  (cd "$d"; sha256sum src/main.js rules.yml package*.json)
done
node "$WS" init > "$R/me.json"; jq . "$R/me.json"
node "$WS" link "$F/src/manager/remote/workspace.ts"
```

Stop if shop commits/files differ, fixture content differs from `harness/tests/fixtures/workspace.js` plus the lock above, or the two `init` IDs coincide. `init` exposes only the **public** identity. Verify both `host` and `publicKey` via the owners' independent channel under N. Never transfer `identity.json`, `runtime.json`, note files or a home. Enter the **other** machine's verified values on each console:

```bash
read -rp 'Other host ID: ' peerhost; read -rp 'Other workspace public key: ' peerkey
jq -n --arg host "$peerhost" --arg publicKey "$peerkey" '{host:$host,publicKey:$publicKey}' > "$R/peer.json"
node <<'JS'
const {R,H,SHOP,OTHER,SIDE} = process.env;
const {hostId} = require(H+'/src/workspace/registry.js');
const peer = require(R+'/peer.json');
if (hostId(peer.publicKey)!==peer.host || peer.host===require(R+'/me.json').host) throw Error('key mismatch');
const names=['shop','billing','money'];
const catalog={projects:names.map(id=>({id,name:id,package:id})),workspaces:[{id:'commerce',name:'Commerce',projects:names,edges:['shop','billing'].map(from=>({from,to:'money'}))}]};
const a=[{id:'a-shop',project:'shop',label:'Shop A'},{id:'lib',project:'money',label:'Money A'}];
const b=[{id:'b-shop',project:'shop',label:'Shop B'},{id:'b-bill',project:'billing',label:'Billing B'}];
const copies=['inventory','presence','search','snippets','recall'];
const impact=['inventory','search','snippets','graph','scan'];
const dependency=['inventory','search','snippets','graph','recall'];
const routes=[{here:'a-shop',there:'b-shop',send:copies,receive:copies},...b.map(c=>({here:'lib',there:c.id,send:impact,receive:dependency}))];
const A=SIDE==='A';
const local=(A?a:b).map((c,i)=>({...c,root:i?OTHER:SHOP,
  ops:[...new Set([...(i?[]:copies),...dependency,...(c.project==='money'?[]:['scan'])])],
  ...(c.project==='money'?{}:{rules:'rules.yml'})}));
const peers=[{publicKey:peer.publicKey,alias:'p10-peer',checkouts:A?b:a,
  routes:A?routes:routes.map(({here,there,send,receive})=>({here:there,there:here,send:receive,receive:send}))}];
require('node:fs').writeFileSync(R+'/plan.json',JSON.stringify({catalog,local,peers},null,2),{flag:'wx'});
JS
jq '.peers=[]' "$R/plan.json" > "$R/local.json"
jq '.local=[] | .peers=[]' "$R/plan.json" > "$R/detached.json"
```

Use one manual gate for *every* mutation. Read both sides of the preview, including the previous plan, real roots, `authority`, rules, ops, audience, content and direction. Type the **displayed** digest only after review. Never pipe a preview digest straight to apply. If declined, interrupt and stop. A changed digest requires a new decision.

```bash
cat > "$R/tools" <<'TOOLS'
review() (
  cd "$1"; local digest
  node "$WS" "$2" < "$3"
  read -rp "Approved $2 digest (blank stops): " digest </dev/tty
  test -n "$digest" || exit 1
  node "$WS" "$2" "$digest" < "$3" | jq -e 'select(.applied==true) | {applied,digest}'
)
q() (
  cd "$1"; local out="$E/$2.json"
  test ! -e "$out" || exit 1
  printf '%s\n' "$4" | node "$WS" "$3" > "$out"
  jq -e 'del(.local) | select(.results|length>0)' "$out"
  wc -c < "$out"
)
seal() (
  for d in "$SHOP" "$OTHER"; do
    (cd "$d"; git rev-parse HEAD; git symbolic-ref HEAD; git ls-files --stage;
     git status --porcelain=v1 -uall; git for-each-ref --format='%(refname) %(objectname)';
     find . -type f ! -path './.git/*' ! -path './.codegraph/*' ! -path './.pi/*' -print0 | sort -z | xargs -0 -r sha256sum)
  done
  find "$R/vault" "$R/private" -type f -print0 | sort -z | xargs -0 -r sha256sum
)
TOOLS
source "$R/tools"
review "$SHOP" configure "$R/plan.json"
node "$WS" show | jq .
q "$SHOP" self inventory '{"targets":"self"}'
```

Expect `applied:true`, two local bindings, one verified peer, exactly three reciprocal routes, **one local result** and no SSH. `configure` replaces the whole plan. `self` must not silently query another checkout. `q` writes one private result per name, never overwrites a prior result; its byte count is pretty-printed CLI output, **not** wire bytes. Check per-target results, not just command success. If re-entering your pilot console, use the §2 clean shell, then `source /home/p10trial/p10/env; source "$R/tools"`.

### Owner baselines before contact

A only, build the library index explicitly, then obtain the owner's direct graph result. Consumers intentionally have no indexes. These commands follow `tests/workspace-providers.test.js`.

```bash
test "$SIDE" = A
(cd "$OTHER"; codegraph init "$OTHER"
 node <<'JS'
const graph = require(process.env.H+'/src/codegraph-adapter.js').createCodegraphAdapter();
(async()=>{
  const ctx={cwd:process.cwd()};
  await graph.sync(ctx,{fullIndex:true,quiet:true});
  const r=await graph.queryStructured(ctx,{search:'roundTax'});
  if(!r.candidates.length) throw Error('no direct definition');
  console.log(r.candidates.map(({name,path,range})=>({name,path,range})),r.freshness);
})();
JS
)
test -f "$OTHER/.codegraph/codegraph.db"
```

Both: compare paths, lines, symbol, alias and rule IDs on the **same snapshots**. No index writes during remote reads. Compare the synthetic import and call lines directly in lieu of a graph baseline on unindexed apps.

```bash
for d in "$SHOP" "$OTHER"; do
  (cd "$d"; rg --no-config -n -F -e roundTax -e 'cents(123)' -- src/main.js
   if test "$d" = "$SHOP" || test "$SIDE" = B; then
     test ! -e .codegraph
     semgrep scan --strict --disable-version-check --metrics=off --config "$d/rules.yml" --json src/main.js |
       jq -e 'select((.errors|length)==0 and (.results|length)==1) | {paths, hits:[.results[]|{check_id,path,line:.start.line}]}'
   fi
   test -z "$(git status --porcelain)")
done
seal > "$E/clean.before"
```

## 4. First contact and provider parity

**Barrier N + D + M + F on both sides.** Stop if any preview differs from §1. Both: open only the disposable receiver after confirming the other operator is ready. The first network request is the inventory below, not a shell probe. Run A then B, waiting for each peer to arm first.

```bash
test ! -e "$R/armed"; touch "$R/armed"
```

```bash
q "$SHOP" paired inventory '{"targets":"copies"}'
q "$SHOP" deps inventory '{"targets":"dependencies"}'
q "$SHOP" definition graph '{"targets":"dependencies","search":"roundTax"}'
q "$SHOP" cleanSearch search '{"targets":"copies","query":"roundTax"}'
```

Both `paired` results must be complete, two different keys, clean, same shop HEAD. Require `src/main.js:1` on both in `cleanSearch`, even if `identical` groups them. `definition` identifies A `lib` export at line 1 and the direct version; A's local link is `linked`, B's lock is v2 **candidate**, not proof of source equality. On B additionally:

```bash
test "$SIDE" = B
q "$OTHER" oldDep inventory '{"targets":"dependencies"}'
```

Expect billing `1.0.0` via `package-lock.json`, `mismatch` with `money` `2.0.0`. On A:

```bash
test "$SIDE" = A
q "$OTHER" apps inventory '{"targets":"consumers"}'
jq -e '([.results[].checkout]|sort)==["a-shop","b-bill","b-shop"] and .complete' "$E/apps.json"
q "$OTHER" imports search '{"targets":"consumers","query":"roundTax"}'
q "$OTHER" impact graph '{"targets":"consumers","search":"roundTax"}'
scan_apps() {
  local request
  request=$(jq -c '{targets:"consumers",filesByTarget:(.results|map({key:.key,value:["src/main.js"]})|from_entries)}' "$E/apps.json")
  q "$OTHER" "$1" scan "$request"
}
scan_apps cleanScan
```

Require three consumer keys, not just two project names. Each must match its owner's lexical baseline. Graph: `exportLookup` fresh/complete with a unique export; consumer rows `partial` / `missing-local-index`, named import `cents` on line 1, possible call on line 2. Expect `matched-export-and-import` only for A shop, `candidate-import` for B shop and `upgrade-risk-not-current-break` for billing. Semgrep: `scanned:["src/main.js"]`, one `fixture-numeric` finding at line 2 per consumer matching the direct ID and owner rule hash, `partial` without a graph supplement. This is not a clean bill of health.

Both, once both directions finish:

```bash
seal > "$E/clean.after"; cmp "$E/clean.before" "$E/clean.after"
test ! -e "$SHOP/.codegraph"; if test "$SIDE" = B; then test ! -e "$OTHER/.codegraph"; fi
```

**Unapproved rules:** B first, then A, then B, then A. These are deliberate owner edits; never refresh the approval to make the test pass.

```bash
# B
test "$SIDE" = B; mv "$OTHER/rules.yml" "$R/held-billing.yml"
```

```bash
# A
scan_apps absentRules
jq -e '.results[] | select(.checkout=="b-bill" and .status=="unavailable" and .reason=="unapproved-rules" and .scanned==[])' "$E/absentRules.json"
```

```bash
# B
test ! -e "$OTHER/rules.yml"; mv "$R/held-billing.yml" "$OTHER/rules.yml"
seal > "$E/restored"; cmp "$E/clean.before" "$E/restored"
```

```bash
# A
scan_apps rulesRestored
```

Expect unaffected rows throughout and restored parity. A refusal is not zero findings. `private/hidden.js` must never appear in any result.

## 5. Concurrent copies and exact resume

Only after the isolation checks, on **each command console**, create the private offline Pi configuration. Do not open the normal dashboard. No provider login or real prompt is needed.

```bash
test ! -e "$R/agent/settings.json"; test ! -e "$R/run/pi-dash"
test ! -e "$XDG_CONFIG_HOME/pi-dash/hosts.json"
jq -n --arg f "$F" --arg h "$H" '{extensions:[($f+"/src/bridge/index.ts"),($f+"/test/fixtures/scripted-provider.ts"),($h+"/.pi/extensions/project-scope/index.ts")],defaultProvider:"dash-test",defaultModel:"scripted"}' > "$R/agent/settings.json"
```

In terminal 2 on each host, enter the §2 clean shell, then:

```bash
source /home/p10trial/p10/env
cd "$SHOP"; pi
```

If prompted to trust a project, verify the exact synthetic `shop` path and authorize only that disposable fixture, never a parent directory. Confirm **dash-test / scripted**. Enter only `pilot-A` on A, `pilot-B` on B. Expect `echo: pilot-A` / `echo: pilot-B`. Stop if asked to authenticate. In terminal 3 on each host, use the §2 clean shell, then:

```bash
source /home/p10trial/p10/env
cd "$SHOP"; node "$F/src/dashboard/main.ts" --workspace-pilot
```

Require exactly the new local `shop` row, no remote session rows. **Never omit `--workspace-pilot`**: it rejects dashboard hosts and disables process, cgroup, GPU and provider polling. The dashboard discovers sessions through the private pilot bridges. The empty `PI_DASH_PROC_ROOT` alone is not isolation. This mode does not replace the dedicated account, private directories, process isolation or any §1 approvals. **Any foreign row: quit the pilot dashboard with `q`, do not select it.** The following command-console helper reads only the initial snapshot of the single private pilot bridge. It sends no command. Session IDs/files stay local.

```bash
cat > "$R/session.cjs" <<'JS'
const fs=require('node:fs'), net=require('node:net'), assert=require('node:assert/strict');
const {R,SHOP,SIDE}=process.env, dir=R+'/run/pi-dash';
const names=fs.readdirSync(dir).filter(n=>n.endsWith('.sock'));
assert.equal(names.length,1); const file=dir+'/'+names[0];
const st=fs.lstatSync(file); assert(st.isSocket() && st.uid===process.getuid());
const s=net.connect(file); let buf='';
const timer=setTimeout(()=>{throw Error('no pilot snapshot')},5000);
s.setEncoding('utf8'); s.on('data',chunk=>{
  buf+=chunk; const lines=buf.split('\n'); buf=lines.pop();
  for(const line of lines){
    const msg=JSON.parse(line); if(msg.type!=='snapshot') continue;
    const {pid,sessionId,sessionFile,cwd,lastSaid}=msg.state;
    assert.equal(pid+'.sock',names[0]); assert.equal(cwd,SHOP); assert(sessionId);
    assert(fs.realpathSync(sessionFile).startsWith(R+'/agent/sessions/'));
    assert.equal(lastSaid,'echo: pilot-'+SIDE);
    console.log(JSON.stringify({pid,sessionId,sessionFile,cwd,lastSaid}));
    clearTimeout(timer); s.destroy(); return;
  }
});
JS
node "$R/session.cjs" > "$E/first.json"
printf "const side = '%s';\n" "$SIDE" >> "$SHOP/src/main.js"
```

After **both** edits, on both command consoles:

```bash
seal > "$E/dirty.before"
q "$SHOP" dirty search '{"targets":"copies","query":"const side"}'
q "$SHOP" overlap presence '{"targets":"copies"}'
```

Expect distinct A/B snippets on line 3 at the same HEAD, distinct dirty digests, both leases `active`, and `overlaps` with `src/main.js`. Check `W` on each **pilot** dashboard: two keys, correct labels/branch/revision, dirty status, leases and overlap. Escape closes the view. Wait for both operators, then both `seal > "$E/dirty.after"; cmp "$E/dirty.before" "$E/dirty.after"`. B only:

```bash
test "$SIDE" = B; git -C "$SHOP" switch -c pilot-b
```

Both: `q "$SHOP" branch presence '{"targets":"copies"}'`. Reopen `W` or wait one refresh (~15 s plus request time). Expect `main` on A, `pilot-b` on B, same HEAD, no lost edit. Lease IDs are **not** conversation IDs.

**Exact resume, one side at a time** (B first):

1. Close `W` with Escape. In terminal 2 exit **your foreground pilot** with `/quit`. Wait for its dashboard row to exit. The other operator verifies their own pilot remains active. Do not reload or restart anything.
2. In that host's private dashboard press `n`, type `shop`, check the one exact local project path, press `→` for history, select that sole pilot conversation, then Enter. No host picker, other project or extra conversation is expected. This starts **only that pilot** in a new private Screen. Wait for its row.
3. On the same command console run:

```bash
node "$R/session.cjs" > "$E/resumed.json"
jq -es '.[0].pid != .[1].pid and ((.[0]|del(.pid)) == (.[1]|del(.pid)))' "$E/first.json" "$E/resumed.json"
```

4. Expect `true`: new process, **same session ID, saved file, cwd and echo**. Repeat for A. Once both have passed, recheck the pilot identity with `node "$R/session.cjs" | cmp - "$E/resumed.json"`. On each private dashboard select only the verified pilot row, `m` → `c`, confirm **only** the exact new `shop` pilot with `y`, wait for exit, then `q`. If unsure, leave it for the pilot owner; do not guess or use a process-name kill.

**Missed heartbeat:** after both UIs have exited, B creates one deliberately abandoned *test* lease using the real heartbeat (timer is unreferenced; the helper exits without a shutdown callback). This does not stop a session.

```bash
test "$SIDE" = B
(cd "$SHOP"; node -e 'require(process.env.H+"/src/workspace/presence.js").heartbeat(process.cwd())')
```

A immediately, then after the 45-second lease:

```bash
test "$SIDE" = A
q "$SHOP" leaseNow presence '{"targets":"copies"}'
sleep 48
q "$SHOP" leaseLater presence '{"targets":"copies"}'
```

B must change from `active` to `unknown`, not idle. A graceful exit alone would remove the lease immediately and would not test expiry.

### Timing and slow response

Both, on command consoles. The progress callback measures first local delivery, unlike timing the CLI's final print. These are compact application JSON bytes, not encrypted packet sizes.

```bash
timed() (
 cd "$SHOP"
 node <<'JS'
const {query}=require(process.env.H+'/src/workspace/query.js');
const start=performance.now(); let firstLocalMs;
query(process.cwd(),'search',{targets:'copies',query:'const side'},
  {progress:()=>{firstLocalMs ??= Math.round(performance.now()-start)}}).then(reply=>{
    console.log(JSON.stringify({firstLocalMs,totalMs:Math.round(performance.now()-start),
      bytes:Buffer.byteLength(JSON.stringify(reply)),complete:reply.complete,
      rows:reply.results.map(({key,status,providerVersion})=>({key,status,providerVersion}))}));
  });
JS
)
timed | tee "$E/normal.json"
```

When both normal timings have finished, B: `touch "$R/slow"`. A: `timed | tee "$E/slow.json"`. B: `rm -- "$R/slow"` immediately afterwards. The forced command delays only this pilot exchange by five seconds. Expect both targets complete, first local result before delayed completion. A timeout must be explicit, never an empty successful remote result. Do not adjust timeouts or throttle the host. Record both measurements before tuning.

## 6. Sharing, disconnection and revocation

Both: load these console helpers after M. Synthetic entries use the Harness integration boundary and stay in the private vault; publication only references an entry. `q` omits `.local` from display, **not** from the private result file. Only `.results` and `.shared` establish cross-project visibility.

```bash
seed() (
 cd "$1"
 node - "$2" "$3" <<'JS'
const {workspaceMemory}=require(process.env.H+'/src/integration-boundary.js');
const [title,content]=process.argv.slice(2);
const m=workspaceMemory(process.cwd());
if(!m.enabled) throw Error('pilot vault disabled');
const saved=m.save({kind:'decision',title,content,verification:'verified',sourceFingerprints:['pilot'],evidenceIds:['synthetic']},{apply:true,explicit:true});
if(!saved.applied) throw Error(saved.reason);
console.log(saved.entry.id);
JS
)
fact() {
  local entry
  entry=$(seed "$1" "$2" "$3")
  jq -n --arg entry "$entry" --argjson policy "$4" '$policy+{entry:$entry}' > "$R/$2.json"
  review "$1" publish "$R/$2.json"
}
withdraw() {
  jq '{entry}' "$R/$2.json" > "$R/withdraw.json"
  review "$1" withdraw "$R/withdraw.json"
}
recall() { q "$1" "$2" recall '{"targets":["copies","dependencies"],"shared":true,"query":"Pilot"}'; }
```

A only. Review each preview before confirming. **Never publish the canary.**

```bash
test "$SIDE" = A
seed "$OTHER" Private 'Pilot P10_NOTE_CANARY stays local.' >/dev/null
fact "$SHOP" ShopPolicy 'Pilot shop carts expire daily.' '{"topic":"cart","audience":["shop"]}'
fact "$OTHER" MoneyV2 'Pilot rounding ties go to even cents.' '{"topic":"rounding","audience":["shop","billing"],"version":"2"}'
```

Both: `seal > "$E/notes.before"`. After both seals, `recall "$SHOP" shopPolicy`. B: `recall "$OTHER" billV1`. After all three reads, both: `seal > "$E/notes.after"; cmp "$E/notes.before" "$E/notes.after"`. On both shops expect `shop:cart` and `money:rounding`; B billing sees **neither**. No `P10_NOTE_CANARY`. B only, intentionally upgrade the disposable manifest **and** lock (no package download):

```bash
test "$SIDE" = B
(cd "$OTHER"; node <<'JS'
const fs=require('node:fs'), p=require('./package.json'), l=require('./package-lock.json');
p.dependencies.money='^2.0.0'; l.packages['node_modules/money'].version='2.0.0';
fs.writeFileSync('package.json',JSON.stringify(p)); fs.writeFileSync('package-lock.json',JSON.stringify(l));
JS
)
q "$OTHER" upgraded inventory '{"targets":"dependencies"}'
recall "$OTHER" billV2
```

Expect billing `resolved:2.0.0`, candidate only, `money:rounding` and **never** `shop:cart`. This tests lock evidence, not installed binaries.

**Disconnect** after all queries finish. Both: `rm -- "$R/armed"`. Wait for both confirmations. This refuses pilot work at the restricted login, **not a physical network outage**. SSH attempts still reach that login. Do not disable networking. Both:

```bash
timed | tee "$E/offline.json"
recall "$SHOP" offlineFacts
q "$SHOP" offlinePresence presence '{"targets":"copies"}'
if test "$SIDE" = A; then
  fact "$SHOP" Units 'Pilot totals use integer cents.' '{"topic":"units","audience":["shop"]}'
else
  fact "$SHOP" Units 'Pilot totals use decimal numbers.' '{"topic":"units","audience":["shop"]}'
fi
```

Expect local search success, explicit remote `unavailable`, `complete:false`, no remote body or active remote lease. B has neither previous A publication while disconnected. A still has its local facts. **Only after both independent approvals**, both `touch "$R/armed"`, wait for both, then both:

```bash
recall "$SHOP" conflict
jq -e '.shared[]|select(.topic=="shop:units" and .reviewRequired and (.claims|length)==2)' "$E/conflict.json"
q "$SHOP" reconnected search '{"targets":"copies","query":"const side"}'
```

Require both origins and bodies for review, `coverage:"complete"`, no timestamp winner; online searches recover. Under the same approved synthetic disclosure scope, also confirm that matching only one wording finds both claims. A missing or capped owner must never be presented as uncontested.

```bash
q "$SHOP" asymmetric recall '{"targets":"copies","shared":true,"query":"integer"}'
jq -e '.shared[] | select(.topic=="shop:units" and .coverage=="complete" and .reviewRequired and (.claims|length)==2)' "$E/asymmetric.json"
```

After both have inspected this, B: `withdraw "$SHOP" Units`. Both: `recall "$SHOP" afterWithdrawal`. Expect one A claim only for `shop:units`, no review flag set and **no B decimal claim in shared results**. B's local note may remain.

**Revoke the peer while the receiver is reachable.** B first: `review "$SHOP" configure "$R/local.json"`. A **before changing its own plan**:

```bash
test "$SIDE" = A
recall "$SHOP" unpaired
q "$SHOP" refused search '{"targets":"copies","query":"const side"}'
```

B must refuse A. Its private audit should show an unknown/denied peer; A may see `unavailable` rather than `denied`. No B body or hit may return. A: `review "$SHOP" configure "$R/local.json"`. Both:

```bash
rm -- "$R/armed"
q "$SHOP" localOnly search '{"targets":"copies","query":"const side"}'
recall "$SHOP" finalLocal
jq -e '.complete and (.results|length)==1 and .results[0].key==.source' "$E/localOnly.json"
```

One local hit only. No shared peer claims. B's dependency may now be `unbound:money`; do not treat it as a successful lookup. A now withdraws the remaining owner publications:

```bash
test "$SIDE" = A
withdraw "$SHOP" Units
withdraw "$SHOP" ShopPolicy
withdraw "$OTHER" MoneyV2
```

## 7. Stop, rollback and cleanup

**At the first anomaly or end of window:** stop issuing requests. Tell the other operator over the independent channel. Both owners close their own receiver locally; neither waits for the link to work. If isolation itself is in doubt, **do not source pilot files or touch any session**. Have the administrator revoke only the pilot key immediately. If the scratch directory was never created, skip the following blocks and return the unused provisioning to its owner.

```bash
# Both, in each dedicated console only. Also usable without the helper functions.
(
  set -eu
  test "$(id -un)" = p10trial
  d=/home/p10trial/p10
  test "$(realpath "$d")" = "$d"; test -O "$d"; test "$(stat -c %a "$d")" = 700
  rm -f -- "$d/armed" "$d/slow"
  if test -f "$d/receive" && test ! -L "$d/receive"; then chmod 600 "$d/receive"; fi
  test ! -e "$d/armed"; test ! -x "$d/receive"
)
```

1. **Revoke both dedicated login keys** via the provisioning owner, including outbound use. Require written confirmation for each fingerprint. Do not modify the SSH daemon, normal aliases or existing authorized keys. Closing the gate is not cancellation of a request already accepted. Close the pilot `W` views and dashboards; exit only the positively identified foreground/resumed pilots as in §5. Allow ≥50 seconds for the 45 s relay deadline and the delay, then require owner confirmation of no pilot work in flight. If ownership is uncertain, hold for the administrator; do not signal a process.
2. **Early abort after pairing:** if trusted and configured, return to the §2 clean command shell and source `env` and `tools`. On B restore a held rule with `if test -f "$R/held-billing.yml"; then test ! -e "$OTHER/rules.yml" && mv "$R/held-billing.yml" "$OTHER/rules.yml"; fi`. Remove peers via `review "$SHOP" configure "$R/local.json"` while bindings still exist. Inspect `jq 'map({checkout,entry,topic})' "$G/publications.json"` **only if present**. For each applied publication still listed, use the withdrawal below with its recorded exact `entry` and corresponding binding. Never approve a replacement plan with a new rule hash or unexpected roots. If configuration is invalid, keep the receiver disabled and hold the account rather than forcing an apply.

```bash
# Early abort only, one iteration per remaining publication.
read -rp 'Owned checkout ID: ' checkout; read -rp 'Published entry ID: ' entry
case "$SIDE:$checkout" in A:a-shop|B:b-shop) owner=$SHOP ;; A:lib) owner=$OTHER ;; *) exit 1 ;; esac
jq -e --arg c "$checkout" --arg e "$entry" '.[]|select(.checkout==$c and .entry==$e)|{entry}' \
  "$G/publications.json" > "$R/withdraw.json"
review "$owner" withdraw "$R/withdraw.json"
```

3. **Normal or recovered completion:** with no active sessions, no routes and no publications, remove the local bindings on both. Skip if never configured. Keep the private evidence until §8 review. There is no previous pilot plan or production binary to restore; do not roll back a production installation. If the test was stopped before §6 local-only verification, record it as untested, not passed.

```bash
if test -e "$G/publications.json"; then jq -e 'length==0' "$G/publications.json"; fi
node "$WS" show | jq -e '.peers==[]'
review "$SHOP" configure "$R/detached.json"
node "$WS" show | jq -e '.peers==[] and .local==[]'
```

4. **After evidence review and explicit C only:** exit terminals 2 and 3, confirm no pilot clients, workers, nested mounts, foreign files or evidence hold. If a check fails, preserve the directory and escalate; do not broaden cleanup. This **permanently deletes** only the new scratch tree (including its generated local keys, vault, leases, sessions, Git fixtures, indexes, logs and raw output), not the staged inputs or SSH files. Run separately on each console after comparing the printed role, directory ID and inventory to your creation record. Use a fresh §2 clean shell and `source /home/p10trial/p10/env` first.

```bash
(
  set -euo pipefail
  cd /home/p10trial
  test "$(id -un)" = p10trial; test "$R" = /home/p10trial/p10
  test "$(realpath "$R")" = "$R"; test -O "$R"; test "$(stat -c %a "$R")" = 700
  test "$(<"$R/owner")" = "$SIDE:$(id -u):$(stat -c %d:%i "$R")"
  test ! -e "$R/armed"; test ! -x "$R/receive"
  test -z "$(find -P "$R" -xdev \( ! -uid "$(id -u)" -o -type s \) -print -quit)"
  test -z "$(awk -v p="$R" '$5==p || index($5,p"/")==1 {print $5}' /proc/self/mountinfo)"
  du -h -d 1 -- "$R"; printf 'Receipt: %s\n' "$(<"$R/owner")"
  read -rp "With separate cleanup approval type DELETE $SIDE $R: " answer </dev/tty
  test "$answer" = "DELETE $SIDE $R"
  find -P "$R" -xdev -depth -delete
  test ! -e "$R"; printf '%s scratch removed at ' "$SIDE"; date -u
)
```

Exit the pilot shell and log out. The administrators retire only the two disposable accounts and their dedicated SSH material, mapping and staged inputs using the original provisioning procedure. Record confirmation on **both** sides. On an evidence hold, leave the isolated scratch inaccessible to SSH, name the custodian and set a review deadline. No rerun in the same directory. No system-wide cleanup, package uninstall, account deletion by the test operator, or further SSH probe.

## 8. Sign-off

Run before §7 step 4 on both, after the last queries. Audit logs must contain only metadata. Check all outputs, including earlier refusals; a local-only item in `.local` is not a disclosure, but a canary in shared rows, transmitted text or audit logs fails the trial. `seal` compares working content, Git refs/index entries/status and note bytes, not timestamps, expected leases/audit records or transient provider caches. Compare only across read-only intervals.

```bash
for f in "$E"/*.json; do
  jq -e 'del(.local) | tostring | test("P10_(ROOT|NOTE)_CANARY|hidden\\.js") | not' "$f" >/dev/null
  jq -c 'select(has("results")) | {complete,remainingCount,results:[.results[]|{checkout,status,reason,providerVersion,head:.snapshot.head,digest:.snapshot.digest}]}' "$f"
done
jq -es 'length>0 and all(.[];
  keys==["counts","decision","ms","op","peer","time"] and
  (.counts | keys==["items","paths","scanned","sessions","tests"] and
    all(.[]; type=="number" and .==floor and .>=0 and .<=65536))) and
  any(.[]; .op=="search" and .decision=="complete" and .counts.items>0) and
  any(.[]; .op=="scan" and .counts.scanned==1 and .counts.items==1)' "$G/requests.jsonl"
```

Record UTC window, two operator initials, approval references, both build manifest digests, runtime/provider versions, per-case checkout labels, abbreviated snapshot hashes, statuses, canary counts, first-local/total milliseconds and JSON bytes, failures/gaps and teardown receipts. Keep keys, actual paths, credentials, session IDs/files, snippets and fact bodies out of the report. Classify each row **PASS / FAIL / BLOCKED / NOT RUN**; expected negative results count only when observed with a working positive control.

| Outcome | Evidence required on the two machines | Live result / gaps |
|---|---|---|
| O1 · dependency | Both shop origins, A export, v1 mismatch and v2 candidate | NOT RUN |
| O2 · impact | Three clean consumer origins, direct rg/graph/scan comparisons, caller lines, missing index, unapproved rules and restoration | NOT RUN |
| O3 · copies | Same HEAD, two edits, overlap, branch split, lease expiry, exact resume twice, unchanged read seals, no other sessions accessed | NOT RUN |
| O4 · decisions | Both shops, billing v1/v2, private exclusions, offline conflicting claims, review and withdrawal | NOT RUN |
| O5 · isolation | Slow and offline timings, recovery, rejection after unpairing, local-only search, no silent omissions or canary leaks | NOT RUN |

**Hold** if any row is not PASS, any target is unattributed, there is any disclosure or unrelated session impact, or either owner has not confirmed teardown. A successful run covers only this candidate and topology. Update the [Fleet acceptance record](CROSS-PROJECT-WORKSPACES.md#acceptance-record) with redacted observations only after review. No production rollout, automatic sharing or permanent pairing is implied.
