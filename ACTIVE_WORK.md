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

### 2026-12-13 — Separate installable distribution

Mat clarified that products should remain independent unless coupling
is required. Prepared a separate @myrqyry/chatbus-cli 0.1.0 npm artifact;
root library manifest remains private, existing Git consumers unchanged.
No Soma/OBS/browser/companion bundle. Staging allowlist: cli.mjs,
package.json, README.md, LICENSE, NOTICE. Exact youtube-chat-next 3.1.0
external dependency, optional tiktok-live-connector 2.4.0 peer. Node 24+,
no installation lifecycle scripts. Scope availability/ownership is not
proved by the public registry 404.

RED absent staged manifest; GREEN npm pack dry-run/actual inventory,
real isolated global-prefix npm install (31 packages), installed
bin/version/doctor, optional driver absence, full executable contract
passed. POSIX Linux only; no transitive dependency security audit or
Windows/macOS qualification. Artifact and receipts:
Windows loam-experiments/chatbus-npm.YMwNDD/
myrqyry-chatbus-cli-0.1.0.tgz
SHA256 0790f6c2004cf082701b8b7569f8c48a4e608ba148260f3c5b6f52006955beb0.
No publish, push, trusted publisher setup or private Soma disclosure.

### 2026-12-13 — npm release security preflight

Reinstalled the exact staged CLI tarball in a fresh RAM-backed local
consumer with scripts disabled. Registry npm audit --omit=dev reported
zero known vulnerabilities for the resolved 31 packages at this check.
Manifest license inventory: Chatbus ELv2, 28 MIT, one Apache-2.0 and
one 0BSD package. Every installed manifest declared a license and none
declared preinstall/install/postinstall scripts. This is a manifest
inventory, not a legal opinion or exhaustive supply-chain review.
Optional TikTok peer was not installed or audited in this configuration.

Verified the five regular-file archive members and original SHA256.
Pattern scan found no recognizable private keys, common provider token
formats, credential-bearing URLs or local user storage paths; not a
proof of absence of all secrets. Rebuilt in a distinct output directory;
the resulting tarball was byte-identical. Actual installed version
smoke passed. Receipts in Windows loam-experiments/chatbus-npm.YMwNDD/
(release-audit.json, release-audit-lock.json, release-dependency-inventory.json,
rebuild-pack.log). Temporary consumer removed.

npm whoami did not establish an authenticated identity, and public
registry lookup did not return a package version. Namespace ownership,
account authorization and any trusted publishing configuration remain
unverified. Release still requires deliberate publication approval and
account setup; no registry publication, credential changes, push or
private Soma publication. Linux only; Windows/macOS unqualified.
