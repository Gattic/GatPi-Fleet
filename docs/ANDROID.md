# Android + G1 companion

The PLAN-5 **first-release scope** is implemented: a shared headless manager,
authenticated intranet gateway, native Android session manager, and optional direct
Even Realities G1 display. The desktop TUI remains available independently.

**This is not a hardware-accepted release.** See [acceptance](ANDROID-ACCEPTANCE.md).
No prior G1 proof-of-concept results count as acceptance of this app.

## 1. Host setup

Requirements: Linux, Node >=22.19, GNU screen, OpenSSL, `flock` (util-linux), pi >=0.84 and this
repository's bridge. Use the same unprivileged Linux account as your pi sessions.

```sh
npm ci
pi install /absolute/path/to/GatPi-Fleet
ln -s /absolute/path/to/GatPi-Fleet/bin/pi-dash-server ~/.local/bin/pi-dash-server
```

Reload (`/reload`) existing pi sessions after installing/updating the bridge.
Protocol v4 adds process/session/incarnation guards; older bridges are read-only
until reloaded. New live identities are issued on reload, `/new`, and session switch.
No PID-only compatibility command path remains.

Choose a stable LAN IP/DNS name which the phone can reach. Configure the certificate
for **that exact name**, not `localhost`. For example (replace both addresses):

```sh
pi-dash-server init --url https://192.168.1.20:7443 --listen 192.168.1.20
pi-dash-server pair --name my-phone
pi-dash-server serve
```

If the phone also reaches the host at another address, such as its VPN address when
the phone is away from the LAN, repeat `--url` and `--listen` for each one (one port):

```sh
pi-dash-server init --url https://192.168.1.20:7443 --url https://10.8.0.2:7443 \
  --listen 192.168.1.20 --listen 10.8.0.2
```

The certificate is valid for every URL, and the pairing gives the phone all of them in
this order, which is the order of preference: list the LAN address first. Pairing and each
connection start with the first URL and move on to the next when one cannot be reached
(within 3 s for all but the last), so away from the LAN the phone uses the VPN, and back on
it the LAN. Requests go to the URL of the live connection. An address added later needs a
new configuration and re-pairing (below).
A VPN address works only if the VPN delivers traffic between its clients (for an OpenVPN
server, `client-to-client` or forwarding between clients); reaching the VPN server and
its LAN is not enough.

`init` creates `~/.config/pi-dash-server/config.json`, a private TLS key and a
one-year self-signed CA/server certificate. The `listen` addresses default to loopback
if `--listen` is omitted. Each must be one IP address of this host: `0.0.0.0` and `::`
(every interface) are refused, as is the same address twice, however written (`::1` and
`0:0:0:0:0:0:0:1`, or `127.0.0.1` and `::ffff:127.0.0.1`), or the same URL twice, also
written that way (the phone reads `https://[::ffff:127.0.0.1]` as `https://127.0.0.1`). The
gateway listens on the configured addresses only, so the system refuses connections to
any other. One that is absent at start (a VPN not yet connected, a laptop away from its
LAN) is tried again every 2 s and served once it appears, without a restart; the journal
then says `pi-dash gateway listening on ADDRESS`. It keeps being served when the address
goes away and comes back. If another program has the port there, the journal says
`cannot listen on ADDRESS` once and that address stays unused until the gateway
restarts; a port in use at start stops the gateway. The gateway also shows and drives the sessions of the remote
hosts listed in pi-dash's `~/.config/pi-dash/hosts.json` (README, "Remote hosts"),
over its own ssh links. New/Resume offer the same projects as the dashboard's `n`
picker on each host: every directory with pi session history plus those of open
sessions. **New project** adds what that picker's **New project…** does: the phone
lists the folders of the gateway's machine or of one of its hosts and starts pi in a
folder it names, or in a new folder made there. So a paired phone can see folder names
(never files) and start pi anywhere the gateway's user may enter or create a folder,
on this machine and on its hosts.
A session file is only ever one of a listed project's history, and a path or folder
name a client supplies is used as a directory only, never run as a command.

The listen addresses choose which of this host's addresses answer, not which networks may
connect. Linux accepts a connection to any of its addresses arriving on any interface, so
a device on the LAN that routes `10.8.0.2` to this host reaches the VPN address too, and
every client of the VPN can reach the LAN address the same way. Every connection still
needs the pinned certificate and a device token. Restrict TCP 7443 by source network or
interface with your host firewall to your trusted LAN, VPN and phone. Do not
port-forward this service, expose it on public Wi-Fi, or proxy it to the public
Internet. There is deliberately no plaintext HTTP mode or cloud relay.

### Optional systemd user service

In the terminal where `node`, `pi` and `screen` are the ones you use, after `init`:

```sh
pi-dash-server install-service
systemctl --user status pi-dash-server
```

