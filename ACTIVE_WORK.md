# Active work — chatbus (`@myrqyry/chatbus`)

Outcome: Keep Chatbus a framework-neutral livestream-chat substrate
(transport, normalization, emotes/fragments, lifecycle, timeline, replay)
that apps render from; ship the standalone headless CLI as an independent,
bounded, credential-safe tool without coupling it to renderer consumers.

End-state acceptance / done condition:
- Library and CLI both pass `pnpm typecheck` then `pnpm test` on the exact
  tree being claimed; CLI changes also pass `pnpm build:cli` +
  `node scripts/verify-cli.mjs`.
- No library export, browser-bundle isolation, or social-signal wire
  regression; Noita/Sketchy pins advance only on verified commits.
- The `@myrqyry/chatbus-cli` npm publication happens only with explicit
  approval (never inferred from builds or tests).

Why it matters: Chatbus is substrate other overlays/products pin by Git
commit. A silent normalization, timeline, or wire-field change breaks
consumers downstream; a credential-leaking or unbounded CLI read would
turn a diagnostic tool into a liability.

Current state (verified slices):
- **Branch context (committed, not dirty):** `main` is 6 commits ahead of
  `origin/main`: `09e4abd` (standalone robot CLI + bounded live reads),
  `5cacb39` (CLI interruption + public-read qualification tests),
  `be8facc` (independent CLI npm distribution prep), `ef1ab43` (npm
  release preflight evidence), `ffde60e` (relay malformed-upgrade guard),
  `00177c0` (timeline symmetric partial-ID channel matching).
- **Current working tree (dirty, no staged changes):**
  `.gitignore` + `AGENTS.md` (Meristem substrate block from
  `meristem-init` adoption, 2026-12-15), untracked `.meristem/`
  (canonical files, `.meristem/local/` ignored lane),
  `src/platforms/twitch/irc.ts` (code-point→UTF-16 range mapping fix,
  +47/−13 approx.), and `tests/twitchIrc.test.ts` (+43 lines: astral
  code-point emote/GIF mapping, CTCP ACTION astral case, OOB guard).
- **Verification state on the current tree (2026-12-15, observed):**
  `pnpm typecheck` passes; `pnpm test` passes 530/530 (86 files).
  Regression proven both ways: with `irc.ts` reverted to HEAD the astral
  test fails (1/19 in-file, surrogate-split fragments); with the fix it
  passes, and every pre-existing BMP/CTCP-ACTION/GIF test still passes.
  Fix mechanism: Twitch IRC `emotes`/`gifs` offsets are code-point indices
  into the full incoming text; both spans are mapped through a
  code-point→UTF-16 table, then shifted by the 8-unit CTCP ACTION prefix
  into `text` coordinates; out-of-bounds ranges are dropped. Note: the
  first implementation attempt double-subtracted the ACTION offset
  (regressed the BMP ACTION test) — the shipped version converts once.
- **Historical evidence (earlier tree, not current-tree proof):** the
  2026-12-13 CLI implementation reported 8 CLI tests / 525 tests in
  86 files, strict typecheck, CLI/browser/companion builds, executable
  smoke (loopback HTTP + controlled IRC), live-read qualification
  (Twitch IRC quiet exit, Kick RESOURCE_NOT_FOUND + bounded event stream),
  user-local `chatbus`/`soma-cli` links, isolated npm install (31 pkgs),
  and a zero-vulnerability `npm audit` preflight. Staged tarball SHA256
  `0790f6c2…69beb0`; full receipts live in the Windows
  `loam-experiments/chatbus-cli.*` / `chatbus-npm.YMwNDD/` dirs.
  `docs/cli.md` is the CLI contract. Linux/POSIX only; Windows/macOS and
  hosted-CI qualification remain open.

Remaining accepted scope / status:
- Twitch IRC astral fix: committed with the Meristem substrate and pushed
  to `origin/main` (see Current state); consumer pin advances still require
  a deliberate decision per overlay. Do not treat this note as proof a pin
  moved.
- Decide and record the next release step for `@myrqyry/chatbus-cli`
  (publish vs hold): npm namespace ownership, account authorization, and
  trusted-publishing config are still unverified; `npm whoami` established
  no identity. No publication, push, or credential change without explicit
  approval.
- Reconcile stale root `AGENTS.md` (export list `AGENTS.md:5`, `src/` list
  `AGENTS.md:6`, missing `src/relay/AGENTS.md` nested note) against
  `package.json`; details in `.meristem/PROJECT.md` "Open structural
  uncertainty".

Locked decisions:
- Products stay independent unless coupling is required (stated, 2026-12-13):
  separate `@myrqyry/chatbus-cli` artifact; root library manifest stays
  `private: true`; no Soma/OBS/browser/companion bundle.
- CLI stays isolated Node 24 (`src/cli`, `bin.chatbus` → `dist/cli.mjs`);
  the browser bundle never imports Node-only entrypoints; existing platform
  modules own parsing/projection/timeline/live connections.
- Social evidence stays a pure, versioned `toSocialSignal(ChatEvent)`
  projection — no transports, classification, model calls, or identity
  merging; `origin: 'live'` only at authenticated transport boundaries.
- Kick webhook mutations are GET-only under `dryRun`; real writes require
  explicit confirmation + readback. CLI reads are explicitly bounded
  (stdin-only, deadline defaults, credential-field redaction).

Constraints / do-not-regress:
- Gate order is always `pnpm typecheck` → `pnpm test`; CLI edits add
  `pnpm build:cli` + `node scripts/verify-cli.mjs`. Historical pass counts
  never substitute for a current-tree run.
- Contracts in `docs/` + code outrank `README` examples. Wire-field changes
  need Veyax's `apps/api/test_sena_social.py` + WebSocket suite too.
- Never exercise live webhook mutations as a test; never add credential
  diagnostics to the CLI. Do not advance Noita/Sketchy pins to unverified
  commits.
- Canonical `.meristem/*.md` and this file stay commit-safe: no secrets,
  raw conversations, local paths, or machine state (use `.meristem/local/`).

Current objective:
Decide the npm publication step (namespace/account/trusted-publishing
setup, then publish or hold). The npm publication decision stays
explicitly pending approval; nothing is published or pinned by the astral
fix commit.

Verification:
- Done now (observed, current tree): `pnpm typecheck` ok;
  `pnpm test` 530/530 pass (86 files); focused `tests/twitchIrc.test.ts`
  19/19 pass; prior-revision control: HEAD `irc.ts` fails the astral test
  (18/19), fixed file passes (19/19). Doctor ready (structural only).
- Still needed: a real-client/OBS-renderer smoke has NOT been run for this
  fix (no live Twitch astral capture replayed through a consumer); for
  CLI-affecting changes also `pnpm build:cli` + verify script (not run —
  this change touches only `irc.ts` parsing).
- Historical (pre-fix tree): CLI/browser/companion builds, executable and
  live-read smoke, isolated install + audit preflight (see above).

Open uncertainty:
- Twitch IRC code-point semantics are adopted from the RED-capture test
  premise + JS string behavior, not yet confirmed against an upstream spec
  citation or a real captured frame with astral text before an emote.
  Existing BMP behavior is unchanged either way (table is identity on BMP).
  Flagged, not resolved — confirm with a live capture when available.
- Next step for the unpublished CLI release: publication approval, account
  /namespace setup, and Windows/macOS qualification path are all unstated.
- Root `AGENTS.md` staleness (exports, `src/` list, relay nested note) —
  reconcile deliberately, do not silently normalize.
