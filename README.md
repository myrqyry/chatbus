# Chatbus

![Chatbus — a chat bus with cat-ear accents and message windows](assets/chatbus.png)

`@myrqyry/chatbus` is a framework-neutral livestream social substrate shared by
stream overlays and suitable for desktop/agent consumers. It owns
Twitch, Kick, YouTube Live, and opt-in Node-hosted TikTok LIVE transports; native and third-party emote discovery;
message fragments; identity metadata; normalized social events; platform
connection lifecycle; live provider and entitlement state; capability planning;
deterministic test/replay utilities; and bounded chat timeline state while
applications keep their own rendering and social-cognition models.

## Browser-first public chat

The `@myrqyry/chatbus/browser` entrypoint contains credential-free,
read-only browser transports: Twitch IRC and Kick Pusher, both verified
from the GitHub Pages origin in Chromium with real incoming messages.
Kick's current anonymous realtime negotiation endpoint is CORS-blocked.
The Pages publisher requests its alternative public Pusher provider and
publishes only the app identifier, cluster and observation time. The browser
reads that tiny static descriptor at every connection/reconnect, rejects
stale or invalid metadata, and subscribes directly to public chat rooms.
No token, user credential, chat event or relay is hosted by GitHub.
The scheduled workflow refreshes the descriptor twice daily; failures retain
the last deployed site, with a 48-hour freshness limit for Kick metadata.
Other origins must be allowed to fetch the descriptor or supply a trusted
descriptor loader via `createBrowserChatSource({loadKickPublicTransport})`.
Optional official YouTube chat can run in a browser with a caller-owned Data API v3 key: `createBrowserChatSource({youtubeApiKey})`. It sends the key only to Google in an API header, skips initial history, honors YouTube polling cadence with a 10-second minimum, and stops on quota/authentication errors. Use a dedicated website- and API-restricted key, never an unrestricted or shared project key. Quota is per user project. Live credentialed browser delivery is not yet verified against a real key. Public YouTube InnerTube and TikTok still require a Node host. Authenticated connectors remain available from their existing entrypoints.
An explicit caller-owned broadcaster token can now use the browser-native
EventSub adapter; see [browser Twitch authorization](docs/browser-twitch-auth.md).
This is a library development checkpoint, not a deployed sign-in flow.

```ts
import { createBrowserChatSource } from '@myrqyry/chatbus/browser';
const source = createBrowserChatSource();
let emotes = {};
const connection = source.connect({
  platform: 'twitch', channel: 'example', getEmotes: () => emotes,
  onEvent: console.log, onStateChange: console.log, onError: console.error,
});
emotes = (await source.emotes('example')).emotes;
// When the consumer is finished: connection.close();
```

Run `pnpm build:browser` for a self-contained ESM file
`dist-browser/chatbus.mjs` and its LICENSE/NOTICE. No Node runtime or
third-party package implementation is included in this browser artifact.
The GitHub Pages site serves the rolling browser module; use the
commit-specific CI artifact or pin a source commit for reproducible apps.
The static library is not a hosted chat relay.

## Optional managed local companion

For native hosts that need Node-only public chat, the development companion
starts on demand, shares provider connections and stops with its owner.
It is a local authenticated relay, not a hosted service. The native OBS
integration and bundled runtime installer are not yet implemented.
See [managed companion lifecycle and host protocol](docs/managed-companion.md).

## Multi-platform connection manager

Individual connectors remain usable directly, but `createChatBus()` provides a
thin lifecycle layer for applications that need multiple simultaneous platforms.
It owns connection identity and aggregate state without hiding platform-specific
configuration or broadening permissions.

```ts
import { createChatBus } from '@myrqyry/chatbus';

const bus = createChatBus({
  onEvent: handleSocialEvent,
  onConnectionStateChange: (connection) => {
    console.log(connection.id, connection.state);
  },
});

await bus.connect({
  id: 'twitch-main',
  platform: 'twitch',
  options: { channel: 'ExampleChannel', accessToken: twitchToken },
});

await bus.connect({
  id: 'youtube-main',
  platform: 'youtube',
  options: { videoId: youtubeVideoId, apiKey: youtubeApiKey },
});

// Later: closes active connections and cancels pending connection setup.
bus.close();
```

