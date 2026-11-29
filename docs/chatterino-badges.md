# Chatterino identity badges

`fetchChatterinoBadgesForUserDetailed(twitchUserId)` resolves the public
catalog at https://api.chatterino.com/badges. The catalog contains HTTPS
image URLs, tooltip names and Twitch user ID membership. No login lookup,
authentication, artwork download or bundling is necessary in Chatbus.
Consumers load the chosen image URL directly. Only exact positive numeric
Twitch ID strings match; do not pass another platform's ID or a username.

The channel-independent catalog is indexed once per runtime, with
coalesced requests, 15-minute success and 1-minute failure caches,
8-second request deadline, 512 KiB response limit, 64 badge rows and
50,000 membership records. Results are normalized `Badge` values with
provider `chatterino`, scope `user`, available image scales and tooltip
title. The first valid image URL acts as the catalog's badge identity
because the API has no explicit ID. No graphics are shipped; no third-party
code is copied. Membership is kept only in memory.

API verified on 2026-11-29: HTTP 200, permissive CORS, 5 badge rows,
approximately 56 KB. Availability and membership can change.
