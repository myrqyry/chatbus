# Optional Streamer.bot feed

Chatbus exposes a read-only Twitch adapter using the official MIT-licensed
`@streamerbot/client` 2.0.2. It is not enabled by default, does not replace
native providers, and does not execute actions or send chat messages.

```ts
import { connectStreamerbot } from '@myrqyry/chatbus/streamerbot';

const feed = connectStreamerbot({
  channelName: 'your_twitch_login',
  url: 'ws://127.0.0.1:8080/',
  password: streamerbotPassword, // optional; obtain from trusted host settings
  onEvent: event => consumeChatEvent(event),
  onStateChange: state => console.log(state),
  onError: error => console.warn(error.message),
});
// On owner teardown:
feed.close();
```

The server must have a connected Twitch broadcaster matching the configured
login (and optional channelId). The adapter admits events only after its
explicit subscription is acknowledged. It uses the SDK for transport and
authentication and requests a documented Subscribe envelope directly because
the SDK's subscription helper compares case-sensitive event categories against
GetEvents, whose documented example uses lower-case categories.
Use WSS for non-loopback connections and keep passwords in trusted host code;
never embed them in a public overlay URL. Logging inside the SDK is disabled.

Supported event families: chat, deletion, modern room clear, bans, timeouts,
follows, raids, redemptions, subs/resubs, individual gift subs and cheers.
The parser accepts the legacy SDK type shapes and the documented flattened
v1.0.7+ schemas; modern room-scoped events require matching broadcaster IDs.
Shared-chat guest events, anonymous actors, community gift batches and
ambiguous legacy chat clears are intentionally not normalized yet.
Native Twitch emotes use exact text offsets and verified official CDN IDs;
ambiguous or unrecognized artwork falls back to the normal text/registry parser.
Unrecognized events are ignored. Explicit test events are dropped by the
transport; only authenticated feeds with explicit non-test evidence receive
live provenance. IDs are deduplicated per event kind and room with a bounded
cache retained across reconnects. Events without reliable IDs are not guessed.
Do not run this feed and a native feed for the same room without consumer-level
deduplication. Connection is opt-in at the library entrypoint. The managed native companion
also accepts one explicitly configured authenticated room and forwards only
explicit live events; see [managed companion](managed-companion.md).
Application settings are not wired yet.

References:
- https://github.com/streamerbot/client/tree/962af05196c5fa4efa63cb634faa21b5e242d2c9
- https://docs.streamer.bot/api/websocket/requests
- https://docs.streamer.bot/api/websocket/events/twitch/chat-message
- https://docs.streamer.bot/changelogs/v1.0.7

Verification: focused normalization and real local WebSocket server fixtures
exercise the installed SDK, including authentication, modern payloads, lower-case
discovery, numeric broadcaster IDs, refusal, reconnection and teardown. This
is not verification against a running Streamer.bot instance or a Twitch account.
