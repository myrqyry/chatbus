# Chatbus CLI (0.1.0)

The optional Node 24 executable wraps Chatbus's existing headless parsers,
timeline, social evidence projection, read-only transports and Kick
subscription ownership logic. It is not a separate chat engine or relay.
No CLI dependency is imported by the library/browser entrypoints.

## Build and invocation

From a source checkout with the existing locked dependencies installed:

    pnpm build:cli
    node dist/cli.mjs --help
    ./dist/cli.mjs schema
    ./dist/cli.mjs schema kick webhooks reconcile

The private package declares the chatbus bin pointing at dist/cli.mjs.
Build before invoking the bin; source-only consumers do not receive a
prebuilt executable from Git. No new dependencies, global installs or
published package are required. Node 24 and installed runtime dependencies
remain necessary; TikTok needs the optional pinned host driver.

## Commands

| Command | Purpose |
| --- | --- |
| emotes CHANNEL | Twitch 7TV/BTTV/FFZ catalog; Kick global/channel 7TV |
| parse TEXT | Text/native/third-party emote fragments |
| normalize PLATFORM | Offline raw frames to ChatEvent |
| timeline | Reduce validated events using ChatTimeline |
| signal | Project existing events to SocialSignalV1 |
| twitch plan | Plan capability subscriptions/scopes, no grants |
| kick resolve CHANNEL | Public channel metadata, without raw account payload |
| kick history CHANNEL | Recent messages from existing web-client endpoint |
| kick webhooks reconcile | Preview or reconcile explicit events |
| kick webhooks remove | Preview or delete explicit subscription IDs |
| listen PLATFORM TARGET | Bounded read-only event stream |
| doctor | Node dependency presence and loopback relay protocol status |
| schema [COMMAND] | Machine-readable flags, argument names, constraints |

Examples:

    ./dist/cli.mjs emotes mychannel --platform twitch --limit 20 --fields code,provider,url
    ./dist/cli.mjs parse "hello world" --json
    ./dist/cli.mjs twitch plan --broadcaster 10 --user 20 --capabilities chat --scopes user:read:chat
    ./dist/cli.mjs normalize twitch-irc --channel garden --input capture.irc
    ./dist/cli.mjs timeline --input events.json --include-deleted --limit 20
    ./dist/cli.mjs signal --input events.ndjson --format ndjson
    ./dist/cli.mjs doctor --relay-url http://127.0.0.1:3000

Normalize supports Twitch IRC/EventSub, Kick Pusher, YouTube official
message resources, Streamlabs envelopes, Streamer.bot and TikTok decoded
events. IRC is newline-framed; other platforms accept JSON objects,
arrays or NDJSON. Streamlabs uses its existing batch normalizer and emits
its ChatEvents, not the auxiliary or unknown payloads. Valid frames with
no supported normalized event may be skipped in a batch. An entirely
unrecognized non-Streamlabs input is rejected. TikTok requires --channel
and --kind (chat/gift/follow/streamEnd/like/share/member); Streamer.bot
requires --channel, --channel-id and optionally --platform / --video-id.
A missing provider timestamp uses the explicit --received-at value,
default 0, to keep offline normalization deterministic.

Offline normalization explicitly marks output replay, including when an
underlying normalizer supplies live. Existing serialized events retain
explicit provenance; otherwise timeline/signal treat them as replay.
The CLI never upgrades a replay to live. The underlying live transports
remain the only source of transport-origin live classifications.

Inputs are explicit --input FILE or --input -; the CLI never waits on
implicit stdin. Parse optionally accepts --emotes-file and --native-spans.
Files/stdin are bounded to 10 MiB and event/frame batches to 10,000.
The input file must be regular. The explicit stdin stream must reach EOF.
Normalizers reuse the existing domain contracts rather than validating
every possible provider payload independently.

## Robot mode

Flags may precede or follow a command. --json or --format json selects a
compact single JSON envelope. --pretty uses two-space indentation;
--format human selects readable text. Conflicting explicit modes and
pretty non-JSON are rejected. CHATBUS_ROBOT=1, CI=1/true or redirected stdout
default to JSON. Human mode uses no ANSI styling. --verbose prints the
command name to stderr only. No-args returns quick start / command
summaries with exit 0. --help and schema give details.

    {"ok":true,"data":[{"type":"text","text":"hello"}]}
    {"ok":false,"error":{"code":"INVALID_ARGUMENT","message":"Invalid command flags.","retryable":false}}

Lists default to 50 items, with --limit and --offset where applicable.
Kick history defaults to 20, maximum 50, and offset counts back from the
newest available messages; each returned page stays chronological.
Pagination metadata includes total, returned, offset and truncated for
JSON list output. --fields supports nested own-property dot paths,
rejects prototype keys/overlapping paths, and errors for missing fields
in returned records. Named credential keys are omitted from CLI output,
including nested raw records. Do not pass secrets as positional text
or arbitrary input payload content; this is not a general secret scanner.
Upstream error bodies and provider diagnostics are not echoed.

Exit codes: 0 success, 1 runtime/I/O, 2 argument/input, 3 authorization,
4 missing resource, 5 upstream/network, 6 confirmation, 130 interrupted
listener. NDJSON normalize/signal emits one success envelope per result;
listen always emits state/event (or signal)/error/done packets, regardless
of ordinary display preference. Projection applies to event/signal
payloads, preserving control packet types.

