# Twitch current chat state

The official Helix chat API has two useful read-only observations:

- `fetchTwitchSharedChatState(auth, channel, options)` reads
  `GET /helix/shared_chat/session?broadcaster_id=...` with a caller-owned
  user access token. No additional OAuth scope is required. It projects
  the active session into the existing room-state/shared-chat-session
  contract, phase update, origin replay. Helix supplies participant IDs,
  not participant names; names are deliberately not fabricated.
- `fetchTwitchPinnedMessage(auth, channel, options)` reads
  `GET /helix/chat/pins?broadcaster_id=...&moderator_id=...`. It requires
  a previously granted moderator:read:chat_messages or
  moderator:manage:chat_messages scope. The moderator ID is the
  authenticated user ID. Twitch enforces room authorization. It projects
  one current text pin into message-pin and the existing SocialSignal pin
  contract. A null ends_at means no known time expiry; no duration is
  invented. No pin/unpin/send operations are performed.

Both functions return {ok:true,value:event}, {ok:true,value:null} for an
authoritatively empty/expired observation, or {ok:false,value:null} for
failure, unavailable content, or malformed data. Consumers must not
interpret a failed read as an authoritative empty state. Both bound
response bodies to 128 KiB, use five-second cancellation, omit
credentials other than the caller-supplied authorization headers, and
reject redirects. No external dependency or generated schema is included.

The existing authenticated broadcaster startup hydration
(broadcasterEvents:true + hydrateBroadcasterState:true) now recovers
Shared Chat automatically once all three native lifecycle subscriptions
are established. Live begin/update/end received during hydration
supersedes the outstanding observation. Default chat and anonymous
connections do not acquire this state; no scope is added.

The pin reader is deliberately a standalone API, not a pin watcher.
No undocumented pin EventSub type is assumed. Overlay Kit still needs
explicit permission handling, polling/reconciliation, and Twitch pin
widget acceptance. This checkpoint is not a claim of live pin support.

Sources: Twitch official Chat API Reference
https://dev.twitch.tv/docs/api/reference/chat#get-pinned-chat-message
and https://dev.twitch.tv/docs/api/reference/chat#get-shared-chat-session
(accessed 2026-11-29). The unofficial twitch-api-swagger repository
(commit 4cac094089365655285267464d88d8d6e8c0eb97) was useful for
discovery only; no generated specification or source was copied.

Qualification: mocked HTTP contracts and real connector code using a
synthetic EventSub WebSocket boundary, including stale startup/live-end
ordering; full automated suite, typecheck and browser ESM build. No
authenticated production Twitch request or actual OBS widget test.

## Authorized pin watcher

The broadcaster opt-in now starts a pin observer after EventSub is connected,
only with an existing pin-read/manage grant and matching broadcaster identity.
A single sequential GET runs immediately and every 30 seconds; failed reads
back off to 60/120 seconds. Successful empty responses emit a removal for the
previously observed pin. Errors do not imply unpin. Message deletes invalidate
matching pin IDs, including in-flight reads; a bounded 256-ID tombstone set
is cleared on an authoritative empty observation or connection reset.
Disconnect/handoff cancels the read and clears current pin state; reconnect
starts a fresh observation. Explicit close cancels without late callbacks.
The consumer should limit the freshness of observed state independently
of provider expiry. No write scopes or operations are required.
