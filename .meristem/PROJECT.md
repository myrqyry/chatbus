<!-- meristem-template:v1 -->
# Project — chatbus (`@myrqyry/chatbus`)

## Purpose

Framework-neutral livestream chat substrate: transport, normalization,
emotes/fragments, connection lifecycle, timeline, and replay. Distinctive
premise: apps own rendering; Chatbus owns normalized events and state.
Evidence: `AGENTS.md:3`, `package.json` description ("Framework-neutral
livestream chat transport, normalization, emotes, state, and replay."),
`README.md`.

## Invariants

- Single package (no workspaces in the library manifest); main entry is
  `src/index.ts` (`main`/`types`/`exports["."]`). Optional isolated
  exports are listed in `package.json` `exports` (truth) — `.`, `./browser`,
  `./kick-artwork`, `./streamlabs`, `./streamerbot`, `./streamerbot-server`,
  `./youtube-innertube`, `./relay`, `./server`, `./companion` — plus a
  `bin` entry `chatbus` → `./dist/cli.mjs`. Browser bundle must not import
  Node-only CLI entrypoints.
- Contracts in `docs/` plus code outrank `README` examples (`AGENTS.md:7`).
- Social evidence boundary: `src/social/signal.ts` exports the versioned,
  JSON-safe `toSocialSignal(ChatEvent)` projection; raw `ChatEvent` stays
  intact for Sketchy/Noita. No platform transports, sentiment/intent
  classification, model calls, behavioral decisions, or cross-account
  identity merging in that projection. `origin: 'live'` is marked only at
  authenticated source-transport boundaries; pure parsers/replay fixtures
  never invent it. Wire-field changes require Chatbus tests plus Veyax's
  `apps/api/test_sena_social.py`/WebSocket contract suite. See
  `AGENTS.md` "Social evidence boundary" and `docs/social-signals.md`.
- Standalone CLI: Node-only code stays in `src/cli`; bounded inputs,
  replay provenance, inventory-only dry runs, no credential diagnostics,
  confirmation for all webhook mutations; never exercise live mutations
  as a test. See `AGENTS.md` "Standalone CLI" and `docs/cli.md`.
- Consumption: Noita/Sketchy overlays pin Git commits of this repo;
  advance pins deliberately only after a verified change lands here
  (`AGENTS.md` "Consumption gotcha").

## Architecture and boundaries

- `src/`: `auth/`, `browser.ts`, `bus.ts`, `cli/` (`entry.ts`, `main.ts`),
  `companion/` (launcher/host/pipe mains), `emotes/`, `identity/`,
  `index.ts`, `messages/`, `network/`, `platforms/` (`kick/`, `twitch/`,
  `youtube/`, `tiktok/`, `streamlabs/`, `streamerbot/`), `relay/`,
  `seventv/`, `social/signal.ts`, `testing/`, `timeline.ts`, `types/`.
  `tests/`: Vitest files, no vitest config.
- Nested `src/**/AGENTS.md` files are the local authorities for their
  subtrees (see `AGENTS.md` "Nested notes"; `src/relay/AGENTS.md` also
  exists). Root `AGENTS.md` owns shared rules; preserve nested files
  rather than inlining them here or in `DECISIONS.md`.
- `docs/` holds platform/protocol contracts (emote precedence, seventv
  entitlements, timeline/hype-train, Twitch capabilities/replay, YouTube
  live chat, CLI, relay lifecycle, social signals, companion, etc.).
  This file points to them; it does not copy them.
- Dual distribution: the root library manifest stays `private: true`;
  the separate `@myrqyry/chatbus-cli` npm artifact (staged, unpublished
  per `ACTIVE_WORK.md` as of 2026-12-13) ships `cli.mjs` + manifest +
  README + LICENSE + NOTICE with no install lifecycle scripts. See
  `ACTIVE_WORK.md` "Separate installable distribution".

## Known-good workflows

- Verification order: `pnpm typecheck` → `pnpm test` (see Verification).
- CI (`verify.yml`, Node 24): `pnpm install --frozen-lockfile`, then the
  same two commands; it also builds and smoke-tests the CLI executable
  before the browser build (per `ACTIVE_WORK.md`).
- Builds: `pnpm build:browser` (self-contained ESM),
  `pnpm build:companion` (Node 24 entrypoints, external runtime deps),
  `pnpm build:cli` + `node scripts/verify-cli.mjs` after any CLI change
  (plus the normal gates).
- Package manager is pnpm; Node 24 target. No lint/format scripts.

## Verification

- `pnpm typecheck` — `tsc --noEmit`, strict, ES2022+DOM, includes
  `src`+tests.
- `pnpm test` — `vitest run`.
- CLI work additionally: `pnpm build:cli` and `node scripts/verify-cli.mjs`.
- Social wire changes: also run Veyax `apps/api/test_sena_social.py` and
  its WebSocket contract suite before changing fields.

## Open structural uncertainty

- **Root `AGENTS.md` export list is stale.** `AGENTS.md:5` names only
  `./streamlabs`, `./relay`, `./server` as optional exports, but
  `package.json` `exports` also includes `./browser`, `./kick-artwork`,
  `./streamerbot`, `./streamerbot-server`, `./youtube-innertube`, and
  `./companion`, plus `bin.chatbus`. `package.json` is treated as current
  truth here; the root `AGENTS.md` list needs reconciliation. The root
  `src/` listing in `AGENTS.md:6` also omits `auth/`, `cli/`, `companion/`,
  `relay/`, `social/`, and `platforms/streamerbot/`.
- **Nested routing is incomplete at the root.** `src/relay/AGENTS.md`
  exists but is not listed in `AGENTS.md` "Nested notes"; verify whether
  the root list should gain it (and any streamerbot note) on reconciliation.
- **`ACTIVE_WORK.md` was refreshed 2026-12-15** via
  `curate-project-context` into the canonical continuation shape
  (branch context vs dirty tree vs verification state, current-tree
  typecheck/test evidence). Its 2026-12-13 CLI history is preserved as
  historical evidence, explicitly not current-tree proof. Publication
  approval, namespace ownership, trusted publishing, and account
  authorization for `@myrqyry/chatbus-cli` remain unverified and unstated
  as the next step.
- **Twitch IRC astral fix (2026-12-15):** `src/platforms/twitch/irc.ts`
  maps `emotes`/`gifs` code-point ranges to UTF-16 (once, against full
  incoming text, then ACTION-prefix shift); `pnpm test` 530/530,
  prior-revision control fails without it. Committed and pushed with the
  Meristem substrate; consumer pins advance only deliberately (see
  `AGENTS.md` "Consumption gotcha").
- **Whether Twitch IRC `emotes` ranges are code-point or UTF-16 based**
  remains unconfirmed against upstream spec/captures; the fix adopts the
  code-point premise from the regression test. BMP behavior is identical
  under both (identity table), so risk is confined to astral-prefixed
  messages. Confirm with a live capture when available.
