# Optional Streamer.bot feed

Chatbus exposes a read-only Twitch, Kick and YouTube adapter using the official MIT-licensed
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

Supported Twitch event families: chat, deletion, modern room clear, bans, timeouts,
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

## Optional Kick and YouTube library transports — 2026-12-11

The same direct library entrypoint now accepts an explicit platform (default
Twitch). Kick uses the configured broadcaster login and optionally a pinned
numeric broadcaster ID. YouTube requires both the exact broadcaster channel ID
and the exact case-sensitive video ID; channelName is a display label.

```ts
connectStreamerbot({
  platform: 'kick',
  channelName: 'your_kick_login',
  password: streamerbotPassword,
  onEvent,
});
connectStreamerbot({
  platform: 'youtube',
  channelName: 'Your channel',
  channelId: 'UC1234567890123456789012',
  videoId: 'AbCdEfGhI12',
  password: streamerbotPassword,
  onEvent,
});
```

Kick supports chat/replies, follow, subscription, resubscription, individual
gift subscription. YouTube supports chat, Super Chat (exact integer micros),
membership, ban and timeout. YouTube requires both broadcast and broadcaster
IDs in each payload; data retains the video ID separately from channel ID.
Kick's documented events lack room IDs: verify the broadcaster at handshake,
pin its identity across reconnects, and retire the connection on broadcaster
authentication or chat disconnect events. This is not a substitute for a
per-event room identity. No undocumented numeric role mappings or guessed
moderation payloads. Kick follows lack an explicit test flag, so remain
unlabelled observations, not authenticated live evidence. New platform native
artwork, message deletions, additional events and application settings
remain unimplemented. Do not replace the
native moderation-capable transports with these partial feeds.

