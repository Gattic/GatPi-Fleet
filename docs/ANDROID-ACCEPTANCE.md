# Android/G1 acceptance status

This is a **software release candidate, not a hardware-accepted release**. The
Android app, the intranet gateway and the G1 display path are covered by host,
JVM and connected-UI tests; live G1 hardware, screen-off, recovery and battery
acceptance remain open. Earlier G1 PoC results are protocol evidence, not tests
of this app.

This page records the gate structure and what remains unproven. Per-run operator
ledgers, device identifiers, network addresses and local paths are deliberately
not retained in the repository.

## Automated and connected evidence

| Gate | What it establishes |
|---|---|
| TypeScript strict typecheck (`npm run check`) | Host sources and the bridge type-check against the current pi runtime |
| Host tests (`npm test`) | Gateway authentication, TLS, receipts, revocation, canonical project roots, launch reservations, address handling and configuration checks |
| Real pi/screen end-to-end (`npm run test:e2e`) | Bridge, hub and session behaviour against a real pi process |
| Android app + G1 JVM tests | Pairing, certificate/hostname/fingerprint validation, redirect rejection, address ordering and fallback, card bounds, alert dedupe, attention-notification transitions and ids, protocol packets, ACK/event parsing and measured pagination |
| Android lint and `assembleDebug` / `assembleDebugAndroidTest` | Build and lint gates |
| Connected UI instrumentation | Sessions → Glasses → Pairing → Sessions navigation on a physical device (pairing-safe: the test package is removed afterwards) |

The automated suites do not simulate a radio or establish physical GATT
lifecycle reliability. Connected instrumentation exercises UI reachability, not
host/session control or Bluetooth monitoring.

## What remains untested

- Live G1 connection, both-lens overview, paging, gestures and recovery on this
  app and firmware.
- Screen-off, battery and walking trials.
- Pairing, revocation and re-pair flows against a production gateway on real
  hardware.
- Remote-host sessions, dismiss propagation and confirmation invalidation across
  `/new`, `/reload`, gateway restart and network loss.
- Background monitoring and attention notifications while the screen is off, and
  under OEM battery policy.
- The app on an API 37 device, where targeting API 37 changes runtime behaviour. After
  the move to target API 37 (AGP 9.5.3, Compose BOM 2026.12.00) all 87 instrumented
  tests passed on an API 35 emulator on 2026-12-06, where those changes do not apply.
  Both API 37 images on that build host (android-37.0 google_apis and aosp_atd)
  restart system_server in a loop: AdvancedProtectionService rejects the feature flag
  `android.security.aapm_feature_disable_insecure_wifi_autojoin`.
  On 2026-12-07 that build, installed on a Samsung SM-F976B with Android 17 (API 37),
  stayed offline: without `ACCESS_LOCAL_NETWORK` the app's connections to the
  gateway's VPN address and to the LAN timed out while internet addresses worked.
  Apps targeting API 36 or lower are granted the permission implicitly. The app now
  declares it and asks for it on first launch.
- The session-tree sheet on a phone through a gateway, with a live session. Its
  instrumented `TreeSheetTest` cases (filters, search, folding, entry actions) first
  ran on an API 35 emulator on 2026-12-06, after the tree was merged: four failed,
  three from faults in the tests and one because the sheet said "Loading the tree…"
  twice while it loaded. With fix/tree-sheet-tests all eleven pass.
- **Manage → Prompt suggestions** on a phone through a gateway: choosing a model there
  and the host's other sessions suggesting with it. On 2026-12-06 the five
  `SuggestionModelCardTest` cases (asking first, choosing, none selected, asking again,
  error and retry) passed on an API 35 (google_apis, x86_64) emulator, with
  `ModelSelectorTest`, `SessionControlsTest` and `SessionTabsTest`; and the bridge and
  the real GatPi-Harness extension read and saved the model together in a real pi.
  `SessionReviewScrollTest` failed in that run: since c6a0604 **Ask AI to review/commit**
  prepared the draft without switching to Chat, which fix/review-commit-opens-chat
  restores (the test passes with it). On that build host the
  emulator crashed during startup with `-gpu swiftshader_indirect` or `-gpu guest` (API 37
  ATD and API 35 images); an API 35 google_apis AVD started with `-gpu host` booted.
- A question from a live Antigravity ACP session answered on the phone: the
  session listed as needs you, the Question card in place of the prompt, a batch
  answered in turn, and pi's desktop dialog closing. `SessionQuestionsTest` ran on
  an API 35 emulator, and the bridge was driven by GatPi-Harness's requester over
  its socket, but not with a real ACP server, gateway and phone.
