# Chatbus CLI

Local, standalone command-line tools for livestream chat, emote catalogs,
offline normalization, timeline and social evidence. Node.js 24 or newer
is required. No OBS, Soma, relay service or browser bundle is required.

Install the reviewed release tarball with npm install -g ./myrqyry-chatbus-cli-0.1.0.tgz.
After public registry publication the intended registry command is
npm install -g @myrqyry/chatbus-cli.

    chatbus schema
    chatbus parse "hello world"
    chatbus listen twitch-irc mychannel --duration 15000 --signal

YouTube public InnerTube is supplied by the pinned external runtime
dependency. TikTok is optional: install the exact tiktok-live-connector
2.4.0 driver into the same npm installation prefix only if needed.
No signing request is performed during installation.
Kick webhook mutations require your own application access token and
explicit confirmation. No bundled credentials or hosted service.
See https://github.com/myrqyry/chatbus/blob/main/docs/cli.md for full usage.

Elastic License 2.0; see LICENSE and NOTICE. Third-party dependencies
retain their separate terms. Provider names and assets are not relicensed.