## Bounded live listening

    ./dist/cli.mjs listen twitch-irc mychannel --limit 20 --duration 30000
    ./dist/cli.mjs listen kick mychannel --signal --duration 15000
    ./dist/cli.mjs listen youtube-innertube VIDEO_ID --limit 10
    ./dist/cli.mjs listen tiktok @username --duration 10000

Duration defaults to 30 seconds even with a limit, including human mode.
Bounds: 100–3600000 ms and at most 100000 events. No sending or history
injection. YouTube InnerTube and TikTok are optional unofficial readers;
provider availability, signing quota and connection behavior vary.
The listener aborts pending connection setup and closes owned handles
on deadline, limit, terminal state or SIGINT/SIGTERM. Late startup
handles are also closed. A bounded cleanup window and process-level
output flush/exit prevent an uncooperative dependency from keeping the
CLI running indefinitely. A slow output consumer can terminate the
stream with OUTPUT_BACKPRESSURE or a failed flush. A duration completion
with zero events does not prove an upstream provider was healthy.

## Explicit webhook ownership

Set KICK_APP_ACCESS_TOKEN in the environment from a host-owned application
with a configured webhook. Never pass credentials in flags. Both mutation
commands require --yes (or --force) in **all modes** unless --dry-run is
supplied. Dry runs read the real broadcaster-scoped inventory using the
same validation and filtering as the actual operation; no POST/DELETE.

    ./dist/cli.mjs kick webhooks reconcile --broadcaster 123 --events channel.followed --dry-run
    ./dist/cli.mjs kick webhooks remove --broadcaster 123 --ids SUB_ID --dry-run

Preview reports plannedCreate/alreadyActive or plannedRemove/notOwned.
It is not a reservation. Confirmed requests still use the existing
idempotent reconciliation and explicit ownership/readback logic.
A missing/remaining receipt must not be interpreted as complete
provisioning. No credential acquisition, token refresh, public webhook
hosting, or autonomous provisioning is performed by the CLI.

## Verification

    pnpm typecheck
    pnpm test
    pnpm build:cli
    node scripts/verify-cli.mjs
    pnpm build:browser
    pnpm build:companion

Local Node 24.20.0 / pnpm 11.17.0: 525 tests in 86 files passed, including
eight CLI tests. Executable smoke exercises process arguments, pipe data,
structured errors, real loopback HTTP doctor, and controlled Twitch IRC
frames through the existing transport. Webhook preview tests use controlled
inventory and prove GET-only requests. No production webhook mutation,
real live channel connection, account authorization, hosted CI or
cross-platform executable qualification is claimed.

A subsequent local public-transport smoke connected to Twitch IRC and
received live room state, and connected to Kick and received live chat
signals. Both stopped at their requested bounds. The executable
contract also checks SIGTERM while connected on non-Windows hosts.
These observations do not qualify every channel or the optional
YouTube/TikTok transports.

For a user-local install on POSIX, after building, link the executable
from the checkout to an unused directory on PATH (for example
~/.local/bin/chatbus). Keep the checkout and its installed dependencies;
rebuild the bundle after updates. Do not overwrite an existing command.

## Independent npm distribution (prepared, not published)

The development/library package @myrqyry/chatbus remains private in npm
and retains its source exports for existing Git consumers. The separate
CLI-only registry identity is @myrqyry/chatbus-cli. It has its own
manifest and version in packaging/cli/package.json. It does not include
Soma, OBS, the browser runtime, companion processes, development files,
source maps or project-local instructions.

Build and inspect the exact archive:

    node scripts/pack-cli.mjs /absolute/output/directory
    node scripts/verify-cli-package.mjs /absolute/output/directory/myrqyry-chatbus-cli-0.1.0.tgz

The pack script builds the CLI, stages only five allowed files, verifies
its embedded version and checks npm's dry-run and actual archive lists.
The verifier checks the actual tarball and installs it with scripts
disabled into a temporary POSIX npm prefix, exercises the installed
command and the executable contract, then removes that prefix. It
requires npm registry access for dependency resolution or a populated
cache; no publishing credentials are needed. The test uses a POSIX
host and does not establish Windows/macOS qualification.

Install the reviewed tarball locally with:

    npm install -g ./myrqyry-chatbus-cli-0.1.0.tgz

After an intentional public publication, the registry command will be:

    npm install -g @myrqyry/chatbus-cli

Node 24+ remains required. The package includes only the first-party
bundle; youtube-chat-next 3.1.0 is an external exact direct dependency.
TikTok's pinned 2.4.0 driver is an optional peer, not installed by
default. To opt in, install it into the same npm prefix. Transitive
dependencies follow their own npm manifests; this is not a fully
reproducible dependency lock for consumers. No install lifecycle scripts.
No credentials or provider signing calls are required for install.

Publication is a separate, explicitly approved action: review the
archive, dependency/license/security reports and ownership of the npm
scope, then configure trusted publishing or use an appropriately
authorized account. Do not publish from the repository root, turn off
its private flag or automatically publish on push. No registry account,
trusted publisher, public version or release has been created by this
local preparation.
