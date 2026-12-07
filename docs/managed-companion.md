# Managed local companion (development checkpoint)

Decision: zero manual service management, not zero background services.
Prefer direct browser transports when sufficient. Where a Node/native
transport is useful, a desktop/OBS host should start and own it automatically.
No required hosted relay, system daemon, shell command, or terminal window.

## Current implementation

`pnpm build:companion` builds `dist/companion.mjs` and
`dist/companion-launcher.mjs`. This is a development build, not an OBS plugin
or self-contained installer. The build requires Node 24 and the existing
lockfile-resolved dependencies. TikTok requires the optional host dependency
`tiktok-live-connector@2.4.0` and may require signing configuration. Do not
redistribute npm bundles or a Node runtime without packaging/license review.

The Node-only `@myrqyry/chatbus/companion` launcher starts the child with
an absolute installed entry path and optional explicit runtime path, no shell,
and three private pipes. Concurrent acquisitions of one manager coalesce
to one child. Each lease has the endpoint, local capability token, an
`exited` promise, and idempotent async release. Last release ends stdin;
the child closes its relay and provider sessions and exits. Parent pipe
loss also exits the child; the manager bounds normal shutdown with a kill
deadline. Unexpected exit invalidates that generation; a subsequent
acquisition starts a fresh generation. Active consumers must reconnect
after exit; automatic reconnect/backoff at the host layer is not yet wired.

## Native host protocol

The executable is Node plus the built companion entry. Keep stdin open for
the desired process lifetime. Read the first newline-delimited stdout JSON
object (`type: ready`, `protocol: 1`, `origin`, `token`); treat it as
private and validate it. Do not log it, expose it to browser scripts, embed
it in overlay URLs, write it to disk, or accept it from untrusted sources.
Drain remaining stdout/stderr without forwarding potentially sensitive
provider output. EOF on stdin, SIGTERM or SIGINT initiates teardown.

The child binds an OS-assigned port on 127.0.0.1 only. Native clients open
`/api/chatbus/live` using the existing Chatbus relay protocol, with exact
local Origin and `Authorization: Bearer <token>` HTTP upgrade header.
The randomly generated per-process capability is checked in constant time;
untrusted origins, invalid Host, non-loopback peer or wrong token are
rejected. HTTP routes return 404; there is no cross-origin browser bridge,
unauthenticated discovery endpoint, provider credential input or persistent
server. This is a local-process boundary, not a defense against malware
already running as the same user.

The room pool normalizes public Kick and TikTok channels, preserves
case-sensitive YouTube video IDs, shares one provider per room, retains
only current connection state, and does not replay previously received
events to later clients. No OAuth is routed through this service. Twitch
continues to use the already-verified direct browser transport; the
companion supports Kick, optional public YouTube InnerTube, and optional
TikTok. Only Kick has been verified live through this process.
Provider errors and authorization requirements remain provider-specific.
Do not assume TikTok signing is free or that unofficial public readers
are stable or equivalent to official event APIs.

## Integration boundary — corrected product direction

Overlay Kit is a browser-source application, not a native OBS plugin.
The normal user journey is configure an overlay, copy its URL, and use
it as an ordinary browser source. No separate companion installation,
runtime setup, startup action, service configuration, or process
management is acceptable. The existence of a supporting service should
be invisible during normal use.

GitHub Pages cannot launch a native process. Prefer browser-native
transports and workers there. If a feature requires a backend, evaluate
the existing hosted application path, with its lifecycle managed behind
the scenes; do not advertise that capability as available on static
Pages until verified. A future local edition must bundle and own any
necessary runtime as part of the product itself, not ask users to
install a separate helper. Preserve local-first processing where feasible.

The managed companion remains a reusable internal development component,
not a required product dependency. OBS native integration is deferred
unless a distinct feature needs it (for example, richer native OBS
event data). OBS remains a browser-source consumer in the current scope.
No compulsory localhost bridge, exposed credentials, or new service
installation workflow. Active crash reconnection and packaged runtime
integration remain unfinished. Validate the actual end-to-end user
journey before claiming invisible lifecycle management.

## Verification, 2026-11-28

- Eight new tests: normalized room identity, single provider startup,
  surviving clients and final close, pending setup cancellation, real socket
  authorization, on-demand child launch/coalescing, restart after child exit,
  real owner death/pipe EOF, and startup failure recovery (some tests cover
  multiple assertions).
- All 382 tests, typecheck, browser build and companion build pass.
- `node scripts/companion-live-smoke.mjs` used the actual built child and two
  authenticated native WebSocket clients with live Kick chat (gaules).
  Both received common real message IDs; the surviving client continued
  receiving after the first release, and the final release stopped the
  process. No actual OBS plugin, live YouTube or live TikTok test yet.

## Native TikTok channel pipe — 2026-12-07

The companion build also emits dist/tiktok-pipe.mjs for a read-only
native Chatterino12 channel. This entry reuses connectTikTokChat without
binding a port. The owner launches Node 24 with the absolute entry path
and normalized public room as arguments, keeps stdin open, and reads
newline-delimited relay v1 state/event/error packets on stdout. Raw SDK
payloads are removed. Stderr is drained without logging it, packets and
queued output are bounded, and EOF, terminal disconnect or error closes
the provider. No automatic signing retry. This is a separate local
process and is not linked into the GPL native module. Local dependency
installation and license requirements remain unchanged.

A controlled driver test verifies the packet projection and ownership;
the full 413-test suite, typecheck and companion build passed. Actual
native dock testing uses a controlled private-pipe fixture. Live TikTok
network/signing availability is not established by those tests.

## Native YouTube public live channel pipe — 2026-12-07

The companion build emits dist/youtube-pipe.mjs alongside the TikTok
entry. The native owner passes an explicit public YouTube handle,
channel ID, video ID, or accepted HTTPS YouTube URL; case-sensitive
IDs are retained. This uses the existing optional Node InnerTube
reader (youtube-chat-next 3.1.0), not an implicit fallback from the
official credentialed transport. Live chat mode and provider poll
cadence remain owned by the reader. Events use the selected room
identity even when a handle resolves to another video; SDK raw
metadata is stripped. The same bounded private stdio protocol and
EOF shutdown rules apply. No listening port or credentials required.

Tests: 415 passed, typecheck and companion build. An actual public
@lofigirl connection from the built private pipe delivered a live
message and exited cleanly. The native Chatterino12 linked dock
also received a real public chat row. The public reader is unofficial;
sending, account management and full moderation parity are not
provided. No new official API path or provider dependency.
