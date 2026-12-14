# Active work

## 2026-12-13 — Chatbus headless robot CLI

Implemented the supplied AI Studio CLI interface specification (paste
SHA-256 b8bff6098e70d2be991e2f948d16814b7c783eea4be564d53623ee850f6429b0)
against 4069eea. New isolated Node 24 entry and bin, no runtime dependency
or library export change. Existing platform modules own parsing,
projection, timeline and live connections. Kick subscription owners
gain a GET-only dryRun option; real mutations still require explicit
confirmation and existing readback. Offline Kick normalization overwrites
the legacy live origin with replay. Existing event provenance retained.
Explicit stdin only; all listener modes have a default deadline.
Safe own-property projection, named credential field redaction and
generic upstream diagnostics; not a universal secret scanner.

RED absent CLI; subsequent red/green covered nested projection,
multi-frame normalization and schema metadata. Eight CLI tests, 525
total tests in 86 files, strict typecheck, CLI/browser/companion builds,
executable smoke including actual loopback HTTP and controlled IRC
transport. Preview tests verify GET-only and broadcaster ownership.
CI now builds and smoke-tests the executable before the unchanged
browser build. No actual webhook write, external live provider,
global installation, active companion restart or push. Verification
receipts under Windows loam-experiments/chatbus-cli.*; docs/cli.md is
the current contract. No cross-platform/hosted CI qualification.

### 2026-12-13 — CLI installation and live read qualification

The built 09e4abd CLI was qualified against actual public transports
without credentials or writes. Twitch IRC on myrqyry connected,
received one live room-state signal and exited 0 after the 10-second
deadline. No viewer message was observed. Kick lookup of myrqyry
returned structured RESOURCE_NOT_FOUND (exit 4). On a known public
Kick channel, connection succeeded and a replayed stream-online
snapshot followed by four live message signals reached the exact
five-event bound (exit 0). Only signal type and origin were retained
in the public Kick capture. No YouTube/TikTok live qualification,
no paid signing call or production webhook mutation.

User-local executable links now exist: chatbus points to the checkout's
dist/cli.mjs, soma-cli points to a verified copy of the staged 9aa18dc
binary under ~/.local/opt/soma-cli/bin. Both are callable from /tmp,
no global install or existing names replaced, no actual OBS profile
written. Rebuild Chatbus after source changes; refresh the Soma
installed copy after future native CLI builds. Added a real subprocess
SIGTERM regression using the controlled IRC transport. Receipts remain
on the Windows drive. No push.