Source contracts: Streamer.bot's documented [requests](https://docs.streamer.bot/api/websocket/requests),
[Kick events](https://docs.streamer.bot/api/websocket/events/kick) and
[YouTube events](https://docs.streamer.bot/api/websocket/events/youtube).
Tested with the official SDK against a controlled local WebSocket server,
not a live Streamer.bot instance. The managed companion now accepts an
explicitly configured room on any of these three platforms; see
[managed companion](managed-companion.md) for routing and restrictions.

## Local browser hosts

The existing local Kick relay can accept optional trusted host
`streamerbot` configuration in the same shape as the managed companion.
It advertises the exact selected room as `streamerbotRoom` in the existing
same-origin status endpoint (no endpoint or password is returned).
Clients send the unchanged relay v1 platform/target command. Only that
room uses Streamer.bot; unrelated Kick rooms keep the native relay and
other platforms are not enabled by this local host. The host shares the
selected upstream connection and forwards explicitly live events only.
Existing loopback peer, Host and same-origin upgrade requirements apply.
Do not forward these routes through a public reverse proxy. No separate
service or browser-side SDK configuration is necessary.

## Trusted native automation pipe

`pnpm build:companion` also produces `dist/streamerbot-pipe.mjs`.
A trusted local owner can launch this with Node 24 and the existing runtime
dependencies. Supply one explicit Twitch or Kick room through
`CHATBUS_COMPANION_STREAMERBOT`; the child consumes that configuration and
removes it from its environment. Keep the configuration and password off
the command line and out of logs. The pipe emits bounded newline-delimited
JSON state, error and event packets on stdout. Stdin carries no commands;
closing stdin retires the child. There is no listening socket.

This projection intentionally forwards only explicitly live exact chat
commands and Twitch custom reward redemption identities, never ordinary
chat text, raw provider frames or reward input text. The native consumer
must still authorize the configured rule, room, actor and event identity,
enforce freshness, and preflight its own actions. YouTube and Kick reward
automation are not supported by this pipe. Timeline's isolated OBS32
probe exercises the actual bundled child and official SDK against a
controlled authenticated WebSocket fixture; no production account is
involved.

## Read-only compatibility server (native producers to existing widgets)

The Node-only `@myrqyry/chatbus/streamerbot-server` entry exposes
`createStreamerbotCompatibilityServer({room,password,port,origins})`.
It listens only on IPv4 loopback and requires authentication for all
requests. The trusted owner calls `publish(event)` with normalized
Chatbus events from its existing source; subscribing clients cannot
select rooms, submit events, send chat, invoke OBS actions or modify state.

One explicit Twitch (default), Kick or YouTube room per listener. Supported
modern events: Twitch.ChatMessage, ChatMessageDeleted, UserBanned,
UserTimedOut, Follow, Sub, ReSub, GiftSub, Cheer, Raid and RewardRedemption; Kick.ChatMessage, Follow, Subscription, Resubscription, GiftSubscription and MassGiftSubscription. Chat messages require an
explicit live origin, exact configured native channel login/ID and
consistent message identity. Moderation and follows also require live
provenance and exact room identity; missing required evidence is refused.
Deletion deduplicates by deleted message ID in its own event namespace.
Bans/follows/timeouts require a stable upstream event ID, and timeouts
require a positive known duration. Kick channelId is the native Chatbus
channel identity (not an assumed Streamer.bot account ID). Shared-chat source metadata, test/replay/unknown
origin, missing identities, and duplicate message IDs are refused.
Raw provider data is never forwarded. Unknown optional traits and roles
are omitted; legacy payload and remaining event parity are not yet implemented.
YouTube.Message, SuperChat, SuperSticker, NewSponsor, MemberMileStone, UserBanned, UserTimedout, MembershipGift and GiftMembershipReceived are supported only from the official Data API connector
when the video lookup returns an exact video ID, valid channel ID and
active live chat ID and the message resource independently matches that
chat. Configure platform youtube, the exact channelId and videoId, and a
display channelName. Initial history is replay, not live output. Direct
caller-supplied liveChatId and the unofficial InnerTube reader do not
certify this binding. Other YouTube event types remain unsupported. Paid events require exact safe-integer micros, a currency code and a tier; no sticker image URL is invented. New memberships retain the upgrade flag, milestones require known tenure, and moderation preserves the target and known moderator separately. Unknown ban types and invalid durations are refused. The pinned SDK does not type UserTimedout, so the integration test uses its generic Subscribe request.
No extra provider connection is opened for compatibility output.

Discovery advertises the implemented events only. Hello, Authenticate,
GetInfo, GetEvents, Subscribe and UnSubscribe implement a small documented
protocol subset. GetEvents uses Pascal-case categories for compatibility
with the official SDK's case-sensitive discovery. The advertised
1.0.7 version denotes the target wire schema, not a Streamer.bot release;
the instance identifies itself as Chatbus Compatibility. All other
requests receive an error. Browser origins must be explicitly allowed;
native clients still need the password. No public listener or HTTP API.

The official SDK is used as a real WebSocket client in regression tests.
See the upstream [request reference](https://docs.streamer.bot/api/websocket/requests)
and [modern chat schema](https://docs.streamer.bot/api/websocket/events/twitch/chat-message).


Twitch alert output is a documented-field subset, not complete payload parity.
New subscriptions and resubscriptions preserve known tiers and tenure;
individual gifts require an actual recipient, cheers a positive bits count,
raids a known viewer count, and custom rewards a stable redemption ID,
known redemption time and fulfilled/unfulfilled status. Anonymous actors,
aggregate gifts, shared-chat notices and ambiguous reward types are excluded.
Unknown counters, roles, duration and other unavailable required-by-upstream
fields are omitted rather than fabricated; widgets depending on those fields
may not work yet. Reward input is intentionally not exported. EventSub delivery
IDs are not presented as chat message IDs. Reward redemptions deduplicate
on their redemption ID. Tests use the existing native EventSub parser and
the official WebSocket SDK with controlled event fixtures.

Schema references: [Sub](https://docs.streamer.bot/api/websocket/events/twitch/sub),
[ReSub](https://docs.streamer.bot/api/websocket/events/twitch/re-sub),
[GiftSub](https://docs.streamer.bot/api/websocket/events/twitch/gift-sub),
[Cheer](https://docs.streamer.bot/api/websocket/events/twitch/cheer),
[Raid](https://docs.streamer.bot/api/websocket/events/twitch/raid),
[RewardRedemption](https://docs.streamer.bot/api/websocket/events/twitch/reward-redemption).

Kick alert compatibility uses authenticated official webhook events and
the host's existing verified broadcaster-to-native-channel binding.
Public chat subscription notices lack stable actor/delivery identities
and are not exported as alerts. Follow uses the provider event timestamp
(or signed delivery timestamp when no creation timestamp is supplied).
New/renewed subscriptions require actual duration and creation/expiration
dates; gift output requires a complete unique recipient list of at most
256 entries. A single recipient uses GiftSubscription; multiple use
MassGiftSubscription, never both for the same delivery. Anonymous gifts
retain a null gifter. Unknown numeric role values are omitted.
See [Kick webhook payloads](https://github.com/KickEngineering/KickDevDocs/blob/main/events/event-types.md)
and the Streamer.bot [subscription](https://docs.streamer.bot/api/websocket/events/kick/subscription)
and [mass gift](https://docs.streamer.bot/api/websocket/events/kick/mass-gift-subscription)
schemas. The test uses signed local fixtures, the actual receiver,
transport arbiter and SDK; production webhook delivery is not verified.

YouTube membership purchase and receipt notifications are distinct
events. Purchase count must be a positive safe integer; receipt retains
the giver's verified-format channel ID without inventing a name, roles
or avatar. Both are scoped to the verified broadcast and deduplicated
by event identity. Receipt notifications do not imply additional purchases.
YouTube MessageDeleted is not advertised yet: the upstream event reference
has no payload schema, and the pinned SDK does not supply one. Native
YouTube tombstones now survive same-ID message deduplication and suppress
later copies of the removed message within the bounded deduplication window.

References: [MembershipGift](https://docs.streamer.bot/api/websocket/events/youtube/membership-gift),
[GiftMembershipReceived](https://docs.streamer.bot/api/websocket/events/youtube/gift-membership-received),
[MessageDeleted](https://docs.streamer.bot/api/websocket/events/youtube/message-deleted).

### Chat emote output

Twitch and YouTube chat output includes their documented positional emote
arrays (Pascal-case and camel-case respectively), using inclusive UTF-16
offsets. Twitch, Kick and YouTube also include ordered text/emote parts.
The projector uses normalized fragments and recovers whitespace between
layered emotes from the original text. It does not re-identify emotes by
globally searching their names. Native Twitch/Kick/YouTube CDN assets and
7TV, BTTV and FFZ assets are supported where already present in the
normalized feed. Provider names are carried in the schema's string
source/type fields; exact vendor-specific labels and widget interpretation
have not been verified against a production Streamer.bot instance.
Zero-width layers are represented in parts; hidden modifiers, unsupported
assets and media remain literal text. Ambiguous fragment alignment or
oversized projections fall back to text rather than corrupting positions.
No new provider fetch, catalog request or image proxy is introduced.
See [Twitch](https://docs.streamer.bot/api/websocket/events/twitch/chat-message),
[Kick](https://docs.streamer.bot/api/websocket/events/kick/chat-message)
and [YouTube](https://docs.streamer.bot/api/websocket/events/youtube/message)
chat schemas.

### Legacy Twitch widget mode

Set the host-owned server option `payloadSchema: 'legacy-twitch'` to
target the pre-1.0.7 nested Twitch chat shape. The default is `modern`.
Legacy mode is Twitch-only and advertises only ChatMessage,
ChatMessageDeleted and Follow, with the nested message, camel-case
emote array and legacy deletion/follow field names documented by the
pinned SDK. Unknown role numbers, subscription tenure and deleted message
text are omitted. The advertised version 1.0.6 describes the target wire
schema, not a Streamer.bot installation. No automatic per-client schema
negotiation or mixed schema payloads. Authentication, exact room,
live provenance and deduplication checks remain unchanged. Tests use
the official SDK and round-trip the nested chat through the native adapter;
an independent older widget has not yet been qualified.

Modern Twitch emote spans expose both Pascal-case and identical camel-case
fields. The latter are consumed by existing widgets such as Remote
Streamerbot Chat and match the pinned SDK type. Both spellings refer to
the same validated offsets and CDN URL; the frame-size fallback includes
the extra aliases.

Independent Remote Streamerbot Chat alert rendering uses both subscription
tier spellings and expects the raid actor under user. Modern output keeps
the original subTier/isPrime and raider fields, plus identical sub_tier/
is_prime and user aliases. Gift recipient name falls back to the known
login, not an invented display name. Unknown tenure and other metadata
remain omitted.

Independent widget compatibility: YouTube chat carries messageId alongside
eventId, using the same verified message identity. Kick subscription
duration has an identical months alias; giftCount is the length of the
validated recipient list, not an estimated count. Existing fields and
room, origin, identity and anonymity checks remain unchanged.