This writes `~/.config/systemd/user/pi-dash-server.service` from
[the template](../config/pi-dash-server.service), enables the service and starts it. The unit
names the Node binary and the `pi-dash-server` this command was run with, and takes that
terminal's `PATH`, so with nvm it runs the same Node and finds the same pi. A unit that is
already there and differs is kept; `--replace` overwrites it. `--dir` or `--config` given here
are passed to the service. The command says whether lingering is on for your account.

The service uses the same user's XDG runtime directory and pi agent directory.
With remote hosts it also needs ssh that does not prompt: keys without a passphrase,
or an agent whose `SSH_AUTH_SOCK` is in the service's environment
(`systemctl --user show-environment`). Restart it after `pi-dash-host add`/`remove`.
If you use `PI_CODING_AGENT_DIR`, set it consistently for pi, the TUI and the
service. A service PATH must include `node`, `pi`, `screen`, and the commands pi
needs. Do not copy isolated test-agent/runtime directories or test-bin wrappers
into this environment. Do not run the gateway as root. Starting a user service at
boot while logged out requires an explicit local `loginctl enable-linger`
decision; this setup does not enable it automatically.

The unit deliberately uses `KillMode=process`: screen/pi sessions launched through
it must outlive a gateway stop/restart. The gateway shuts down its own subscriptions;
stopping it is not a command to close pi sessions.

Do not add `NoNewPrivileges=true`. Where screen is setgid (Fedora, for example), it
then fails with `Directory '/run/screen' must have mode 777.` and no session starts;
launched pi sessions would also lose privileges such as sudo.

#### Everyday start/stop

After installing the unit, run these helpers from the checkout:

```sh
./bin/pi-dash-server-start
./bin/pi-dash-server-stop
systemctl --user status pi-dash-server
journalctl --user -u pi-dash-server -n 50 --no-pager
```

The helpers only call `systemctl --user`; they do not start a test session or a
second unmanaged gateway. To call them from anywhere, link them into your PATH:

```sh
ln -s /absolute/path/to/GatPi-Fleet/bin/pi-dash-server-start ~/.local/bin/pi-dash-server-start
ln -s /absolute/path/to/GatPi-Fleet/bin/pi-dash-server-stop ~/.local/bin/pi-dash-server-stop
```

Stopping does not disable login startup. To disable that too, use
`systemctl --user disable --now pi-dash-server`. Neither operation erases pairing.

#### Keeping an existing phone pairing

Do not run `init` or `pair` again just to install the service. Reuse the existing
configuration, certificate, private key and device authorization file. If promoting
a test configuration to the default directory, stop its old gateway, move the
private directory to `~/.config/pi-dash-server`, and update the absolute `cert`,
`key`, `devices` and `auditDir` paths in `config.json`. Keep the identity files and
paired HTTPS URL unchanged; do not retain a second active configuration.

Preserve private permissions (directory `0700`, configuration/identity files
`0600`).

#### Upgrading from a single-address gateway

Gateways from before several addresses fail to start with `Invalid gateway
configuration` (`listen` and `url` were single values), and the app no longer accepts
their pairing documents (version 1); it asks to re-pair. Create a new configuration
in a new directory with every address, switch to it, and pair again:

```sh
systemctl --user stop pi-dash-server
mv ~/.config/pi-dash-server ~/.config/pi-dash-server.old
pi-dash-server init --url https://192.168.1.20:7443 --url https://10.8.0.2:7443 \
  --listen 192.168.1.20 --listen 10.8.0.2
systemctl --user start pi-dash-server
pi-dash-server pair --name my-phone   # then pair the phone as below
```

The certificate is new, so compare the fingerprint on the phone again. Delete the old
directory once the phone works; its tokens and key are no longer used.

### Pairing and revocation

1. Run `pi-dash-server pair --name PHONE` locally. It prints a new bearer token,
   public certificate, URL, device ID and certificate fingerprint as JSON.
2. Transfer that JSON privately to Android and paste it in **Pairing**.
3. Press **Inspect certificate** and compare SHA-256 with the host's output.
   Check the confirmation only when it matches, then **Trust and pair**.
4. Remove temporary pairing files/clipboard contents after pairing. Never put
   this JSON in Git, logs, screenshots, chat, or an APK.

Each device has a separate 256-bit token. The host stores only token hashes in
an owner-private file; Android encrypts credentials, drafts and pending-receipt
metadata with an Android Keystore key. App data is excluded from cloud backup
and device transfer. Android screenshots/recents capture are allowed, so keep
secrets off the screen while capturing. Other
apps or keyboards with access to your clipboard can still see pasted secrets.

```sh
pi-dash-server list
pi-dash-server revoke --id DEVICE_ID
```

Revocation rejects new requests immediately and closes existing streams within
five seconds. An already dispatched command cannot be undone by revocation.
**Disconnect and erase** on Android removes local credentials/drafts, but does
not revoke the token on the host or cancel an in-flight command. For a lost
phone, revoke on the host. To rotate a certificate/token, initialize a new
private configuration directory, switch the service to it, and re-pair devices;
do not disable hostname or certificate checking. There is no insecure recovery.

