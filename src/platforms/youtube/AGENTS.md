# AGENTS.md — `src/platforms/youtube/`

Browser/Electron-native YouTube Live Chat transport and normalization.

- `connectYouTubeChat()` accepts `videoId` or `liveChatId`, plus API key or OAuth access token.
- Poll via the official list feed, honor `pollingIntervalMillis`, and carry `nextPageToken` forward. Do not invent a faster cadence.
- Mark emitted initial history as replay; certify broadcast identity only from exact official video/channel/chat evidence and matching message chat ID, never caller-provided IDs alone.
- `emitInitialHistory: false` skips only the initial page; keep its event IDs and continuation token so later pages do not replay history.
- Jewels `giftEvent` and poll resources are mutable under stable IDs. Deduplicate gifts by ID + combo count and polls by ID + poll state, not ID alone.
- Keep Super Chat/Super Sticker/Jewels monetary events as `donation`; do not conflate them with Twitch `cheer`.
- Preserve platform-specific details under structured `data`; do not force false cross-platform equivalence.
- Chatbus does not own YouTube OAuth UI, refresh-token persistence, or renderer behavior.
- Optional `./youtube-innertube` is Node-only and uses unsupported public web endpoints. Keep it isolated from the official browser/Electron connector; `createChatBus()` may accept an injected Node reader or use `createNodeChatBus()` from the optional entry; do not silently substitute it for credentialed access.
- The unofficial reader's pure normalizer preserves the source's emoji/image runs and paid-message semantics; transport applies `origin: 'live'` only on actual received events.

Contract: `docs/youtube-live-chat.md`.

- Browser source may accept a caller-owned website- and API-restricted Data API key. Send it in a Google API header, never in source URLs or a shared hosted descriptor. Use a 10s minimum polling cadence for this mode, stop on quota/auth errors, and never advertise anonymous YouTube browser access. No provider CORS bypass.