Duplicate IDs are rejected rather than silently replacing a live or pending connection.
The bus remains reusable after `close()`. Transport-specific connectors still own
their own reconnect behavior.

### Public YouTube chat without credentials (Node only)

For public streams, Chatbus also offers an **optional unofficial** read-only
InnerTube adapter, isolated from the official API and the browser-safe entry:

```ts
import { connectYouTubeInnertubeChat } from '@myrqyry/chatbus/youtube-innertube';

const youtube = await connectYouTubeInnertubeChat({
  handle: '@ExampleChannel', // alternatively channelId or liveId
  onEvent: handleSocialEvent, // standard ChatEvent, with native YouTube emoji fragments
  onError: console.error,
});

// When the overlay session ends:
youtube.close();
```

It selects unfiltered Live chat, honors the server's polling cadence, and
preserves custom emoji images and paid chat events. The reader is not a
replacement for the official connector: it uses unsupported YouTube web
endpoints and may break or be rate-limited. For managed Node connections, `createNodeChatBus()` from the same subpath accepts
`{platform:'youtube', transport:'innertube', options:{liveId:'...'}}`, retaining
connection states and event routing. The browser-safe `createChatBus()` stays
unchanged unless an explicit Node connector is supplied. Details: [YouTube Live chat](docs/youtube-live-chat.md).

## Emote loader

Use the convenience API when the application only needs the merged emote set:

```ts
import { fetchChannelEmotes } from '@myrqyry/chatbus';

const emotes = await fetchChannelEmotes('ExampleChannel');
```

Use the detailed API when the application needs provider health, cache state, or
the provider candidates needed to recompute precedence after a live update:

```ts
import { fetchChannelEmotesDetailed } from '@myrqyry/chatbus';

const result = await fetchChannelEmotesDetailed('ExampleChannel', {
  signal: connectionAbortController.signal,
});

if (!result.complete) {
  // Keep the application's last-known-good set during refresh.
}
```

Channel names are normalized with `trim().toLowerCase()` for cache and
in-flight request identity. A consumer abort only rejects that consumer's
promise; it does not cancel a request shared with other consumers.

A missing optional provider account is treated as an empty successful channel
result. Actual provider/network failures set `complete: false`. Degraded
results are returned to the current caller but are not cached, so a later
refresh can retry the failed provider instead of replaying the degraded result
for the full cache lifetime.

## Emote asset selection and fallbacks

`Emote.images` and `altUrls` retain provider variants instead of forcing every
consumer onto one hard-coded URL. `resolveEmoteAsset()` chooses one asset for a
renderer, while `emoteAssetCandidates()` returns the same deterministic order
plus safe fallbacks for retry-on-error behavior.

```ts
import { emoteAssetCandidates, resolveEmoteAsset } from '@myrqyry/chatbus';

const primary = resolveEmoteAsset(emote, {
  animated: true,
  theme: 'dark',
  preferredFormats: ['avif', 'webp'],
  targetWidth: 64,
  targetHeight: 64,
});

const fallbacks = emoteAssetCandidates(emote, { scale: 2 });
```

Without preferences, the provider's declared `emote.url` remains first. With
preferences, animation/theme/format are matched first, then scale and intrinsic
dimensions; stable source order breaks exact ties. Duplicate and unsafe URLs are
removed. Applications still own image loading/retry timing and presentation.

Twitch catalog/EventSub assets keep Twitch's known animation, theme, and scale
metadata. Tag-derived native Twitch emotes use `/default/{theme}/{scale}` because
IRC-style position tags do not disclose whether an emote is animated; their
animation state intentionally remains unknown rather than being forced static.
Cheermotes retain both light/dark and animated/static variants.

See [Emote precedence and asset resolution](docs/emote-precedence-and-assets.md)
for the full collision and asset-ranking contracts.

## Live 7TV updates

`connectSevenTvLive` keeps a channel's 7TV state current without polling. It
uses the 7TV V3 EventAPI heartbeat/session protocol, reconnects with backoff,
re-subscribes deterministically after each fresh HELLO, and applies
`emote_set.update` add/rename/remove changes incrementally.