### Git menu

Open a session, then **Manage → Git → Open git menu**. Like the TUI's `g` menu, it shows
branch/upstream, ahead/behind and working-tree counts, with **Update (pull --ff-only)**,
**Send (push)**, **Switch branch**, **View status**, **Ask AI to review/commit**, and
**Refresh git**. Git runs on the session's host, including remote hosts. Update the
app and gateway together to use these new endpoints.

Pull, push and branch switches require confirmation. Detached HEAD, missing upstream
and dirty-tree guards match the TUI; a sole remote can be offered as a new upstream.
Working-session warnings remind you to let active tools finish. Review/commit prepares
an editable draft in the **Chat** composer and switches to it; nothing is sent
automatically and the prompt explicitly forbids pushing. While working it defaults to
follow-up delivery.

Git actions are disabled offline or while a prior action is pending. Read-only Git
inspection remains available online with a pending receipt. Refresh after an operation;
refresh reads local remote-tracking refs, not a network fetch. For an uncertain receipt,
inspect Git on the host before dismissing it; never blindly resend.

## 2. Build and install Android

Pinned toolchain: Gradle 9.9.3, AGP 9.5.3 (built-in Kotlin), Kotlin 2.5.0, Compose BOM
2026.12.00, OkHttp 4.12.0. JDK 17 or the Android Studio JBR, Android SDK platform 37.1
(the Compose libraries require compileSdk 37.1). The sideloaded app supports API 31+
(Android 12+) and targets API 37. Play Store publication is not configured; reassess
target-SDK requirements before distribution there.

On Android 17 (API 37) an app targeting API 37 cannot reach private LAN or VPN
addresses, such as the gateway's, without the runtime `ACCESS_LOCAL_NETWORK`
permission. The app asks for it on first launch. If it is refused, the dashboard
stays offline and says so until it is allowed in the app's Android settings.

