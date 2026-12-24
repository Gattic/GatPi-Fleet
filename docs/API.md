# Intranet API v1

Source of truth: [`src/server/contract.ts`](../src/server/contract.ts) defines strict
TypeBox request schemas, exported by `npm run api:generate` to
[`api/requests.schema.json`](../api/requests.schema.json). Host tests compare the
checked-in schemas and snapshot, usage and memories fixtures with current projections; Android
JVM tests decode those same fixtures. Responses are projected in `sessions.ts` and
`usage.ts`, not raw bridge objects. Any incompatible wire change must change the API
version and both clients. The local bridge protocol is separately versioned (currently 11).

Every route, including WebSocket upgrade and info, requires
`Authorization: Bearer DEVICE_TOKEN` over TLS. Tokens never appear in URLs.
Browser Origin requests are rejected, no CORS/cookie authentication is provided,
and there are no unauthenticated pairing, shell, file-download or secret routes.
Errors use HTTP status plus `{ "error": "description" }`.

## Queries

| Method/path | Response |
|---|---|
| `GET /api/v1/info` | `version`, `epoch`, host `label`, `capabilities` (`sessions`, `commands`, `launch`, `usage`, `git`, `context`, `memories`, `memory-changes`, `g1-display`, `tree`, `suggestion-model`, `swarm-control`, `new-project`, `trust-folder`) |
| `GET /api/v1/sessions` | `sessions` overview array (epoch is supplied by info/the stream) |
| `GET /api/v1/sessions/:id` | Selected detail object |
| `GET /api/v1/sessions/:id/git` | Git menu: `epoch`, `revision`, `location`, `head`, nullable `branch`/`upstream`/`pushRemote`, `ahead`/`behind`, `tree`, working-session `warning`, editable `commitPrompt`, and `actions` (`kind`, `label`, nullable `blocked`/`description`) |
| `GET /api/v1/sessions/:id/git/branches` | `branches`: up to 1,000 local branches (`name`, `current`, nullable `upstream`) |
| `GET /api/v1/sessions/:id/git/status` | `text`: control-stripped `git status` output, capped at 32,000 characters |
| `GET /api/v1/sessions/:id/tree/:filter` | The session's entries as pi's /tree lists them under `filter` (below) |
| `GET /api/v1/sessions/:id/tree/entries/:entryId` | One entry's text: `text`, `clipped` |
| `GET /api/v1/sessions/:id/suggestion-model` | `model`: the `provider/modelId` the session's prompt suggestions use, or null (below) |
| `GET /api/v1/projects` | `projects`: opaque `id`, `host` (remote host name, or null for the gateway's machine), `label`, `path`; per host (the gateway's machine, then `hosts.json` order) open projects first, then most recently active. `unreachable`: `host`, `error` for each remote host that did not answer. `hosts`: the name of every remote host in `hosts.json` order, also one that has no project yet or did not answer |
| `POST /api/v1/directories` | The folders of one directory on a host, to choose where a new project starts (below). A question with a body, answered with `200`; it reads only |
| `GET /api/v1/projects/:id/sessions` | `sessions`: opaque `id`, title, lastActive, blocked reason or null |
| `POST /api/v1/projects/:id/memories` | A page of the project's memories: what a text and filters find, or what a pi session would recall for a prompt (below). A question with a body, answered with `200`; it reads only |
| `GET /api/v1/usage` | The dashboard's usage view as data (below) |
| `GET /api/v1/context` | The dashboard's context view as data: `open`, `today` and `30d` scopes with per-session rows and cumulative totals (below) |
| `GET /api/v1/commands/:requestId` | Receipt, or unknown if absent |

Sessions include those of the remote hosts in pi-dash's `hosts.json` (labelled `name@host`),
reached through the same relays as the dashboard. Session IDs are opaque SHA-256-derived
references to the host, PID, pi session ID and random bridge incarnation. A PID is never
sufficient to dispatch a command.
References are not credentials. Overview fields include revision, label/project,
status/since, attention transition key, bridge connected flag, model/thinking,
contextPercent, plan, resource/usage aggregates, and per-command disabled reasons.
Session state may also carry an optional `context.breakdown` with estimated parts, a residual and
a bounded history; it is additive, and clients that do not understand it can ignore it.
`breakdown.providerOwned` is true when the provider ran the request inside its own loop (an ACP
server, for example): pi's own prompt and tool declarations are then not what the request carried,
so they are left out of `parts` and the provider's own prompt is in `unattributed`, which the
dashboard and the phone label `provider-owned`.
Unknown values are null, not invented zero measurements. `resources.background` lists live
`bg_run` jobs and subagents with `kind`, `label`, nullable `detail` (the recorded command or
task, control-stripped and capped at 300 characters), `startedAt`, `cpu` and `memory`; an
exited session has an empty list. `cpu` and `memory` cover the job's or subagent's process
subtree, not just its supervisor. `detail` is the recorded intent, not live output. Status `stalled` remains
a CPU/inactivity heuristic that also requires no live tool subprocess. A session whose tool call waits on an
approval reports status `needs-you` labelled `approval` (or `<n> approvals`), so it stands out in the list
before the request expires. A session whose agent asked the person a question (an ACP server's
multiple-choice question, for one) reports status `needs-you` labelled `needs you` until it is answered,
not the tool that asked it. Overview
deliberately omits prompts, replies, asks,
raw errors, transcripts and tools.