```ts
import {
  connectSevenTvLive,
  fetchChannelEmotesDetailed,
  mergeCandidates,
  replaceSevenTvChannelCandidates,
} from '@myrqyry/chatbus';

const initial = await fetchChannelEmotesDetailed('ExampleChannel');
let candidates = initial.candidates ?? [];
let emotes = initial.emotes;

const live7tv = await connectSevenTvLive({
  platform: 'twitch',
  platformUserId: twitchUserId,
  cacheChannelName: 'ExampleChannel',
  onEmoteSetChange: (_sevenTvEmotes, info) => {
    candidates = replaceSevenTvChannelCandidates(candidates, info.candidates);
    emotes = mergeCandidates(candidates);
  },
});

// Later:
live7tv.close();
```

The live connection accepts Twitch or Kick platform user IDs, tracks active
emote-set reassignment through `user.update`, invalidates cached 7TV cosmetics
when relevant events arrive, and replays desired subscriptions after each fresh
HELLO rather than pretending EventAPI session resume is supported. Closing the
connection cancels pending channel refreshes and personal-emote fetches.

7TV has two different zero-width signals. Only the active-emote flag in the
current emote set means that the emote is actually configured as zero-width.
The base emote metadata's zero-width flag is only a recommendation and is not
used to force overlay behavior. Provider content metadata also preserves 7TV's
sexual, epilepsy, edgy, Twitch-disallowed, and listed flags without conflating
those flags with rendering behavior.

### Personal 7TV emotes and entitlements

Personal 7TV emotes are sender-specific entitlements, not channel-wide emotes.
`connectSevenTvLive()` tracks `entitlement.create`, `entitlement.delete`, and
`entitlement.reset` dispatches and keeps personal `EMOTE_SET` grants keyed by
platform user identity.

Wire the per-user map into Twitch normalization with `getUserEmotes`:

```ts
const sevenTv = await connectSevenTvLive({
  platform: 'twitch',
  platformUserId: broadcasterId,
});

const twitch = await connectTwitchChat({
  channel: 'ExampleChannel',
  accessToken: twitchUserAccessToken,
  getEmotes: () => channelEmotes,
  getUserEmotes: (userId) => sevenTv.personalEmotes(userId),
  onEvent: renderChatEvent,
});
```

Sender-local emotes win over shared third-party channel/global text matches,
while Twitch fragments explicitly marked as native stay authoritative. The live
7TV connection exposes `entitlements(userId?)`, `personalCandidates(userId)`,
and `personalEmotes(userId)`; applications that already own EventAPI delivery
can use `SevenTvEntitlementStore` directly instead.

7TV active-emote provider override flags are preserved for Twitch global,
Twitch subscriber/channel, BetterTTV, and FrankerFaceZ collisions. Explicit
7TV override flags are applied before the normal scope-first/provider-within-scope
comparison, while the active zero-width flag remains independent from all
override metadata.

See [7TV personal entitlements](docs/seventv-personal-entitlements.md) for the
state model, reconciliation behavior, and flag mapping.

## Twitch EventSub chat

`connectTwitchChat()` uses Twitch's current EventSub WebSocket transport rather
than `tmi.js`. Supply a **user access token** with `user:read:chat` at runtime;
do not commit the token to an application bundle or repository.

```ts
import { connectTwitchChat } from '@myrqyry/chatbus';

const connection = await connectTwitchChat({
  channel: 'ExampleChannel',
  accessToken: twitchUserAccessToken,
  clientId: twitchClientId,
  userId: twitchUserId,
  onEvent: renderChatEvent,
  onStateChange: (state) => {
    console.log('twitch chat:', state);
  },
});

connection.close();
```

The default subscription set covers chat messages, message deletion, chat
notifications (subs/gifts/raids/etc.), chat settings, full chat clears, and
per-user message clears. EventSub duplicate deliveries are suppressed by
`message_id`. Server-directed reconnect URLs are handled as handoffs so the old
socket stays alive until Twitch welcomes the replacement connection.

### Rich Twitch message context

Normalized Twitch messages retain parent/thread reply context, Shared Chat
source provenance, badges, native emotes, mentions, Cheermotes, renderer-neutral
GIF/media fragments, and useful traits such as highlighted, first-message,
emote-only, and custom reward state.