```sh
cd android
export JAVA_HOME=/path/to/android-studio/jbr
export ANDROID_HOME=/path/to/Android/Sdk
./gradlew --no-daemon --max-workers=2 testDebugUnitTest lintDebug assembleDebug assembleDebugAndroidTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Or open `android/` in Android Studio. The app ID is `dev.pidash.android`; it does
not overwrite the PoC. No provider API keys, host paths, tokens, microphone,
speech dependencies, or G1 serials are compiled into the APK.

### Private release signing

Create/keep your signing key **outside the checkout**, with a secure backup.
Set `PI_DASH_KEYSTORE` (absolute path), `PI_DASH_STORE_PASSWORD`,
`PI_DASH_KEY_ALIAS`, and `PI_DASH_KEY_PASSWORD` in your local environment, then
run `./gradlew assembleRelease`. Do not echo passwords into shell history or
CI logs. Debug and private release keys differ: Android will not update a debug
install with a differently signed release APK. Uninstalling erases local
pairing/drafts; revoke the old device token and re-pair afterward.

## 3. Session management

The app has six tabs: **Sessions**, **Projects** (new/resume in any known project, or a new project in any folder),
**Usage**, **Context**, **Glasses** and **Pairing**. Tapping a session opens its detail. A long press
on a session in Sessions opens its management menu instead: abort, compact, reload, new session,
restart, close gracefully and, once the session has exited, **Dismiss**. The menu lists only the
commands the host advertises for that session, greys out blocked ones and stays disabled offline or
while an action is pending; it never leaves the overview. Run control asks for confirmation and names
the pressed session, which becomes the selected session when you confirm. A header
that stays in view shows its status, model and thinking level, context fill (CTX), the active
roadmap step with progress, why it cannot be prompted (if so) and, once exited, **Dismiss**. In the
**Manage** tab, an exited session with a saved conversation also offers **Resume**.
Below it, four tabs split the detail by what you are doing:

- **Chat**: the latest exchange and the prompt composer.
- **Ask**: side questions and their answers.
- **Activity**: roadmap, recent tools, context breakdown and resources (CPU, RAM, GPU, live
  tokens, cost).
- **Manage**: run control, model and thinking, the prompt suggestion model, session tree, git, glasses and the session name.

Each tab keeps its scroll position and expanded rows while you look at another one.
The **Jobs** chip on Sessions opens a read-only jobs page: every running
`bg_run` job and subagent across sessions, with its session, age, CPU/memory and the
recorded command or task it runs. Tapping a job opens its session. The jobs page is a
sub-page of Sessions, not a tab.

**New project** at the top of Projects starts pi where it has not run before: in a folder that
exists, or in a new one. The page lists the folders of the home directory of the gateway's
machine, hidden ones last; with remote hosts, **Host** chooses whose folders are listed, starting
at that host's home. Tap a folder to enter it and **Up** to leave it. **Open pi here** starts a
session in the folder shown; **New folder name** with **Create and open** has the host make a
folder of that name there and start the session in it. Both ask first and name the host and
folder. The new session then appears in Sessions, where the phone returns, and its folder is listed
in Projects like any other: while a session is open there, and afterwards once pi has saved a
conversation in it. A folder that cannot be listed is named with the reason above the one still
shown. What the host refuses to start is said in the status line and the page stays as it was: a
name that already exists (open that folder instead), a name with `/` in it, no permission to
create one. Only the one folder is made, never its parents, and a
launch that fails takes the folder it made with it. Only folder names are sent to the phone, at
most 1,000 a folder, and no file is listed or read. The page is a sub-page of Projects: Back returns
to the project list. Update and restart the gateway before using it, and run
`pi-dash-host add HOST` for each remote host (relay v15): an older gateway is named with "Update
the host: it cannot start new projects yet".

**Trust this folder** is off by default. When opening a folder, creating one, or starting a fresh
session in a listed project, check the full path and host in the confirmation. If you trust the
project, select **Trust this folder** → **Trust and start**. Pi can then load project settings,
install packages and run extensions. When Pi checks project trust at startup, it remembers the
decision for that folder (inherited by subfolders), not its parent. For **Create and open**, that
means the new folder. A folder with no protected resources needs no decision and none is saved.

Leaving it off keeps Pi's normal trust behavior, which can include a prompt on the computer.
Use the updated gateway, relay and globally installed Fleet bridge with a Pi supporting
`project_trust`. This is a launch choice, not a command to a running session: it prevents the
startup prompt from leaving a new session at **no bridge** but cannot answer a prompt that was
already on screen.

**Memories** on a project in Projects opens that project's memories page: what GatPi-Harness
remembers about the project, read by the project's host. **Find** lists the memories, newest
first; type in **Search memories** to keep those in which every word occurs, narrow the list
with the **Type**, **Verification**, **Source** and **Tag** chips (each value shows how many
memories it would list; **Any** clears it), and reorder it with **Sort** (newest, oldest, last
recalled, most recalled, confidence, title). The list arrives 50 at a time; **Show more** asks
for the next 50. **Recall** takes a prompt instead and lists the memories a pi session would
recall for it, in the session's order and with its score: **A turn** is what a prompt recalls
when a turn starts, **/cognitive-memory** what that command lists. Tap a memory for its whole
text and everything known about it (when it was written and last recalled, source, tags, paths,
and for a recall what its score weighed), and for **Edit** and **Remove**; **+** beside the
count adds a memory. The form has the kind, title, text, tags (words apart by blanks or commas),
how well founded the memory is and the confidence in it. **Save** sends it as one action with a
receipt, like a command: the form stays open until the host has kept it, and shows the host's
reason when it has not (the memory changed meanwhile, another memory already has the text), with
everything as it was typed. Remove asks first; a memory is kept nowhere else. While a pi session
that would overwrite a change is open in the project, the page says **Read-only** with that
session's name and offers none of the three. A memory whose text is longer than the phone was
sent can be removed but not edited. The page is a sub-page of Projects:
Back returns to the project list. Memory text is the sessions' own and can quote prompts,
replies and file contents; it is sent to the phone only while this page asks for it. Update the
gateway and remote relays before using it: an older gateway is named with "Update the host: it
does not list memories yet".

The overview shows status, project, model, context and roadmap progress, plus a `BG`
line naming the session's background jobs and subagents. Filter by text or attention. Detail contains bounded latest prompt/reply, recent tools,
resources, usage and side-question answers; it is not a full transcript browser.
The latest reply renders as Markdown by default. **Maximize** opens a full-screen,
scrollable reader of the whole bounded reply with a Markdown / Plain text toggle (for
the raw bounded text) and a copy action; the card follows the format chosen there.
Images are shown as their alt text and remote content is never loaded. Each recent tool expands to the call's
arguments and the text the tool returned, its run time and failure state. Those
fields come from the host's bounded projection (4,000 characters each); a host that
predates them says so, and overview broadcasts never carry tool input or output.
The arrows beside the prompt step through the session's earlier prompts, as ↑ and ↓
do in pi's editor: each is shown in place of the draft, and stepping down past the
newest brings the draft back. Editing or sending a recalled prompt makes it the
draft; until then the saved draft stays the one you typed, also if you leave the
session.
**Capitalize sentences** (on by default, below the field) starts each new sentence in
the draft with a capital letter as you type and asks the keyboard to do the same. It
changes only letter case — never words, punctuation or length — and can be switched off
at any time; the choice is kept between runs. **Maximize prompt** opens a full-screen
editor of the same draft with the same history arrows, steer/follow-up choice and
**Send prompt**, for longer prompts on a phone keyboard; closing it keeps the draft.
**Activity → Roadmap → Open roadmap** in session detail opens a read-only, scrollable viewer. It shows
nested item/subroadmap paths, explicit statuses (including unsubstantiated verification), latest
notes, lifecycle and update time, and root outcomes separately from recursive workflow counts.
It follows selected-session updates and clears when the roadmap clears. Connection-stale,
disconnected or exited sessions are labelled last-known; reading remains available offline or
with a pending command receipt. Closing the viewer returns to the same session without sending
anything. Update GatPi-Harness and `/reload` sessions to publish nested detail. Missing detail is
labelled, not guessed. Snapshots include the first 500 entries / 64 KiB, with titles capped at
500 characters and the latest three notes at 200 characters each. A snapshot-limit notice gives
the displayed/total entries; this is a current-roadmap viewer, not an archive or editor.

**Manage → Session tree → Open session tree** shows pi's `/tree`: the session's entries, each after the one it
hangs under, with the branch the session is on listed first. Rows are indented as in pi's own selector — a single
continuation stays in its column, a branch steps in — and `▸` marks the row the session is on, `├` a continuation
beside another. Under a row's text comes its label (`label: …`) and what it is (`branch summary`, `tool`, `bash`,
`compaction`, …). The chips ask for pi's other views: **Default** (everything but pi's bookkeeping entries), **No
tools**, **Prompts**, **Labeled** and **All**. **Find in the tree** keeps the rows in which every word occurs — in
the text, the label or what the entry is — and hangs them under the nearest listed row above. The count says how
many entries the filter lists; when the session sends only the newest 1,000 it says how many it holds. A row that
can put away what follows it shows `▾` and `▸`.

Tap a row for its text and what may be done with it. **Go here** moves the session like choosing that entry in pi's
`/tree`: going to a prompt (or to a message an extension injected) puts the session *before* it and puts its text
back in the draft, so sending it again is another branch; going to any other entry puts the session *after* it.
**Summarize first** adds a field for what the summary should keep — empty lets pi write it its own way — and moves
only once pi has summarized the branch it leaves; the sheet closes and the session shows it summarizing.
**Save label** labels the entry and **Remove label** clears it. Moving needs an idle session and a connected app;
reading and labelling do not. Where the session already is, the buttons are disabled. Nothing is sent as a prompt:
the restored prompt is a draft, and an unsent draft is never overwritten (the message then says the prompt is in
pi's own editor instead). An entry that has gone meanwhile is refused with pi's reason. Update the gateway and
remote relays before using it: an older gateway is named with "Update the host: it does not list session trees yet".

When a session's extension asks for a decision (for example GatPi-Harness's policy enforcer in `approval`
mode), session detail shows an **Approvals** card under the header, above the tabs so it is reachable
from every tab: the request's title, its bounded detail, and **Accept** / **Deny**. Accept lets the
requested action continue; Deny stops it. Each answer applies to that one request by its opaque id, so
it never becomes a standing grant. The desktop dialog runs at the same time, so the first answer from
either surface wins; a request nobody answers expires, its card disappears and the action is blocked.
The bridge offers a request to the phone only while a dashboard or phone is connected; otherwise it is
asked at the desktop. A session waiting on a decision is listed as **needs you / approval**, so it is
visible before opening it. Update the gateway, remote relays and bridges (protocol 9), then `/reload`
existing sessions. Decisions are disabled while the connection is stale, a receipt is pending, or the
host reports that no answer is available.

When a session's agent asks you a multiple-choice question (an Antigravity ACP server's question, offered by
GatPi-Harness's ACP provider), the session is listed as **needs you** instead of the tool that asked it, and
Chat replaces the prompt with a **Question** card: the question's wording, its options to choose from, and
**Answer**, which sends the chosen option. **Answer in next prompt** declines it, as Esc does in pi's dialog:
the turn ends with the question in its reply, and your next prompt answers it. Questions asked together are
answered one after another, oldest first, with the number still waiting beside the card's title; the prompt,
with its unsent draft, returns once none is left. pi's own dialog stays open beside the card and the first
answer from either wins: answering on the phone closes the dialog, and answering at the desktop, or the turn
ending, removes the card. Unlike an approval, a question reaches the phone even when it connects after the
question was asked. It needs this gateway and bridge, and GatPi-Harness's ACP provider that offers its
questions to pi-dash; `/reload` existing sessions. Answers are disabled while the connection is stale, a
receipt is pending, or the host reports that no answer is available.

Missing resource/context fields display as unknown rather than zero. Cost is
pi's API-equivalent usage, not a provider subscription invoice.

**Usage** is pi-dash's usage view: Anthropic/Codex/xAI account quota bars, remaining percentages,
provider reset countdowns and explicit stale/unknown states, plus separate local account cooldowns, then cost or tokens for today,
7 days or 30 days, per hour/6 hours/day,
by host, by session and by model. As in that view, each quota bar fills with the remaining share and
takes the terminal's level colour for the used share (green under 60%, amber under 85%, red above;
dim when the reading is stale), and a cooldown counts down against host time and stops being listed
once it expires. Like that view, it adds up the session files of the gateway machine
and its remote hosts (a host that is offline, connecting or still indexing is marked and its totals
are incomplete), while quotas and cooldowns are the gateway machine's own logins. It is fetched when you open the tab and with the
refresh icon, both only while the connection is live; it does not update by itself, and
shows when it was made.

**Context** is pi-dash's context view: per-session measured tokens, window, fill and compact
threshold, plus an estimated composition (system, tools, injected, user, assistant, tool results,
summaries) and an explicit `unattributed` residual. Scope chips select `Open`, `Today` or `30 days`;
the cumulative card shows weighted mean fill, composition, sessions at or above 80%, unknown and
unbridged counts, and ended (fill-only) totals. `By host` and `By model` show the split. Totals are
pi's measurements; parts are chars/4 estimates and are labelled as estimates. Unknown stays unknown,
never zero; a positive residual is measured context the estimate did not place, and a negative one
means the estimate overshot. A provider that builds the request inside its own loop (an ACP server)
has no pi prompt in the request: its residual is labelled `provider-owned` instead of `unattributed`. Ended sessions fill only; a remote session needs an updated bridge for
its composition and is marked `no breakdown` until then. Session detail's **Activity** tab also
shows a per-session breakdown card. The tab is fetched when opened and with the refresh icon, only while the connection
is live; it does not update by itself, and shows when it was made. No prompt or transcript text is
sent to the phone for this view.

Sessions of remote hosts are labelled `name@host`, and Projects groups each host's
projects under its name (the gateway's own machine first; a host that did not answer
is named with the reason). **Search projects** filters by project name, path or host,
ignoring case and surrounding spaces. Clear the field to restore the full list; offline
host notices remain visible while searching.

Phone actions: prompt, new prompt suggestion, explicit steer/follow-up when working, accept or deny a
pending approval, abort, compact, rename, model/thinking changes, reload, clear/new session, restart,
graceful close, side question, launching a new session or resuming in any known project on any host,
starting a new project in any folder of a host or in a new one, and dismissing an exited session. Dismissing removes it from the list on the phone and in pi-dash;
`d` in pi-dash removes it from the phone too. Abort/compact/reload/new/restart/close/launch/resume
require confirmation.
**Manage → Run control → Reload** refreshes pi's extensions, skills, prompts,
themes and context files without closing pi or clearing its conversation. **New session**
starts a fresh conversation in the same project, like desktop `/new` or `/clear`; the
previous conversation stays saved in pi's history. **Restart** gracefully closes pi and
resumes the same saved conversation in a new process on the same host. Reload, new session
and restart require idle state with no answering side question; restart requires a saved
conversation. For an exited session, **Manage → Run control → Resume** starts pi again on the same
host with its saved conversation; it needs a saved conversation and asks first. After reload, new
session, restart or resume the phone returns to Sessions so you can select the new instance.
If exit takes over 15 seconds, restart stops without launching; inspect the session and
resume from Projects if appropriate. Update the gateway, remote relays and bridges
(protocol 7), then `/reload` existing desktop sessions before using the new controls.
In session detail, **Chat → Suggest** requests the same refresh as desktop
Ctrl+R in GatPi-Harness's prompt-suggestions extension. It never sends a prompt or overwrites
your Android draft. Tap **Direction** to enter your input, opinions or constraints for the next
prompt: the request is then shaped by that direction, and it is never sent as a prompt.
The result is shown above the field; use **Edit suggested prompt** to put
it in your draft, then review it and explicitly **Send prompt**. The extension must be updated and enabled,
pi idle with an existing conversation, and the desktop editor empty. Local suggestions
can repeat; the configured advisory model may refine them. A direction-based request needs the
configured advisory model. A request receipt acknowledges
starting generation, not finishing it. A missing/older publisher is reported explicitly.

**Manage → Prompt suggestions** chooses that advisory model, like desktop `/prompt-suggestions-model`.
Opening the tab asks the session which model its suggestions use and labels it below the
search field (**not selected** when none is configured). Search and tap a model as in
**Manage → Model**; it lists every model the host has credentials for. The choice is saved for
every session on that session's host, takes effect with their next suggestion, works while the
session is working, and leaves the session's own model unchanged. A session whose
`PI_PROMPT_SUGGESTIONS_MODEL` sets the model refuses a choice, since the saved one would not apply
there. A session without the updated GatPi-Harness extension, or an unreadable configuration, is
reported with **Try again**; an older host says it needs updating.

In session detail, **Manage → Model → Search models** filters the session's offered
models as you type and shows autocomplete suggestions. Search by model ID or provider;
words match in any order, so `sol 6.1` finds `openai-codex/gpt-6.1-sol` when that
model is offered by the session. Clear the search to browse the full list. The current
model remains labelled below the field; only tapping a suggestion sends a model change.

When pi scopes a session to some models (`--models` or the `enabledModels` setting),
the selector shows **Scoped** and **All models** chips, like pi's `/model` scope
toggle. **Scoped** is the default and lists the session's scope; **All models** lists
every model the host has credentials for, so one outside the scope can still be
chosen. Switching scope keeps the current search. If a model is not offered by the
host session — or the host reports no catalogue beyond it (an older bridge) and the
chips are hidden — search cannot add it.

Side questions use the session's provider context and are billed separately.
The Chat tab's prompt field accepts slash commands: type `/` for the session's
skills (`/skill:name`), prompt templates, extension commands and the built-ins
pi-dash can run remotely (`model`, `thinking`, `compact`, `new`, `reload`,
`name`, `quit`), then tap a suggestion to put it at the start of the draft.
Suggestions match fuzzily, like desktop pi's command menu: the typed letters must
appear in the name in order but need not be adjacent, so `/genmedia` finds
`/skill:generative-media-runtime`, and the closest matches are listed first.
Commands that need desktop pi's interactive UI, such as `/settings` or `/tree`,
are refused with a reason rather than sent to the model. Interactive extension
dialogs and terminal attachment remain
in desktop pi. Phone text is rendered as text, not executable terminal escapes,
HTML, links or images. Drafts are local and encrypted, never automatically sent.

### Delivery guarantees and unknown outcomes

Commands require a fresh stream, a gateway epoch, an exact live session
incarnation and a matching state revision. Reload/restart/selection changes
invalidate stale actions. A command ID is deduplicated per device for 24 hours
(maximum 1,000 receipts/device); reusing it for different content is rejected.
`received` means queued at the gateway; `accepted` means the bridge acknowledged
execution, **not that an agent turn or compaction completed**. The session state
shows completion. A launch acceptance means GNU screen accepted the launch,
not that pi finished startup; inspect the resulting session.

After a timeout/disconnect/process death, the phone queries the receipt and
refreshes state. It never retries a POST or replays a mutation from a queue.
If an acknowledgement was lost, or the gateway restarted/forgot the receipt,
the outcome is **unknown**. Inspect the actual session locally or on the phone,
then explicitly dismiss the uncertain receipt. Do not blindly repeat the action.
A fresh snapshot replaces the overview after reconnect; the selected session's
detail stays on screen while the gateway re-sends it, and stale controls are
disabled. If the selected session is gone after a refresh, the app returns to
Sessions. A reopened app comes back to the page and session it was showing and
populates them again instead of rebuilding on the overview.

### Background monitoring and notifications

**Pairing → Background monitoring** keeps the host connection open after you
close pi-dash and notifies you when a session starts needing you. It is opt-in,
needs a paired host, and runs one foreground service (`MonitorService`,
`foregroundServiceType="connectedDevice"`). Android requires a notification for
that service, so the app posts one minimal, silent notification without actions;
on Android 13+ you can dismiss it and monitoring continues. On Android 13+ it
also needs the runtime `POST_NOTIFICATIONS` permission, declared in the manifest
and requested when you switch monitoring on; denying it leaves monitoring off,
while the open dashboard still works. Turn the switch off to stop monitoring;
**Disconnect and release glasses** in Glasses ends only the glasses session. It
is not sticky: force-stop, reboot and Android battery policy can still stop it,
and it does not request an exemption from battery optimization. When the setting
is on, a monitor the system stopped resumes the next time you open the app. Plain
monitoring holds no wake lock; the bounded wake lock covers the G1 Bluetooth
session only.

Notifications follow the dashboard while monitoring is on, including while the
app is open. They are transition-based: the first fresh snapshot and every
reconnect seed the baseline, so an old backlog is not replayed, and a session is
announced when its attention key changes. Each notification shows the session
name, project and status only — never prompts, replies, addresses or tool
output — and hides its content while the phone is locked. Tapping it opens the
app. It disappears when the session stops needing you, and switching monitoring
off withdraws all of them. The glasses alert card is a separate setting under
**Glasses**; Android's app notification settings can silence the notification
channel without stopping monitoring.

Both TUI and gateway use exclusive resume reservations in
`$XDG_RUNTIME_DIR/pi-dash/launches/`. A known open session, an unbridged process
in the same project, or a reservation blocks resume. There is no unsafe
"resume anyway" override. Normal pi exit removes its reservation, and one whose
recorded screen server is provably gone is reclaimed by the next resume. After an
abnormal screen/host exit whose owner cannot be proven gone, inspect the recorded
screen and all pi processes on the host before removing only a proven-stale
reservation. Do not delete the whole directory to bypass protection. External
manual `pi --session` invocations do not participate in the manager's reservation
protocol.

## 4. G1 use

1. Stop/release the Even Realities app or PoC; only one controlling app should
   own the pair. This app does not modify the PoC or depend on its assets.
2. In **Glasses**, tap **Connect** and grant Nearby devices (Bluetooth
   scan/connect) and notification permissions. No channel entry, location or
   microphone permission is required. The phone dashboard works without these
   permissions.
3. Discovery runs for a bounded **20 seconds**, showing its progress. One complete
   G1 L/R pair connects automatically; multiple complete pairs produce **G1 pair
   …** choices. Only matching G1 arms are eligible—G2, incomplete pairs and
   cross-channel combinations are not selected. Conflicting arm identities fail
   visibly instead of guessing. If you cannot identify a listed pair, disconnect
   and make only your pair available before trying again.
4. Use **Overview**, pin a session from detail, or explicitly send a reply excerpt.
   Excerpts are bounded, ASCII-normalized and labelled; they are not full
   transcripts. Pages have five measured lines. **Previous / Next** and the page
   count stay in session detail (**Manage → Glasses**) beside the display actions
   when that session is selected for G1. The same controls are available in the
   **Glasses** tab; you do not need to leave the session to page an excerpt. Page
   from the phone, not G1 taps.
5. Double-tap dismissal and Silent Mode stop automatic redisplay. Triple tap
   toggles Silent Mode; single-tap paging is not implemented. Gestures never
   approve prompts, Git operations or other host actions.
6. **Disconnect and release glasses** (also available during discovery/selection)
   to release both arms and the wake lock before returning control to the Even
   app.

Connection progress and errors are separate from host status and page delivery.
The page count is the selected page, not a claim that it has arrived. A small,
fixed-size progress indicator waits for both arms' packet acknowledgments; **✓**
then indicates acknowledgment, not independent visual proof. Normal updates do
not swap wrapping status text or move controls. An unacknowledged update displays
an explicit warning that previous text may remain. Silent Mode and dismissal
remain visible, and cannot be mistaken for confirmation. Connection errors remain
on Glasses after service cleanup and host updates, until another Connect attempt.
Updating from manual-channel onboarding removes that obsolete display preference;
it does not erase the encrypted host pairing or drafts.

The same foreground `connectedDevice` service carries background monitoring and
the G1 display. Glasses add a bounded 12-hour wake lock and independent arm
heartbeats/recovery; ending the glasses session (Disconnect, the 12-hour cap or
the notification action) leaves background monitoring running. The service is
not sticky across force-stop/reboot and does not request exemption from Android
battery policy. OEM restrictions can still stop it. Screen-off/battery behavior
needs real measurement on your device. The notification contains generic
connection status and an attention count, not replies. Diagnostics keep 100
in-memory metadata events, never BLE payloads, addresses or displayed text.
There is no analytics or automatic diagnostic upload.

Attention alerts are optional and transition-based: the glasses card shares the
same rule (a reconnect seeds the baseline instead of replaying the backlog) and
is cooled down, while phone notifications belong to background monitoring. BLE
display updates are latest-only, coalesced, and throttled; logs/tokens/tools are
never streamed to the glasses. The display has a freshness/connection indication
and per-arm connection state; a partial failure is not treated as both arms
healthy.

## 5. Operations, storage and verification

- The gateway has no HTTP health endpoint bypassing authentication. An authenticated
  `GET /api/v1/info` checks readiness/version; use `systemctl --user status` locally.
- Logs/audit contain metadata only. Audit rotation is bounded to 10 MB
  across ten segments with a seven-day age limit; usage indexing retains 30 days in a separate server cache.
  Receipts live only in memory. Android keeps at most three encrypted drafts.
- TLS failures: check hostname/IP, certificate expiry, phone clock and fingerprint;
  re-provision when appropriate. Never add `trustAll`/hostname bypasses.
- Missing sessions: same Linux user/agent directory/runtime directory, bridge v7,
  and `/reload`. Interactive pi only: RPC/print-mode subagents do not have bridges.
- Lost Wi-Fi/host restart: stale state is expected; inspect uncertain receipts.
- One-arm recovery: use metadata diagnostics; stop/start monitoring explicitly if
  necessary. Do not erase bonding or change the PoC without understanding ownership.
- Builds/cache/test artifacts are disposable, not authored data. Keep only the
  current successful APK and reports locally; do not commit build directories.
  Emulator fixtures must be stopped and removed after successful smoke tests.

Host gates: `npm run check`, `npm test`, `npm run test:e2e`.
`npm run api:generate` regenerates the request schema and shared snapshot, usage and git
fixtures; Kotlin tests consume those actual fixtures. See [API](API.md) and
[acceptance procedure](ANDROID-ACCEPTANCE.md) for the remaining gates.

Recorded after the session-tree merge: `feat/android-session-tree` was merged into `main` as
69f8ef7 (2026-12-02), and its worktree `.worktrees/android-session-tree` and the branch itself
were removed once `main` held the work. On `main`, `npm run check`, `npm test` (375) and
`npm run test:e2e` (53) passed, as did `./gradlew test assembleDebug`: 147 Android unit tests
(108 in `app`, 39 in `g1`), each run for both debug and release variants — 294 runs — with no
failures, and `app/build/outputs/apk/debug/app-debug.apk` was built. The instrumented
`TreeSheetTest` cases were compiled into the androidTest APK but not run, because the build
host has no `adb`.

Git/Hermes parity, phone close-and-restart,
SSH/tunnels, speech and camera/QR pairing are not added as
speculative features. PLAN-5 identifies the first group as follow-on parity;
this release uses explicit copy/import pairing and TLS over the LAN or the owner's VPN.