Usage is computed like the dashboard's usage view (`u`): spend from the session files of the
gateway machine and of its remote hosts (each host's relay indexes its own), quotas and cooldowns
from the gateway machine's own logins. It is fetched, not streamed. `at` is the host time it was
made, and `indexing` is true until the gateway machine and every connected remote host have
finished a first scan of their session files. `quota` is an array of `{ provider, status, fetchedAt, freshUntil, message, windows }`,
or null when login state cannot be read; an empty array means no logins. `provider` is a display
label, never an email or credential. `status` is `fresh`, `stale`, `unknown`, or `unsupported`.
`fetchedAt` and `freshUntil` are host epoch milliseconds (null before any reading); `message`
is a sanitized diagnostic or null. Each window is `{ label, usedPercent, resetAt }`, with a
0–100 percentage and host epoch reset time, or `resetAt: null` when the provider reports no
reset timestamp (for example, Anthropic's unused five-hour window). `label` is the provider's
duration, and may name a separate pool: Anthropic's Fable week is `7d fable`. Clients must render
labels as plain text. A null reset does not
discard the reported balance or mean “reset due”; show “Reset time not reported” without a countdown.
Bars show `100 - usedPercent` **left**.
Clients must stop presenting a fresh reading as current at `freshUntil`, even without another
fetch. Reset expiry does not imply a refill. Stale readings retain their original timestamps;
missing windows stay missing. See [quota collection](QUOTAS.md) for polling and auth boundaries.
Legacy quota snapshots are not used.
`cooldowns` separately lists active local failover timers `{ provider, until }` (host epoch ms),
or is null if account state is unreadable. An empty list means no recorded cooldowns, **not**
available quota. These timers are not provider reset times. Update the app and host together
for this usage-response change.
`hosts` lists the remote hosts in `hosts.json` order as `{ host, status, indexing }`: `status` is
`online`, `connecting` or `offline`, and `indexing` is true while a connected host's first scan runs.
It is empty without remote hosts. A host's usage is incomplete while it is `connecting`, `offline` or
`indexing`: an offline host keeps the usage it reported before, so totals miss what it did since.
A report without `hosts` comes from a gateway that predates this: the app refuses it, and says
"Update the host: its usage report is outdated" rather than showing partial data.
`ranges` has `today` (from the host's local midnight), `7d` and `30d` (the last 168 and 720
whole hours, ending with the current one) in that order, each with `range`, `bucketHours`,
`total` (`cost`, `tokens`, `cacheHit` 0–1), and per measure (`cost`, `tokens`): `series` per
bucket from the range's start to now, the 50 largest `sessions` (`label`, `open`, `value`), the 5 largest `models` (`name`, `value`;
one model through several provider accounts or hosts counts once) and `hosts`: `{ host, value }`
for each machine, the gateway's own first (`host` null) and then each remote host in the order of
the top-level `hosts`, with or without usage. An open session's label is its overview label; any
other is `project › name`, `project › first prompt` or just `project`, with `@host` after the project
for a remote host's session (at most 200 characters).

`GET /api/v1/context` is fetched, not streamed. `at` is the host time it was made. `scopes`
has `open`, `today` and `30d` in that order, each with `scope`, `rows` and `cumulative`. A row
carries `id` (nullable), `label`, nullable `host`/`model`, measured `tokens`/`window`/`percent`,
nullable `compactAt`, `live`, `unbridged`, nullable `at`, and optional `breakdown` (same shape as
session state). `null` tokens mean unknown, never zero. Ended sessions fill only and may lack a
window until the host's catalog supplies it. `cumulative` has estimated `parts`, `compositionTokens`
(measured totals of rows with a breakdown), nullable `unattributed` (residual), `imageTokens`,
`imageBlocks`, `fillTokens`/`fillWindows` (known windows only), `near` (≥80%), `unknown`, `unbridged`,
`endedTokens`/`endedSessions`, and `hosts` (`{ host, tokens }`, gateway machine first) and `models`
(`{ model, tokens, sessions }`). Parts are estimates (chars/4); totals are measurements. No prompt,
transcript or tool-output text is projected. The endpoint is additive; the `info` capability is
`context`.

Selected detail also carries `context`: `tokens`, `window`, `percent` and nullable `breakdown` for the session's measured context and estimated composition, or null when the bridge has no measurement.

Memories are what GatPi-Harness remembers about a project: the entries of
`.pi/cognitive-automation/cognitive-memory.json` in the project directory, which every pi session of
the project loads and rewrites. `POST /api/v1/projects/:id/memories` asks about a listed project
(the `id` of `GET /api/v1/projects`, never a client-supplied path); a project of a remote host is
read by that host's relay. The body is one of two questions, with no unknown properties:

```json
{ "mode": "find", "text": "relay version", "filters": { "type": "semantic", "tag": "architecture" }, "sort": "newest", "offset": 0, "limit": 50 }
{ "mode": "recall", "text": "Why is a host refused after a relay change?", "scope": "turn" }
```

`find` lists the entries in which every word of `text` occurs (any case; in the title, text, tags,
paths, symbols, id or source; empty lists all) and which match each given filter: at most one value
for `type` (`episodic`, `semantic`, `procedural`, `strategic`), `verification`, `source` and `tag`.
`sort` is `newest` or `oldest` (by last update), `recalled` (last recalled by a session first, never
recalled last), `used` (most recalled), `confidence` or `title`. `offset` and `limit` (1–50) page
through the matches. `recall` ranks the project's memories for the prompt `text` (1–4,000
characters) exactly as GatPi-Harness does for a session, and returns the twelve a session would
recall: `scope` `turn` is what a prompt recalls when a turn starts (semantic, procedural and
strategic entries, without the session's own transcript and the automatic file and verification
records), `command` what the session's `/cognitive-memory` lists (every entry). The ranking and
scores are the harness's own for the same file (a recall asked again within a minute is not
recomputed; scores decay over days); unlike a session's recall, nothing is written, so asking does
not count as a use of a memory.