Cheermotes can be enriched from Helix without a new OAuth scope or client
secret. `connectTwitchChat()` may load them in the background, or consumers can
inject their own `cheermotes` / `getCheermotes` cache. The connection also
retains the EventSub subscription records created for its current session:

```ts
console.log(connection.subscriptions());
console.log(connection.cheermotes());
```

Revocations remove the affected subscription from that state and can be
observed through `onSubscriptionStateChange`.

### Twitch profile pictures for multichat

The exported fetchTwitchUserAvatar(login) returns a public Twitch profile-image
URL (or null) without requiring a bot token. It uses the public IVR mirror's
logo field, not authenticated Helix Users. Only static-cdn.jtvnw.net profile
artwork is accepted. Results are cached for 30 minutes, failures for one
minute, and concurrent requests for the same login are coalesced.
The optional lookup never holds up chat. clearTwitchAvatarCache() clears the
cache. Consumers choose whether to use the image as a source badge or
viewer avatar. The mirror is an unofficial third-party service.

### Twitch native emote catalog and assets

The validated Twitch auth returned by `connectTwitchChat()` can also load
Twitch's global and broadcaster-created emote catalogs. These Helix endpoints do
not require an additional OAuth scope and do not require a client secret.

```ts
import {
  fetchTwitchEmoteCatalog,
  resolveTwitchEmoteAsset,
} from '@myrqyry/chatbus';

const catalog = await fetchTwitchEmoteCatalog(
  connection.auth,
  connection.channel.id,
);

const emote = catalog.emotes.Kappa;
const animatedDark2x = resolveTwitchEmoteAsset(
  catalog.entries.find((entry) => entry.name === emote.code)!,
  { animated: true, theme: 'dark', scale: 2 },
);
```

Catalog entries retain the formats, themes, and scales Twitch says are actually
available. `resolveTwitchEmoteAsset()` chooses a supported static/animated,
light/dark, and size variant with deterministic fallbacks. Normalized EventSub
native emotes use the same asset model and expose all known variants in
`Emote.images` instead of hard-coding presentation choices into the parser.

### Twitch capability planning

`planTwitchCapabilities()` is a pure permission/subscription planner. It records
EventSub type/version, condition shape, OAuth scope alternatives, and whether
`Chatbus` currently normalizes that subscription.

```ts
import { planTwitchCapabilities } from '@myrqyry/chatbus';

const plan = planTwitchCapabilities(
  ['chat', 'followers', 'moderation'],
  {
    broadcasterUserId: channelId,
    userId: connection.auth.userId,
    scopes: connection.auth.scopes,
  },
);

for (const capability of plan.capabilities) {
  console.log(capability.id, capability.ready, capability.partial);
}
console.log(plan.missingScopeRequirements);
console.log(plan.suggestedScopes);
```

In addition to normal chat and Hype Train events, Chatbus can now normalize
opt-in `channel.update`, `stream.online`, `stream.offline`, `channel.follow`,
custom Channel Points reward redemptions, and `channel.ban` events. The planner
keeps OAuth alternatives explicit; for example, reward redemptions accept either
`channel:read:redemptions` or `channel:manage:redemptions`. Detailed
`channel.moderate` planning remains descriptive until its wider action surface is
normalized. None of these optional capabilities is added to the default chat
subscription set.

### Opt-in Hype Train events

Hype Train begin/progress/end are supported through Twitch's official EventSub
v2 subscriptions. They are intentionally opt-in and require
`channel:read:hype_train`; default chat still only needs `user:read:chat`.

```ts
import {
  DEFAULT_TWITCH_CHAT_SUBSCRIPTIONS,
  connectTwitchChat,
} from '@myrqyry/chatbus';

const connection = await connectTwitchChat({
  channel: 'ExampleChannel',
  accessToken: tokenWithChatAndHypeTrainScopes,
  subscriptions: [
    ...DEFAULT_TWITCH_CHAT_SUBSCRIPTIONS,
    'channel.hype_train.begin',
    'channel.hype_train.progress',
    'channel.hype_train.end',
  ],
  onEvent: (event) => {
    if (event.type === 'hype-train') {
      console.log(event.data);
    }
  },
});
```

