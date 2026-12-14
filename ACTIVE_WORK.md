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