The response is `{ savedAt, error, total, skipped, matched, facets, offset, readOnly, rows }`. `savedAt` is
when the harness last wrote the file (host epoch ms), or null when the project has no memory;
`error` says why a file that exists could not be read, else null. `total` counts the file's
entries and `skipped` those among them without the fields the harness writes. `matched` is the
number of entries the question matches (`find`) or that were scored (`recall`). `facets` has, for
`type`, `verification`, `source` and `tag`, up to 50 `{ value, count }` most frequent first: what
choosing that value would list, given the text and the other filters (empty for `recall`).
`readOnly` is null when the project's memories can be changed, else the reason they cannot: an
open session of the project that would overwrite the change. Each
row is `{ id, type, title, content, tags, paths, symbols, createdAt, updatedAt, recalledAt,
recalls, confidence, verification, source, architectureWeight, speculative, expiresAt, clipped,
score, factors }`: `content` is capped at 2,000 characters (a cut text ends in `…`), lists at 20 entries,
and `clipped` is true when any of that cut the entry, which can then be removed but not edited.
`recalledAt` is null until a session recalls the entry, `expiresAt` is null unless it expires, and
`score` (0–1) with `factors` (`semantic`, `symbolic`, `recency`, `accessRecency`, `confidence`,
`verification`, `usage`, `architecture`, and the multipliers `speculativePenalty` and
`stalePenalty`) is present for `recall` only. Text is control-stripped and must be rendered as plain
text. Memory text is a session's own: it can quote prompts, replies and file contents, and is sent
only in answer to this request, never in the overview or the stream. An unlisted project is `404`,
a remote host that does not answer `503`. Requests are limited to 120 per device per minute. The
`info` capability is `memories`; [`api/fixtures/memories.json`](../api/fixtures/memories.json) holds
one page of each kind, generated through the real projection and decoded by Android JVM tests.

`POST /api/v1/projects/:id/memories/changes` adds, edits or removes one memory of a listed project.
It is a mutation like a session command: the body carries a `requestId` and the `epoch`, the
answer is `202` with a receipt, and the same replay, rate-limit and audit rules apply (see
Mutations and receipts). `change` is one of, with no unknown properties:

```json
{ "kind": "add", "draft": { "type": "procedural", "title": "Release rule", "content": "Tag only from main.", "tags": ["workflow"], "verification": "verified", "confidence": 0.9 } }
{ "kind": "update", "id": "mem_semantic_49dd897f", "updatedAt": 1768479780000, "draft": { "type": "semantic", "title": "…", "content": "…", "tags": [], "verification": "corroborated", "confidence": 0.8 } }
{ "kind": "remove", "id": "mem_semantic_49dd897f", "updatedAt": 1768479780000 }
```

A draft has a `type` (`episodic`, `semantic`, `procedural`, `strategic`), a `title` (1–200
characters, kept as one line), a `content` (1–2,000), up to 20 `tags` of one word each, a
`verification` (`verified`, `corroborated`, `inferred`, `speculative` or `stale`; an edit may also
keep what the entry already says) and a `confidence` from 0 to 1. Control characters are stripped
from what is kept. `id` and `updatedAt` are the row's as the page listed it. A malformed body is
`400`, another epoch `409`. The receipt is `accepted` once the change is in the project's store:
put there by one of the project's open pi sessions, which all save to that store and merge what
the others saved, or by the host itself when no session is open, in both cases under the store's
lock and only if the entry is still as `updatedAt` says. It is `failed` with the reason when the
host refuses it: the project is no longer listed, `readOnly` applies (the host checks again at
that moment), the entry is gone or changed since `updatedAt`, nothing differs, the entry is
`clipped`, or another memory of the type already has the same text. It is `unknown` when no
session acknowledged in time; the change may have been made. A new or edited entry gets source `user`; an edit keeps the
entry's id, `createdAt`, `recalls`, paths and symbols. The `info` capability is `memory-changes`.

Selected detail adds nullable `roadmap`: a display-only projection of the publisher's nested
viewer snapshot (`id`, `title`, `lifecycle`, `updatedAt`, workflow `complete`/`total`/`blocked`,
root `outcomes` with separate `complete`/`total`/`blocked`, `totalEntries`, and `entries`). Each
entry has `kind` (`item` or `roadmap`), dotted `path`, `title`, explicit `status`, and latest
`notes`. Paths are structural identifiers and are preserved in full within the publisher's
entry budget, not shortened like preview text. Root outcomes must not be confused with recursive workflow totals. Publisher limits
are 500 entries / 64 KiB, titles 500 characters and three notes of 200 characters per item;
`entries.length < totalEntries` means the snapshot is limited. `null` means no nested detail
was published, not zero work. Overview retains compact plan progress only. Both HTTP detail and
selected-detail stream frames carry the same sanitized projection; no new endpoint or mutation
is introduced. [`api/fixtures/roadmap.json`](../api/fixtures/roadmap.json) is generated through
the real projection and decoded by Android JVM tests.

Selected detail adds `approvals`: the decisions the session is waiting on, oldest first, at most 8, each
`{id, title, detail, since, expiresAt}`. `title` is bounded to 200 characters, `detail` to 300 or null;
`id` is an opaque request identifier preserved in full, and `expiresAt` is the host time the requester
stops waiting for an answer. An empty array means no approval is pending, not that the session never
asks. `commands.approval` is null exactly while one is pending. The bridge offers an approval only when
a dashboard or phone is connected to answer it; otherwise the requesting extension uses its own local
UI, so no request waits where nobody can see it. A requester that answered locally withdraws its request,
and the phone's card disappears. Answer with the `approval` command: it applies to that one request,
acceptance is not a standing grant, and an unknown or expired id is refused. The projection
is generated into [`api/fixtures/approvals.json`](../api/fixtures/approvals.json).