All three phases normalize to `type: 'hype-train'` with structured level,
progress, goal, contribution, timing, train type, and shared-train metadata when
Twitch supplies it. Each notification is independently meaningful; consumers
must not assume `begin` always arrives before `progress`.

## YouTube Live chat

`connectYouTubeChat()` provides a browser/Electron-friendly YouTube Live Chat
connector using the Data API's paginated live-chat feed. It accepts either a
YouTube API key or OAuth access token, honors the server-provided polling
interval, follows continuation tokens, reconnects with bounded backoff, and can
skip the initial history page for overlay-style consumers.

```ts
import { connectYouTubeChat } from '@myrqyry/chatbus';

const youtube = await connectYouTubeChat({
  videoId: 'VIDEO_ID',
  apiKey: youtubeApiKey,
  emitInitialHistory: false,
  onEvent: handleSocialEvent,
});

// A known liveChatId can be supplied directly instead of videoId.
youtube.close();
```

Normalized YouTube events include text messages, memberships and milestone
messages, gifted memberships, Super Chats, Super Stickers, Jewels gifts,
message deletions/tombstones, bans/timeouts, members-only room-state changes,
polls, and chat-end/offline state. Monetary events use the neutral `donation`
event type rather than being mislabeled as Twitch Bits. Mutable same-ID gift
combos and active poll updates include their changing state in deduplication so
updates are not discarded as duplicate deliveries.

See [YouTube Live chat](docs/youtube-live-chat.md) for transport and event
semantics.

## Test, record, and replay normalized events

The testing helpers make overlay bugs reproducible without imposing a storage
backend on consumers.

```ts
import {
  ChatEventRecorder,
  createTestMessageEvent,
  replayChatEvent,
  serializeChatEvents,
  deserializeChatEvents,
} from '@myrqyry/chatbus';

const recorder = new ChatEventRecorder({ limit: 200 });
recorder.record(realEvent);

const fixture = createTestMessageEvent({ text: 'hello overlay' });
const replayed = replayChatEvent(fixture, { timestamp: Date.now() });

const saved = serializeChatEvents(recorder.snapshot(), 2);
const restored = deserializeChatEvents(saved);
```

`origin` distinguishes `live`, `test`, and `replay` events. Deserialization
structurally validates the typed event/message/user/emote surface before
narrowing input to `ChatEvent`; provider-specific `data` and `raw` remain
intentionally application-defined.

## Deterministic chat timeline

`ChatTimeline` reduces normalized events into bounded visible-chat state. The
default limit is 100 entries, entries stay timestamp-sorted, and moderation
mutations mark existing message entries deleted without destroying the
historical record.

```ts
import { ChatTimeline } from '@myrqyry/chatbus';

const timeline = new ChatTimeline({ limit: 100 });

timeline.apply(event);
render(timeline.visibleEvents());

const bootstrap = timeline.snapshot({ includeDeleted: true });
// Later, after loading application-owned storage:
timeline.restore(bootstrap);
```

`message-delete`, timeout/ban events, full chat clears, and per-user clears are
scoped by platform/channel and applied to prior message entries. Pure
`reduceChatTimeline()` and `reduceChatEvents()` helpers are available for apps
that prefer reducer-style state ownership.

This composes directly with recorder/replay: captured events can be replayed
through the same reducer to reproduce the visible overlay state that existed
when a bug occurred.

## Kick profile pictures for multichat

`fetchKickUserAvatar(slug)` returns the channel owner's `user.profile_pic`
URL from Kick's public web-client channel endpoint, or `null` when missing.
Chatbus validates the owning user ID and an HTTPS image hosted under Kick's
`files.kick.com/images/user/<id>/profile_image/` path. It coalesces simultaneous
lookups, caches successful results for 30 minutes and failures for one minute,
and never blocks chat on an unavailable image. Use `clearKickAvatarCache()`
to clear the in-memory cache. This web-client endpoint is undocumented; no
image URLs are guessed from account names. Rendering remains the consumer's job.

## Kick chat

