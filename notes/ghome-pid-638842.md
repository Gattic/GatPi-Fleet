# ghome PID 638842 — investigation report

Host: ghome (`C-137`), user `robert`
Investigated: 2026-12-13, after the fleet roll to `f4c3090`
Scope: whether the disappearance of pi PID `638842` is attributable to the fleet update tooling
Status: **identity inferred, not proven** — the process no longer exists and no log names it

## Question

A baseline snapshot of ghome recorded a pi process, PID `638842`. After the 7-host fleet
batch (`20261213T184938Z-f4c3090`) that PID was absent, while `638882`, `638908`, `638977`
and `1027785` remained. Did the fleet roll terminate it?

## Method (all read-only on ghome)

| check | command |
|---|---|
| live processes and start times | `ps -o pid=,ppid=,lstart=,etime=,args= -p …` |
| pi-dash per-process sockets | `ls -la /run/user/1000/pi-dash` |
| pi-dash session recovery records | `cat ~/.pi/agent/pi-dash/recovery/*.json` |
| screen owners | `screen -ls`, `ls -l /run/screen/S-robert` |
| journal, day-wide | `journalctl -S "2026-12-13 00:00:00" \| grep 638842` |
| journal, window | `journalctl -S "2026-12-13 13:00" -U "2026-12-13 14:00"` filtered for oom/kill/session |
| kernel log | `journalctl -k -S "2026-12-13 13:00" -U "2026-12-13 14:00"` |
| crashes | `coredumpctl list` |
| session activity | `ls -lt ~/.pi/agent/sessions/*/*.jsonl` |
| tooling signal paths | `grep -nE '\b(kill\|pkill\|killall\|systemctl\|reboot\|shutdown)\b'` over the three fleet scripts |

## Evidence

| source | finding |
|---|---|
| `/run/user/1000/pi-dash/*.sock` | sockets only for `638882`, `638908`, `638977`, `1541542` — none for `638842` |
| `~/.pi/agent/pi-dash/recovery/` | maps `638882`→NewGat-Trade, `638908`→HavenModels, `638977`→PloppyPals, `1541542`→Play2Train — no record for `638842` |
| `screen -ls` / `/run/screen/S-robert` | screen owners `638879` (NewGat-Trade), `638905` (HavenModels), `638974` (PloppyPals), `1541540` (Play2Train), plus older screens — `638842` is not a screen |
| `journalctl` 2026-12-13 | zero occurrences of `638842` |
| `journalctl` 13:00–14:00 | only sshd/logind session churn (our own SSH connections) and unrelated units (`run-timeshift-*.mount`, `fwupd-refresh.service`); no process kill, no unit stop tied to pi |
| kernel log 13:00–14:00 | no OOM, no "killed process", no segfault |
| `coredumpctl list` | no `pi` entry in the window (only unrelated Play2Train/NewGat-Trade test binaries from Dec 11–12) |
| fleet scripts | `update-fleet.sh`, `fleet-host-update.sh`, `fleet-retention-sweep.sh` contain **no** `kill`, `pkill`, `killall`, `systemctl`, `reboot` or `shutdown` call |

Supporting observations: the three Dec 12 screens and their pi children still run
(`638879`/`638882`, `638905`/`638908`, `638974`/`638977`); `1027785` is a pi for
`/home/mattc/dev/GoblinSalvageCo` with no pi-dash socket; `1541542` is the Play2Train
session. pi-dash recorded a dismissal (`28e48076…`) at 13:08, and the PloppyPals session
file `2026-12-12T14-49-27-373Z…` has its last write at 13:08.

## Timeline (EST, host local = UTC−5)

| time | event |
|---|---|
| Dec 12 15:58 | launch burst creates screens `638879`, `638905`, `638974` and pi children `638882`, `638908`, `638977`; `638842` sits immediately below this PID block |
| Dec 13 09:39 | Play2Train screen `1541540` + pi `1541542` start |
| Dec 13 13:08 | pi-dash dismissal `28e48076…`; PloppyPals session file last written |
| Dec 13 13:29 | fleet preflight (read-only on hosts) |
| Dec 13 13:49 | 7-host batch roll |
| Dec 13 13:51 | ghome backup dir `fleet-update-…-f4c3090-…` created |

The absence was already established by the post-batch probe; the exit therefore precedes
13:29 and cannot be caused by the 13:49 roll.

## Assessment — inferred identity

`638842` was **not a pi session process**: it has no pi-dash socket, no recovery record, no
screen, no session-file mapping, and no journal footprint. Two candidate identities fit the
evidence:

1. **Auxiliary process from the Dec 12 15:58 launch burst** (most likely). Its PID is
   immediately below the three screen owners created in that burst, consistent with a
   short-lived launcher parent that exits once the screen is detached.
2. **A session that ended around 13:08**, coinciding with the pi-dash dismissal and the
   PloppyPals session file's final write.

Neither candidate involves the fleet tooling, which has no process-signalling path, and the
roll does not rebuild a runtime that is already current (`pi=823b7be0` was current on
ghome).

**Conclusion: the disappearance is not attributable to the fleet roll.** This conclusion
rests on the absence of any signalling path plus the absence of any journal/kernel/crash
record; it does not rest on a positive identification of the process.

## Correction to the earlier report

An earlier statement claimed `1541542` was a *new* PID appearing after the batch. That was
wrong: `lstart` is Sun Dec 13 **09:39:12**, about four hours before the batch, and it is the
Play2Train session paired with screen `1541540` (09:39:13). It was hidden by a `head -20`
truncation in the first `pgrep -a pi` probe, not spawned later. There is no restart
correlated with the roll.

## Residual uncertainty

The process is gone and no log names it, so its identity is **inferred**. What would settle
it:

- a retained copy of the baseline `ps` output showing `638842`'s command line, or
- journal/session records from the exit window if the host had per-process accounting
  (`acct`/`psacct`) enabled, which it does not.

Until then, treat the entry as an unexplained auxiliary process, not a fleet regression.

## Reproduction

```bash
ssh ghome 'ps -o pid=,ppid=,lstart=,etime=,args= -p 638882,638908,638977,1027785,1541542'
ssh ghome 'ls -la /run/user/1000/pi-dash; cat ~/.pi/agent/pi-dash/recovery/*.json'
ssh ghome 'screen -ls'
ssh ghome 'journalctl -S "2026-12-13 00:00:00" --no-pager | grep -c 638842'
ssh ghome 'journalctl -k -S "2026-12-13 13:00" -U "2026-12-13 14:00" --no-pager | grep -iE "oom|killed process|segfault"'
ssh ghome 'coredumpctl list | tail'
grep -nE '\b(kill|pkill|killall|systemctl|reboot|shutdown)\b' \
  scripts/update-fleet.sh scripts/fleet-host-update.sh scripts/fleet-retention-sweep.sh
```

## Roadmap linkage

This report closes roadmap item **3.1.4** ("Explain ghome pi PID 638842 disappearance")
under the batch milestone of roadmap `roadmap_b2b7922dd181` ("Roll d0104a5bd to all ten
fleet hosts"). That roadmap settled at 27/27 workflow items and 7/7 outcomes when the
milestone closed, after which its items are no longer mutable, so the backlink is recorded
here instead of in the item note:

- roadmap: `roadmap_b2b7922dd181` — batch milestone `3`, item `3.1.4`
- conclusion: not attributable to the fleet roll; identity inferred, not proven
