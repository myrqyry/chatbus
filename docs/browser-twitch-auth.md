# Browser-native Twitch authorization — development checkpoint

The objective is authenticated Twitch event parity in a static browser
application, not a new mandatory relay, companion or native OBS plugin.
Anonymous IRC is unchanged.

## Connector

The browser entrypoint exports connectBrowserTwitchBroadcaster. It takes
an explicit caller-owned user access token, registered client ID, and
broadcaster channel, plus existing event/state/error/subscription callbacks
and an authorization-loss callback. It exposes only close(). It does not
acquire or persist tokens, expose secrets, request new permissions, or
implement login/refresh. It validates client identity, broadcaster login,
user ID, user:read:chat and a finite positive expiry before starting the
existing EventSub connector. The underlying connector independently checks
the user/client and explicit owner constraint before socket startup.
Only eligible optional broadcaster events are requested; current authorized
state uses the existing replay-safe hydration path.

The session validates at startup and hourly, stops at known expiry or
invalid/revoked token, changed identity or missing original grants, and
retries transient validation failure after a minute (bounded by expiry).
Closing cancels timers/requests and closes the socket, including pending
startup. Errors are generic rather than forwarding possibly sensitive
provider error text. No live token or client secret was read during testing.

## API contracts checked with Context7

Official Twitch Developer documentation (/websites/dev_twitch_tv):
- https://dev.twitch.tv/docs/authentication/getting-tokens-oauth
- https://dev.twitch.tv/docs/authentication/validate-tokens
- https://dev.twitch.tv/docs/authentication/revoke-tokens
- https://dev.twitch.tv/docs/eventsub/manage-subscriptions
- https://dev.twitch.tv/docs/eventsub/handling-websocket-events

Browser implicit flow returns the user token in the redirect fragment and
requires a registered client ID/redirect and verified random state.
Device code grant for public clients may offer a separate route with
rotating single-use refresh tokens; browser token endpoint CORS and storage
have not been qualified. Do not assume a static website can set HttpOnly
cookies or import the private local OAuth client secret.

Twitch requires startup/hourly token validation. EventSub WebSocket uses
user access tokens; the documented limit is three active connections per
client ID/user pair, 300 enabled subscriptions per socket, and max_total_cost
10 across subscriptions. The existing handoff flow preserves subscriptions
on Twitch reconnect. Application integration must broker one owner session
across consumers and respect limits across browser profiles. The connector
does not implement that broker.

## Verification (2026-11-28)

- Five regression tests: explicit owner/client/grant restriction; eligible
  subscriptions; expiry, revoked token, changed grants, transient validation
  retry, close during startup. All 387 tests across 71 files, typecheck and
  self-contained browser build passed.
- Actual Twitch OPTIONS requests from the Pages origin:
  validate allows Authorization and GET; EventSub subscriptions allows
  Authorization, Client-Id, Content-Type and POST. Both allow origin *.
  An intentionally invalid synthetic token received 401 with CORS headers.
  No account authorization or subscription creation attempted on Twitch.
- Run pnpm build:browser then node scripts/browser-twitch-auth-smoke.mjs:
  the actual built module runs in Chromium with native cross-origin fetch
  to a controlled API fixture and an intercepted EventSub socket. It
  verifies owner-scoped subscriptions, current poll hydration, no
  credential storage or URL leakage, and the close-only public handle.
  This is not a real authenticated Twitch session.

## Remaining integration

Register/qualify a public client and exact static callback URI; select an
appropriate documented login flow, verify token handling and session
ownership in the browser/OBS, provide explicit account status and sign-out,
share one authenticated session across interested sources without
duplicating anonymous chat, and test real Twitch authorization and events.
No credential configuration, production UI, native OBS changes or deploy
are included in this checkpoint. Keep the existing public reader usable
without signing in.