`connectKickChat()` provides a browser-native Kick transport without pulling
Node-oriented `ws` or Axios dependencies into the package. It normalizes Kick
messages, native emotes, replies, badges/roles, deletes, bans/timeouts,
subscriptions, and gifted subscriptions into the same normalized contracts
used by Twitch. Host/pin/poll/unban payloads remain structured `system` events
instead of being mislabeled.

Kick realtime is negotiated per connection through Kick's web realtime
descriptor instead of pinning a provider credential. The connector prefers the
Centrifugo endpoint Kick currently returns, mints an anonymous guest token,
asks the resolved channel for its chat endpoint, subscribes the current
channel/chatroom topics, answers server pings, refreshes expiring connection
tokens, and reports `connected` only after every subscription is acknowledged.
Centrifugo publications are unwrapped back into the same Kick event envelope
used by the normalizer. If Kick negotiates Pusher instead, Chatbus builds that
socket from the returned app key/cluster and preserves the existing
subscription and reconnect semantics; no retired Pusher key is required.

Hosts that already provide same-origin HTTP routes can set
`socket.realtimeBaseUrl` for global/channel negotiation and guest-token
refresh. This does not change the provider-selected WebSocket address,
grant access to a rejected WebSocket, or provision a relay. The default
remains Kick's web realtime API. See
[relay lifecycle and Kick integration evidence](docs/relay-lifecycle-2026-11-17.md).

For browser overlays running on their existing local HTTP server, the
shared `attachLocalKickRelay()` (Node-only server export) mounts the
anonymous Kick transport and serves a same-origin capability response via
`handleStatus(req, res)`. The browser-safe `getLocalChatbusRelayStatus()`
discovers it with bounded, abortable HTTP discovery. If available, use
`connectChatbusRelay()`; otherwise the application may retain its direct
browser connector. The status response is capability discovery, not a
provider connection receipt. Local host/peer and same-origin upgrade
checks are required; do not publicly proxy local control routes.
See [consumer unification](docs/local-kick-relay.md).

The Node relay bounds each client's outbound backlog (default 1 MiB,
configurable with `attachChatbusRelayServer({ ...options, maxBufferedBytes })`).
Before sending any packet, it checks the WebSocket's buffered byte count plus
the next serialized packet's UTF-8 byte length. Exceeding the budget terminates
only that socket, cancels pending provider setup and releases its provider
connection, including late-resolving handles. Ordered chat packets are never
selectively discarded or coalesced. Relay protocol version 1 is supported;
legacy connect commands without a version remain compatible. Explicitly
unsupported versions are rejected, and malformed server packets are reported
to the client error callback rather than delivered as chat events.
An overloaded consumer observes a disconnect; any replay or reconnect policy
remains the host application's responsibility. This is an outbound admission
budget, not a total process-memory or network-delivery guarantee.



## Precedence

Provider adapters return scoped candidates. Normal precedence is lexicographic:
scope is resolved first (`custom > native > user > channel > global > emoji`),
then provider priority breaks ties inside that scope. This prevents a global
emote from replacing a sender-local or channel emote merely because its provider
has a higher provider score. Within an equal scope, the default provider
priority is `custom > twitch-cheer > twitch/kick/youtube > 7tv > bttv > ffz > emoji`.

Two explicit exceptions are handled before the normal scope/provider comparison:

1. Sender-local personal emotes are resolved before shared third-party text
   matches, while platform-native message fragments remain authoritative.
2. A 7TV active emote carrying the relevant provider override flag may replace
   the matching Twitch global/subscriber, BTTV, or FFZ candidate.

The final `EmoteSet` contains no internal scope metadata. Applications should
retain a non-empty last-known-good set when a refresh reports `complete: false`.
For the complete precedence table, override exceptions, and renderer-facing asset
selection rules, see [Emote precedence and asset resolution](docs/emote-precedence-and-assets.md).

## Cross-runtime social evidence

