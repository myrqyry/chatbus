# AGENTS.md — chatbus (`@myrqyry/chatbus`)

Framework-neutral livestream chat substrate (emotes, fragments, normalized events, connection lifecycle, timeline, replay). Apps own rendering.

- Single package. Main entry: `src/index.ts` (`main`/`types`/`exports["."]`). Optional isolated exports: `./streamlabs` for the native-WebSocket Engine.IO v3 adapter, `./relay` for the browser-safe Chatbus relay client/protocol, and `./server` for the Node-only same-origin WebSocket relay adapter. No workspaces.
- `src/`: `emotes/`, `identity/`, `messages/`, `network/`, `platforms/kick/`, `platforms/twitch/`, `platforms/youtube/`, `platforms/tiktok/`, `platforms/streamlabs/`, `seventv/`, `testing/`, `types/`, `bus.ts`, `timeline.ts`. `tests/`: Vitest files, no vitest config.
- Contracts live in `docs/`: `emote-precedence-and-assets.md`, `seventv-personal-entitlements.md`, `chat-timeline-and-hype-train.md`, `twitch-capabilities-and-replay.md`, `youtube-live-chat.md`. Trust them + code over `README` examples.

## Commands (repo root)

```bash
pnpm typecheck   # tsc --noEmit, strict, ES2022+DOM, includes src+tests
pnpm test        # vitest run
```

Order: `typecheck` → `test`. CI (`verify.yml`): Node 24, `pnpm install --frozen-lockfile`, then same two commands. Build targets: `pnpm build:browser` (self-contained ESM) and `pnpm build:companion` (Node 24 entrypoints with external runtime dependencies). No lint/format scripts.

## Standalone CLI

See [CLI contract](docs/cli.md). Keep Node-only code in src/cli; no
entrypoint imports into the browser bundle. After changing the CLI,
run pnpm build:cli and node scripts/verify-cli.mjs as well as the normal
gates. Use explicit bounded inputs, replay provenance, inventory-only
dry runs, no credential diagnostics, and confirmation for all webhook
mutations. Do not exercise actual live mutations as a test.

## Social evidence boundary

- `src/social/signal.ts` exports the versioned, JSON-safe
  `toSocialSignal(ChatEvent)` projection for optional consumers including
  Veyax Senax. Keep raw `ChatEvent` intact for Sketchy/Noita.
- Do not add platform transports, sentiment/intent classification,
  model calls, behavioral decisions, or cross-account identity merging to
  the social evidence projection. It retains upstream IDs, timestamps,
  message thread references and explicitly known measurements only.
- Mark `origin: 'live'` at authenticated source-transport boundaries;
  pure parsers/replay fixtures should never invent that classification.
- Before changing wire fields, run both Chatbus unit tests and Veyax's
  `apps/api/test_sena_social.py`/WebSocket contract suite.

## Consumption gotcha

Noita/Sketchy overlays pin Git commits of this repo. Advance their pins deliberately only after a verified change lands here.

## Nested notes

- `src/emotes/AGENTS.md` — precedence, assets, loader
- `src/platforms/kick/AGENTS.md` — dual Pusher feeds, readiness, normalization
- `src/platforms/twitch/AGENTS.md` — EventSub, capabilities, Hype Train
- `src/platforms/youtube/AGENTS.md` — YouTube polling, mutable-event dedupe
- `src/seventv/AGENTS.md` — live updates, entitlements
- `src/platforms/streamlabs/AGENTS.md` — opt-in read-only Socket.IO v2 wire transport, protocol regression cases
- `src/platforms/tiktok/AGENTS.md` — read-only Node driver, signing limits, decoded v3 payloads, cancellation and native-emote boundaries.