- **New project** on a phone through a gateway: choosing a folder of the gateway's
  machine or of a remote host, opening pi in it and in a new folder made there, and
  the session appearing in Sessions. On 2026-12-09 the five `NewProjectScreenTest`
  cases (entering and leaving folders, the host chips, a new folder's name, a
  listing cut short, a folder that cannot be listed, nothing offered offline or while
  an action is pending) and the four `ProjectsScreenTest` cases passed on an API 35
  (google_apis, x86_64) emulator; the gateway's answers and launches ran in host
  tests against a real gateway and relay, with a stub in place of screen. The app was
  not paired with a gateway for it.

## Physical acceptance procedure

Mark a box only with a dated observation for this app, firmware and phone.

### A. Feasibility and ownership

- [ ] The app installs and launches on the target phone without granting more
      permissions than the flow needs.
- [ ] Pairing requires an explicit fingerprint comparison; no insecure recovery
      path exists.
- [ ] Revocation on the host closes existing authenticated streams within five
      seconds and rejects new requests.

### B. Phone security and controls

- [ ] Credentials, drafts and pending receipts are encrypted at rest with a
      Keystore-backed key and excluded from backup and device transfer.
- [ ] Screenshots and recents capture are allowed (no `FLAG_SECURE`).
- [ ] Prompt recall steps through earlier prompts newest first; stepping past the
      newest restores the draft.
- [ ] A submitted action is never replayed after a lost acknowledgement; an
      uncertain outcome requires state inspection.
- [ ] Force-stop/reopen preserves the encrypted pending receipt; drafts survive
      locally and are never auto-submitted.
- [ ] Revoking while a stream is open disables controls and closes the stream;
      local erase removes credentials without claiming host revocation.
- [ ] Background monitoring survives closing the app and stops only when turned
      off in Pairing, force-stopped or ended by the system.
- [ ] Turning monitoring on asks for `POST_NOTIFICATIONS` on Android 13+; the
      foreground service runs as `connectedDevice` with one minimal, silent
      notification that carries no actions, can be dismissed on Android 13+
      while monitoring continues, and denying the permission leaves monitoring
      off while the open dashboard still works.
- [ ] One attention transition produces one notification per session; a
      reconnect or unchanged snapshot does not replay it, and it disappears when
      the session stops needing you.

### C. G1 policy and recovery

- [ ] Overview, pinned session and explicit excerpt render correctly; phone
      Previous/Next changes pages without flooding the display.
- [ ] One new attention transition alerts once; unchanged snapshots and
      reconnects do not replay it.
- [ ] Double-tap dismissal persists through host updates; triple-tap Silent Mode
      suppresses display and returning from it never approves an action.
- [ ] Losing one temple leaves the peer heartbeat active and never reports both
      lenses confirmed without evidence.
- [ ] Case/remove/re-wear, Bluetooth toggling, permission revocation and repeated
      service stop/start leave no stale callback or leaked wake lock.

### D. Screen-off, battery and walking trial

- [ ] Lock the phone for 15 minutes, then at least one hour with monitoring
      explicitly running; observe both-arm heartbeat, Wi-Fi state and whether the
      foreground service survives OEM battery policy.
- [ ] With background monitoring enabled, lock the phone, let a session start
      needing you and confirm the notification arrives under the same OEM
      policy; note any delay and whether Android's battery setting was changed.
- [ ] Measure start/end phone and temple battery levels, duration, screen usage,
      update frequency and reconnect counts; do not infer drain from a PoC or
      emulator.
- [ ] Repeat a desk-away/walking session and verify glance legibility, stale
      indicators and safe phone-only confirmation.
- [ ] Stop/force-stop/reboot does not silently resume monitoring, and the
      12-hour cap ends visibly.

## Completion rule

Do not mark hardware acceptance complete until A–D have dated observations for
this app, firmware and phone. Retain concise metadata results and failures; do
not retain secrets, full BLE payloads, user replies or redundant fixture copies.
Follow-on PLAN-5 parity (Git/Hermes and phone restart) remains separately scoped,
not hidden behind unsupported mobile buttons.

## Swarm control parity decision (M5)

The authenticated operator-control surface is implemented for the pi-dash TUI: pause, resume, cancel
and message are confirmation-bound, stale-target-checked against the run sequence/state, routed to
the owning Harness through the session bridge, and return a typed receipt. The gateway and bridge
tests cover authorization, confirmation, stale targets, terminal runs and receipt lookup.

Android remains a read-only swarm consumer in this release. No Android swarm control buttons are
exposed, because the phone has no swarm projection/control screen yet and its pending-receipt and
confirmation flows have not been exercised against a real device. This is an explicit parity
decision, not an unsupported-looking control hidden behind a disabled button.

Device acceptance status for swarm control: **not run**. Unit, bridge and gateway tests are not a
substitute. Before Android control parity is claimed, the phone needs a swarm screen, the same typed
command and receipt persistence, a visible stale-target confirmation, and a dated physical-device
run covering cancel/message authorization and reconnect behavior. Until then Android keeps the
existing G1 read-only posture.
