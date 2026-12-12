// Trusted local native automation input. Read-only stdout, no commands on stdin.
import { connectStreamerbot } from '../platforms/streamerbot';
import { COMPANION_STREAMERBOT_ENV, parseCompanionStreamerbotConfig } from './streamerbot-config';
import type { ChatEvent } from '../types/chat';

let owner: ReturnType<typeof connectStreamerbot> | undefined;
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  owner?.close();
  process.stdin.pause();
  setTimeout(() => process.exit(), 500).unref();
}
function write(packet: unknown) {
  if (stopping) return;
  const line = JSON.stringify(packet) + '\n';
  if (Buffer.byteLength(line) > 65536 || process.stdout.writableLength > 131072) {
    stop();
    return;
  }
  process.stdout.write(line);
}
function automationEvent(event: ChatEvent) {
  if (event.origin !== 'live' || !event.id || !event.user ||
      (event.platform !== 'twitch' && event.platform !== 'kick')) return;
  const actor = { id: event.user.id, platform: event.user.platform, username: event.user.username };
  const base = { type: event.type, platform: event.platform, channelName: event.channelName,
    channelId: event.channelId, timestamp: event.timestamp, origin: 'live', id: event.id, user: actor };
  if (event.type === 'message' && event.message) {
    const m = event.message;
    if (!/^![A-Za-z0-9_-]{1,63}$/.test(m.text) || m.text !== m.text.trim()) return;
    write({ type: 'event', event: { ...base, message: { id: m.id, platform: m.platform,
      channelName: m.channelName, user: {id:m.user.id,platform:m.user.platform,username:m.user.username},
      text: m.text, timestamp: m.timestamp } } });
  } else if (event.type === 'reward-redemption' && event.platform === 'twitch') {
    const data = event.data as {redemptionId?:string;reward?:{id?:string;kind?:unknown;type?:unknown};status?:string;bits?:unknown} | undefined;
    // Do not discard exclusion markers and accidentally turn automatic rewards into custom ones.
    const raw = (event.raw as {data?: Record<string, unknown>} | undefined)?.data;
    if (!raw || !data?.reward?.id || data.reward.kind !== undefined || data.reward.type !== undefined ||
        data.bits !== undefined || Object.hasOwn(raw, 'bits') ||
        (Object.hasOwn(raw, 'status') && raw.status !== 'unfulfilled' && raw.status !== 'fulfilled')) return;
    write({type:'event',event:{...base,data:{redemptionId:data.redemptionId,reward:{id:data.reward.id},status:data.status}}});
  }
}
process.stdin.on('end', stop);
process.stdin.on('error', stop);
process.stdout.on('error', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.stdin.resume();
try {
  const config = parseCompanionStreamerbotConfig(process.env[COMPANION_STREAMERBOT_ENV]);
  delete process.env[COMPANION_STREAMERBOT_ENV];
  if (!config || config.platform === 'youtube') throw Error('Unsupported automation input');
  owner = connectStreamerbot({...config,onEvent:automationEvent,onStateChange:state=>write({type:'state',state}),
    onError:()=>write({type:'error',message:'Streamer.bot automation feed unavailable'})});
} catch {
  write({type:'error',message:'Invalid Streamer.bot automation configuration'});
  process.exitCode=2;
  stop();
}
