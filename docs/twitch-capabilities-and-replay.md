# Twitch capabilities and event replay

`Chatbus` keeps Twitch authentication planning separate from connection side effects. The capability registry describes which EventSub subscriptions belong to a feature, which condition fields they need, and which OAuth scopes must be present before that subscription is ready.

```ts
import { planTwitchCapabilities } from '@myrqyry/chatbus';

const plan = planTwitchCapabilities(
  ['chat', 'followers', 'rewards', 'moderation'],
  {
    broadcasterUserId,
    userId,
    scopes: validatedTokenScopes,
  },
);

for (const capability of plan.capabilities) {
  console.log(capability.id, capability.ready, capability.partial);
}

for (const subscription of plan.subscriptions) {
  if (!subscription.ready) {
    console.log(subscription.type, subscription.missingScopeRequirements);
  }
}
```

Each `TwitchScopeRequirement` is an OR-group. Every group attached to a subscription must be satisfied, but any one scope inside a group is sufficient. This matters for capabilities such as Channel Points redemptions, where `channel:read:redemptions` and `channel:manage:redemptions` are alternatives, and for the larger moderation surface.

The planner is descriptive. A subscription being `ready` means the supplied token/scopes and IDs satisfy the known EventSub requirements; it does not automatically mean `Chatbus` normalizes that event. `handledByChatbus` distinguishes runtime-normalized subscriptions from definitions that are present for future optional packs. Chatbus currently normalizes default chat, Hype Train, channel updates, stream online/offline, follows, custom reward redemptions, and `channel.ban`; detailed `channel.moderate` remains planner-only.

The registry intentionally does not broaden the default `connectTwitchChat()` subscription set. Normal chat keeps its small `user:read:chat` contract; optional requested subscriptions add only their documented scope requirements. `connectTwitchChat()` remains a chat-oriented authenticated connector, so token validation still requires `user:read:chat` even when an application requests additional state events.

## Native Twitch Shared Chat social context

Chatbus preserves `message.source` not just on `channel.chat.message`, but also on `channel.chat.notification`. Shared Chat subscription notices, announcements, and raids can carry `source_broadcaster_user_id`, `source_message_id`, `source_badges`, and `is_source_only`. The normalized message keeps the receiving channel in `message.channelId`, while `message.source` retains the original channel and original message identifier when Twitch supplies them. Absent source fields are never fabricated.

Twitch also offers **native**, scope-free `channel.shared_chat.begin`, `update`, and `end` events. They are opt-in, not part of normal chat subscriptions:

```ts
import {
  connectTwitchChat,
  DEFAULT_TWITCH_CHAT_SUBSCRIPTIONS,
  TWITCH_SHARED_CHAT_SUBSCRIPTIONS,
} from '@myrqyry/chatbus';

const connection = await connectTwitchChat({
  channel: 'example',
  accessToken,
  subscriptions: [
    ...DEFAULT_TWITCH_CHAT_SUBSCRIPTIONS,
    ...TWITCH_SHARED_CHAT_SUBSCRIPTIONS,
  ],
  onEvent(event) {
    if (event.type === 'room-state' &&
        (event.data as { kind?: string } | undefined)?.kind === 'shared-chat-session') {
      // event.data: { kind, phase, sessionId, host, participants? }
      // phase: 'begin' | 'update' | 'end'; end omits participants.
    }
  },
});
```

These events are normalized with `type: 'room-state'`, `data.kind: 'shared-chat-session'`, the server-supplied session identifier, host identity, and participants for begin/update when supplied. They are **social presence state**, not a new automation system. The normal chat scope `user:read:chat` is still required by this connector's authentication flow, even though the three additional EventSub subscriptions require no scopes.

Sources: [Twitch EventSub subscription types](https://dev.twitch.tv/docs/eventsub/eventsub-subscription-types#channelsharedchatbegin), [Twitch EventSub event fields](https://dev.twitch.tv/docs/eventsub/eventsub-reference#channel-shared-chat-session-begin-event).

## Test and replay events

The event helpers make overlay failures reproducible without requiring a live Twitch/Kick session.

```ts
import {
  ChatEventRecorder,
  createTestMessageEvent,
  replayChatEvent,
} from '@myrqyry/chatbus';

const test = createTestMessageEvent({
  platform: 'twitch',
  channelName: 'example',
  text: 'hello overlay',
});

const recorder = new ChatEventRecorder({ limit: 200 });
recorder.record(test);

const replay = replayChatEvent(test, { timestamp: Date.now() });
renderChatEvent(replay);
```

`createTestChatEvent()` and `createTestMessageEvent()` use deterministic defaults (`timestamp: 0`, stable IDs) so fixtures do not change between runs. `replayChatEvent()` marks the event with `origin: 'replay'`; generated fixtures use `origin: 'test'`. `chatEventOrigin()` treats an older event with no explicit origin as live.

`serializeChatEvent()`, `deserializeChatEvent()`, `serializeChatEvents()`, and `deserializeChatEvents()` provide JSON round-tripping with basic envelope validation. The recorder is only an in-memory bounded ring buffer; persistence remains an application decision so `Chatbus` stays framework- and storage-neutral.

### Broadcaster event opt-in

`connectTwitchChat({broadcasterEvents: true, ...})` requests eligible optional
follow, custom reward, Hype Train, stream/channel state and shared-chat
subscriptions only when the resolved broadcaster ID equals the validated
token's user ID. Missing optional scopes are skipped. Denied optional
subscriptions report degraded state without tearing down required chat
subscriptions; reconciliation inspects only the requested types and current
session. Default chat and explicit strict subscription lists are unchanged.
Twitch chat notifications now project nested raid viewer counts, community
gift batch counts and source-supplied subscription tier/Prime evidence into
the existing social signal fields; anonymous IRC tags provide the same
fields when available. Lifetime gift totals are not event counts.


## Authorized Bits leaderboard snapshots

`fetchTwitchBitsLeaderboard(auth, channel, options)` is exported from the
main and browser entry points. It requires the broadcaster's own token,
`bits:read` scope, and matching resolved channel identity. The default is the
all-time top 10; other reporting periods require an explicit RFC3339 start
date. Requests are bounded to 100 entries, 128 KiB and a five-second timeout.
Permission errors, malformed replies and cancellation return no snapshot.

When broadcaster events and broadcaster-state hydration are both enabled,
the authorized connection starts one sequential watcher on connect. It polls
every two minutes on success, backs off on failures, and cancels on disconnect.
Snapshots use `origin: replay` because cumulative totals are not live cheer
events. Consumers must not add these totals to live Bits measurements. No
cross-channel query is issued.

Local verification: TypeScript and all 404 Chatbus tests passed, including
the four leaderboard contract cases. Veyax's 14 existing social and WebSocket
contract tests also passed. Live authenticated Twitch verification and
consumer-specific leaderboard rendering have not been performed.