Selected detail adds `questions`: the multiple-choice questions the session is waiting on the person to
answer, oldest first, at most 8, each `{id, text, options, since}`. Several may be pending at once when an
agent asks them together. `text` is Markdown bounded to 4,000 characters; `options` lists every choice in
order, each one line of at most 300 characters; `id` is an opaque identifier preserved in full. An empty
array means no question is pending. `commands.question` is null exactly while one is pending. The
requesting extension's desktop dialog stays open beside it and the first answer from either surface wins:
the phone's answer closes the dialog, and an answer at the desktop, or the end of the turn that asked,
withdraws the question. Unlike an approval, a question is published whether or not a viewer is connected,
since it waits as long as its requester does. Answer with the `question` command: `option` is the index of
the chosen option, or null to answer in the next message instead, which declines it (the desktop's Esc).
An unknown id or an index the question does not offer is refused. The projection is generated into
[`api/fixtures/questions.json`](../api/fixtures/questions.json).

`GET /api/v1/sessions/:id/tree/:filter` lists a session's entries as pi's `/tree` lists them: `{ leafId,
matched, rows }`, where each row is `{ id, parent, kind, text, label, active }`. `filter` is one of
`default` (everything but pi's bookkeeping entries), `no-tools` (also without tool results),
`user-only` (the prompts), `labeled-only` (entries that carry a label) or `all` (everything pi
writes, bookkeeping included). `id` names an entry of that session and is kept whole: 1–64 letters,
digits, `_` or `-` (pi writes hex ids), so a listed id can always be asked for its text; `parent` is
the nearest listed entry above it, or null. Rows come after the entry they hang under, and of an
entry's continuations the one the session is on is listed first. `active` marks the rows on the
path to where the session is, and `leafId` is that entry. `kind` is `user`, `assistant`, `tool`,
`bash`, `message` (a custom message), `compaction`, `summary` (a branch summary) or `other`
(model, thinking level, title, label and other bookkeeping entries). `text` is the line that
stands for the entry, control-stripped and capped at 200 characters (a cut line ends in `…`);
`label` is the entry's label or null. At most 1,000 rows are sent, keeping the newest;
`rows.length < matched` means older listed entries are left out. A session's tree is read from
the session itself, so it needs a connected bridge: an unreachable session is `503`, an unlisted
one `404`, and a filter pi does not know `404`. `matched` counts what the filter lists, so
`user-only` on a session with no prompts is an empty tree, not an error.

`GET /api/v1/sessions/:id/tree/entries/:entryId` sends one entry's text, `{ text, clipped }`:
line breaks kept, terminal controls stripped, capped at 32,000 characters, `clipped` true when
the entry says more. An entry of another session, or one that is not in this session's file, is
`404`. Prompts, replies and tool output appear here only, never in the overview or the stream;
the phone shows this text as it is, not as Markdown. The `info` capability is `tree`.
[`api/fixtures/tree.json`](../api/fixtures/tree.json) holds one tree under `default` and one
entry, generated through the real projection and decoded by Android JVM tests.

`GET /api/v1/sessions/:id/suggestion-model` sends `{ model }`: the `provider/modelId` (control-stripped)
the session's next-prompt suggestions use, or null when none is configured. It is asked of the
session's GatPi-Harness prompt-suggestions extension (`prompt-suggestion:model`), which reads the
machine-wide choice that desktop `/prompt-suggestions-model` saves, unless `PI_PROMPT_SUGGESTIONS_MODEL`
sets that session's own. A session that cannot be asked, has no such extension, or has an unreadable
configuration is `409` with the reason. The `info` capability is `suggestion-model`. The
`suggestionModel` command (`provider`, `id`) saves another model for every session on the
session's host: the session's model registry must know it, and a session whose environment sets
the model refuses it, since the saved one would not apply there. It works whether or not the
session is idle, sends no prompt and leaves the session's own model unchanged.

Selected detail adds a 200-character last-prompt preview, `prompts` (the session's
earlier prompts to recall, oldest first), up to 32,000 characters of latest reply,
Selected detail adds a 200-character last-prompt preview, `prompts` (the session's
earlier prompts to recall, oldest first), up to 32,000 characters of latest reply,
suggested prompt, error, model choices, 20 recent tool runs, 10 bounded
side-question records and `slashCommands`. `models` lists what the session offers
(`provider/modelId`); `allModels` lists every model with configured auth when the
session is scoped to fewer, and is empty when it already offers them all. Both are
bounded to 1,000.
`slashCommands` is the prompt's command menu: `{ name, description, argumentHint, source }`
in the session's published order (built-ins pi-dash can run first, then Pi's extension
commands, prompt templates and skills), with `name` carrying no leading slash and
`source` one of `builtin`, `extension`, `prompt` or `skill`. Names and text are
control-stripped and capped at 200 characters; at most 1,000 are sent. A prompt may run
any listed command; an unknown name, or a built-in that needs desktop pi's interactive
UI, fails with an explicit reason instead of reaching the model.
Each tool run carries `name`, a 100-character `detail`
summary, `startedAt`, nullable `endedAt`, `isError`, and nullable `arguments` and
`result`: the call's JSON arguments and the text the tool returned, each bounded to
4,000 characters and absent when the bridge does not send them. Tool input and
output appear only in selected detail, never in overview broadcasts or on the
glasses. Like pi's editor history, `prompts` has each prompt once, where
it was last sent: the session's newest 100 that fit in 100,000 characters, whole, and
only those short enough for a prompt command (32,000 characters). It is not terminal
mirroring or arbitrary history access. Terminal control sequences are stripped. Raw
provider credentials and the full process environment are never projected.

## Stream

`WSS /api/v1/events` immediately sends a full overview. Every frame has `version`,
server `epoch` (random UUID on restart), per-connection strictly increasing `seq`,
and `at` (host wall-clock milliseconds).

- `snapshot`: `sessions` replaces the entire overview.
- `detail`: `id`, `detail` (or null if the selected session ended).
- `receipt`: command `receipt`, only to that device's connections.
- `heartbeat`: at least every five seconds without requiring state changes.

Client subscription: `{ "type": "subscribe", "sessionId": "OPAQUE_ID" }`;
use null to unsubscribe. One selected detail per socket. There is no delta log,
cursor replay or offline command queue. After reconnect a new full snapshot
resynchronizes state; prior per-connection sequence numbers do not carry over.
Old callbacks are generation-guarded on Android. Fifteen seconds without a valid
frame makes Android stale and disables actions. Out-of-order/incompatible frames
fail closed. Revocation closes sockets with code 4001.

Updates coalesce for 250 ms, only changed projections are sent, and slow readers
are disconnected rather than accumulating frames. Maximum body: 128 KiB;
maximum frame/backpressure: 1 MiB. Limits: 240 HTTP/upgrade requests per source IP
per minute, 60 mutation requests/device/minute, 120 memory questions/device/minute, 120 subscriptions/device/minute,
and bounded socket/device counts. There is no credential-independent health data.

## Swarm operator control

When the selected session publishes a swarm service with `control: "operator-confirmed"`, Fleet may
send one typed control command through the same authenticated session-command endpoint:

```json
{
  "requestId": "a fresh UUID",
  "epoch": "current gateway UUID",
  "revision": "revision from the selected session",
  "command": {
    "kind": "swarm",
    "commandId": "a stable UUID reused only for this action",
    "operation": "cancel",
    "runId": "swarm_...",
    "expectedSeq": 42,
    "expectedState": "running",
    "confirmation": "swarm_..."
  }
}
```

`pause`, `resume` and `cancel` require `confirmation` to equal `runId`. `message` requires
`recipient` (one member handle) and `text` (1–4,000 characters) and may omit confirmation. The
gateway refuses a run that is no longer published, a changed `expectedSeq` or `expectedState`, a
terminal run for pause/resume/cancel, and a Harness whose service descriptor does not advertise the
operation or control capability. The owning Harness repeats the stale-target and confirmation checks
immediately before dispatch.

An accepted receipt's `result` is a bounded swarm receipt:

```json
{
  "schemaVersion": 1,
  "commandId": "the command id",
  "operation": "cancel",
  "runId": "swarm_...",
  "accepted": true,
  "state": "cancelling",
  "seq": 43,
  "digest": "sha256:...",
  "ownerEpoch": 2,
  "at": "2026-10-22T12:01:00.000Z"
}
```

A message receipt also carries `postId` and `postSeq`. A repeated `commandId` with identical
content is deduplicated; different content is refused. A lost acknowledgement or a server restart
leaves the receipt `unknown`; inspect the run and session state, do not replay automatically.
Fleet never sends a control command for a stale run automatically after reconnect.

## Mutations and receipts

`POST /api/v1/sessions/:id/commands`:

```json
{
  "requestId": "a fresh UUID",
  "epoch": "current gateway UUID",
  "revision": "revision from the selected session",
  "command": { "kind": "prompt", "text": "Do this", "deliverAs": "followUp" }
}
```

Typed commands: prompt (32k characters; `steer`/`followUp` required while working),
ask (4k), approval (`id`, `accept` or `deny`), question (`id`, `option` index or null), rename (120), model (`provider`, `id`), thinking (`level`), abort,
shutdown, compact, reload, new, restart, suggest (optionally shaped by a `direction`), suggestionModel (`provider`, `id`), dismiss,
tree (`entryId`, `summarize`, optional `instructions`), label (`entryId`, `label`) and swarm
(`commandId`, `operation`, `runId`, `expectedSeq`, optional `expectedState`, confirmation or message
fields). No unknown properties/commands are accepted. Dismiss is
the only command for an exited session and does not reach a bridge: it removes the
session from the overview and from the dashboard (`d` there does the same for the
gateway; both record dismissals in `$XDG_RUNTIME_DIR/pi-dash/dismissed/` on the session's host,
whose relay reports them to controllers on other machines). A prompt beginning with
`/` runs a slash command in the session: Pi's extension commands, prompt templates and
skills (`/skill:name`) go through Pi's own dispatch, and the built-ins with a remote
equivalent (`model`, `thinking`, `compact`, `new`/`clear`, `reload`, `name`,
`quit`/`exit`) execute directly. An unknown command, a command that needs desktop pi's
interactive UI, or an idle-only command while the session works fails with a reason
instead of reaching the model as literal text. Prompts
still grant the session its normal tool authority, so a paired phone is privileged.
Compact requires idle state. Ask is refused while another side question is active.
Reload, new session and restart require idle state and no answering side question. Reload
refreshes pi's resources without clearing its conversation. New session starts a fresh
conversation in the same project, like desktop `/new` or `/clear`; the previous conversation
stays saved in pi's history. Restart also requires a saved session file:
the session's host gracefully closes pi, waits up to 15 seconds for its process and launch
reservation to exit, then launches `pi --session` with that same file in the same project.
It never launches a replacement after an uncertain shutdown ACK or an exit timeout.
A restart acceptance means screen accepted the replacement launch, not that pi finished startup.
Reload, new session and restart create a new session incarnation; reselect it from the overview.
`{kind: "suggest"}` (optionally with `direction`, up to 2000 characters) requires idle state and
requests the existing GatPi-Harness publisher's manual retry via `prompt-suggestion:request`. The
direction shapes the next suggestion; it is never sent as a prompt and never written to the
session. The publisher responds synchronously with
acceptance or an explicit error; a missing/older publisher fails the command. Acceptance
starts generation, not an agent turn. The resulting `suggestion` arrives in session detail;
no prompt, draft, or transcript is modified. Desktop Ctrl+R policy and editor gates apply.
The bridge independently checks the exact target immediately before dispatch.

`tree` moves a session like choosing an entry in pi's `/tree`: `{kind: "tree", entryId, summarize,
instructions?}`. Going to a `user` entry, or to a `message` an extension injected, puts the session
*before* it and restores its text into pi's own editor, so sending it again is another branch;
going to any other entry puts the session *after* it. `entryId` must be an entry of that session,
and the session's own position is refused ("Already at this point"). It requires an idle session
and no active side question, and a prompt is refused while a summarized move runs
(`summarizing`). With `summarize: true` pi first writes a summary of the branch it leaves, in its
own way or following `instructions` (1–2,000 characters; refused with `summarize: false`), and
only then moves; the move is pi's own, so the receipt means pi dispatched it, not that it has
finished — read the tree again to see where the session is. An entry that has since gone is
refused. `label` sets `label` (up to 100 characters; empty clears it) on `entryId` of that
session; unlike a move it does not need an idle session. Neither writes a prompt: the restored
text stays a draft in the session's editor.

`POST /api/v1/sessions` launches a new session in a listed project, on that
project's host: `{requestId, epoch, projectId}`. Include `sessionRef` from that
project's history to resume. Projects are the same choices as the dashboard's `n`
picker on each host: every directory with pi session history plus the directories
of open sessions. A remote launch whose answer is lost has an unknown outcome. Current
ownership checks and shared exclusive resume reservations apply; launch arguments
are not accepted, and a session file is only ever one of a listed project's history.

A new project is the same request with a directory in place of a project:
`{requestId, epoch, directory: {host, path, folder?}}`, like **New project…** in the
dashboard's `n` picker. `host` is a remote host's name (one of `hosts` in
`GET /api/v1/projects`) or null for the gateway's machine; `path` is a directory there,
absolute or under that host's home (`~`, `~/…`), up to 4,096 characters. Without `folder`
pi starts in `path`, which pi need not have run in before. With `folder` (1–255
characters, trimmed) the host first makes a folder of that name in `path` and pi starts in
it: one name, so `/`, `\`, `.`, `..` and control characters are refused, the parents are
never made, and a name that exists is refused (`… already exists; open it instead`)
rather than taken over. A launch that fails after the folder was made removes the folder
again. The host that runs the session checks the path, makes the folder and starts pi;
what it refuses is the receipt's `error` (`… does not exist`, `… is not a directory`,
`… is not an absolute path`, `Could not create …: permission denied`), and a host this
gateway does not list is `Host is not configured here; refresh`. One request names a
listed project or a directory, never both (`400`). The audit records the action as
`new-project` or `new-folder` with an opaque reference to the host, path and folder, not the path.

With capability `trust-folder`, a fresh launch may include a top-level `trustFolder: true`, e.g.
`{requestId, epoch, directory: {host: null, path: "/srv/code", folder: "demo"}, trustFolder: true}`.
This explicitly approves `/srv/code/demo`, not `/srv/code`. The same field is available with
`projectId` but never `sessionRef`. Omit it for normal Pi trust handling. Other values, a separate
trust path and trust on resume are invalid (`400`). The choice is part of the original receipted
launch, marked `:trust-folder` in the audit. The launch host (relay v15 for remote projects)
rejects a changed canonical path. The global Fleet bridge answers Pi's startup `project_trust`
event for that exact working directory with `remember: true`. Pi owns persistence and inheritance;
no event means no saved change. Launch acceptance still means Screen started, not that Pi connected.

`POST /api/v1/directories` lists where a new project can start: `{host, path}` as above,
answered with `{host, path, parent, directories, truncated}`. `path` is the directory
itself, absolute and with symbolic links resolved, and `parent` the directory it is in
(null at a root). `directories` are its folders, links to folders included, as `name`
and `path`: the path is the host's own and is sent back as it is, to list that folder
or to start pi in it, so a client never joins paths itself. They are in the dashboard's
order: by name without regard to case, numbers by value, hidden ones (`.…`) last. At
most 1,000 are named; `truncated` says that there are more. Only folders are named:
no file is listed, read or downloaded, and a folder whose name has control characters is
left out. A directory that is missing, not a directory, unreadable or not absolute is
`409` with the reason (prefixed `host: ` for a remote host, also when that host does not
answer), an unlisted host `404`, a malformed question `400`. It is rate-limited with the
other questions (120 a minute per device) and leaves no receipt. The `info` capability is
`new-project`; [`api/fixtures/directories.json`](../api/fixtures/directories.json) holds
two answers, generated through the real projection and decoded by Android JVM tests.

Listing folders and starting pi anywhere the gateway's user may enter or create a folder
is new authority for a paired device over what `projectId` allowed, though no more than a
prompt already has: a session runs tools as that user. Treat pairing accordingly.

`POST /api/v1/sessions/:id/git` runs a confirmed git action on that session's host:
`{requestId, epoch, revision, action}`. Use the **git menu's** revision (not the session
revision). Actions are `{kind: "pull"}`, `{kind: "push"}`, or
`{kind: "switch", branch: "existing-local-branch"}`. No paths, shell commands, force
flags or arbitrary remotes are accepted. The gateway re-reads git and checks the
menu fingerprint (including HEAD's commit ID) and current session before dispatch; changed state requires refresh
and a new confirmation. This is not a filesystem lock against external git users.
Pull is `--ff-only` and requires a branch/upstream. Push requires a branch and uses
its upstream, or offers `push -u REMOTE HEAD` only with exactly one remote. Switch
requires a clean tree and another existing local branch. Ahead/behind is based on
local remote-tracking refs; reading/refreshing the menu does not fetch. Review/commit
only pre-fills the phone's prompt editor with the TUI's prompt (including “Do not push”);
it uses the existing prompt endpoint only when the operator presses Send.

Git mutations share the same receipts, rate limits, audit, epoch checks and no-replay
policy as session commands. An accepted git receipt means the git process completed;
refresh the menu/status to inspect its result. An interrupted git mutation (timeout or
output limit), or a lost remote mutation acknowledgement, is unknown, not a safe-to-retry failure. Git queries remain available while a receipt
is pending so the operator can inspect before dismissing it.

A mutation returns a receipt:
`{requestId, state, at, error?, result?}`. States are `received`, `accepted`, `failed`,
`unknown`. `result` carries a typed bridge result, such as a swarm command receipt.
Acceptance is dispatch acknowledgement, not eventual turn completion.
Bridge disconnect/timeout after dispatch is unknown, never a guaranteed failure.
The gateway records at most 1,000 receipts/device for 24 hours in memory. Reusing
an ID with identical content returns the same receipt, not another dispatch;
different content is 409. Server restart creates a new epoch and loses receipts.
There is no claim of durable exactly-once execution across restarts.

Android persists one pending receipt before sending, disables automatic POST
retry/redirect and never resends after transport uncertainty. Reconnect queries
its receipt and state. An old epoch/absent receipt requires explicit human
inspection, not a guessed retry. A rejected stale revision/identity requires a
fresh selection and confirmation.

Auditing records time, opaque device/target ID, action kind and outcome only.
It does not contain prompts, replies, tokens or BLE payloads. See the
[operations guide](ANDROID.md) for credential/storage retention and recovery.