Use `toSocialSignal(event)` for an optional versioned, JSON-only projection of
normalized chat events into social-sense consumers such as Veyax's Senax.
Chatbus never infers meaning or triggers application behavior. The original
`ChatEvent` API for Sketchy Chat and Noita Chat is unchanged.
See [Social signal contract](docs/social-signals.md). Authorized Twitch broadcasters can also obtain bounded cumulative Bits leaderboard snapshots; see [Twitch capabilities and replay](docs/twitch-capabilities-and-replay.md#authorized-bits-leaderboard-snapshots).

## Optional Streamer.bot feed

An opt-in read-only Twitch, Kick and YouTube adapter is available at `@myrqyry/chatbus/streamerbot`.
It preserves direct platform transports and uses the official client SDK.
See [Streamer.bot adapter](docs/streamerbot-adapter.md) for setup, coverage and limitations.

## Optional Streamlabs socket feed

For Streamlabs donation/follow/subscription alerts and separate alert-system events,
use the opt-in `@myrqyry/chatbus/streamlabs` subpath. It uses the host's native
WebSocket API with a narrow read-only Engine.IO v3 / Socket.IO v2 protocol
adapter, without a legacy Socket.IO package dependency. See
[Streamlabs adapter](docs/streamlabs-adapter.md) for setup, provenance,
validation scope, and duplicate-event limitations.

## Development

Run these commands from the repository root:

```bash
pnpm typecheck
pnpm test
```

`Chatbus` lives in its own Git repository. The Noita and Sketchy overlays
consume pinned Git commits of this package, so application dependency pins must
be advanced deliberately after a verified Chatbus change lands.

## Next steps

Later shared work can cover the remaining detailed Twitch moderation action
surface, processed-asset caching, additional platform adapters, a separate
shared connection/relay companion, desktop OAuth/account lifecycle helpers, and
platform-specific write/send/reply APIs without forcing privileged concerns into
read-only overlay consumers.

**7TV name-paint wire contract:** see [docs/seventv-name-paints.md](docs/seventv-name-paints.md) for the separate v3/v4 cosmetics adapters, signed ARGB, layered paints and their shared normalized data contract.

## TikTok LIVE (opt-in Node host)

Install the tested read-only connector in the host application, not in a
browser source:

```sh
pnpm add -E tiktok-live-connector@2.4.0
```

```ts
import { createChatBus } from '@myrqyry/chatbus';

const bus = createChatBus({
  onEvent: event => console.log(event.type, event.message?.text),
  onConnectionStateChange: state => console.log(state.state),
  onError: error => console.error(error.message),
});
const connection = await bus.connect({
  platform: 'tiktok',
  options: { channel: '@creator' },
});
// Later: connection.close();
```

Readiness comes from the connected state, not from allocating a handle.
TikTok is accepted by the generic Chatbus relay when its host explicitly
allows that provider. The existing Kick-only local relay remains Kick-only.
Anonymous chat reception was live-verified, including actual relay-driven
upstream disconnect. The transport is unofficial and depends on external
signing availability. See [TikTok LIVE integration](docs/tiktok-live.md)
for version, configuration, event coverage, and verification boundaries.

## License

Chatbus's original software is available under the [Elastic License 2.0
(ELv2)](LICENSE). Copyright © 2026 myrqyry.

You may use, modify, integrate, self-host and redistribute Chatbus under the
license terms, including in commercial applications. You may not provide
Chatbus to third parties as a hosted or managed service exposing a substantial
set of its features or functionality, or remove or obscure required licensing,
copyright or other notices. Separate licensing arrangements require permission
from the applicable rights holder. ELv2 is source-available, not an OSI-approved
open-source license.

Third-party packages, provider artwork, emotes, badges and service data retain
their respective terms. See [NOTICE](NOTICE) for attribution and boundaries.
The package's private flag prevents accidental npm publication; this repository
is public and may be consumed from source.

## Command-line interface

The optional Node 24 CLI provides agent-friendly JSON/NDJSON for offline normalization, emotes, timeline, social signals, bounded live reads and explicitly confirmed Kick webhook provisioning. Build with `pnpm build:cli`, then run `node dist/cli.mjs schema`. See [the CLI contract and examples](docs/cli.md). Existing browser and companion builds remain separate.

A separate npm CLI package, **@myrqyry/chatbus-cli**, is prepared locally without changing the existing library package or bundling other projects. See [independent npm distribution](docs/cli.md#independent-npm-distribution-prepared-not-published) for archive verification and installation. It has not been published to npm.
