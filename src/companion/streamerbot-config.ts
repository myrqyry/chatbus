import { streamerbotEndpoint } from '../platforms/streamerbot/endpoint';

/** Trusted native host configuration, never accepted in relay messages. */
type ConnectionConfig = {
  channelName: string;
  url?: string;
  password: string;
};
export type CompanionStreamerbotConfig = ConnectionConfig & (
  | { platform?: 'twitch' | 'kick'; channelId?: string; videoId?: never }
  | { platform: 'youtube'; channelId: string; videoId: string }
);
export const COMPANION_STREAMERBOT_ENV = 'CHATBUS_COMPANION_STREAMERBOT';

export function validateCompanionStreamerbotConfig(value: unknown): CompanionStreamerbotConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid Streamer.bot companion configuration');
  const config = value as Record<string, unknown>;
  const platform = config.platform === undefined ? 'twitch' : config.platform;
  if (platform !== 'twitch' && platform !== 'kick' && platform !== 'youtube') {
    throw Error('Invalid Streamer.bot companion platform');
  }
  const name = typeof config.channelName === 'string' ? config.channelName.trim() : '';
  const channelName = platform === 'youtube' ? name : name.toLowerCase();
  if (!(platform === 'youtube' ? channelName.length > 0 && channelName.length <= 256 :
      /^[a-z0-9_]{1,25}$/.test(channelName)) ||
      typeof config.password !== 'string' || !config.password.trim() ||
      config.password.length > 4096 || config.password.includes('\0') ||
      (config.url !== undefined && (typeof config.url !== 'string' || config.url.length > 2048))) {
    throw Error('Invalid Streamer.bot companion configuration');
  }
  const url = config.url ?? 'ws://127.0.0.1:8080/';
  try { streamerbotEndpoint(url); } catch { throw Error('Invalid Streamer.bot companion endpoint'); }
  const common = { channelName, url, password: config.password };
  if (platform === 'youtube') {
    if (typeof config.channelId !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(config.channelId) ||
        typeof config.videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(config.videoId)) {
      throw Error('Streamer.bot YouTube requires exact channel and video IDs');
    }
    return { ...common, platform, channelId: config.channelId, videoId: config.videoId };
  }
  if (config.videoId !== undefined ||
      (config.channelId !== undefined && (typeof config.channelId !== 'string' || !/^[0-9]{1,32}$/.test(config.channelId)))) {
    throw Error('Invalid Streamer.bot companion room identity');
  }
  return { ...common, platform, channelId: config.channelId as string | undefined };
}

export function parseCompanionStreamerbotConfig(raw: string | undefined): CompanionStreamerbotConfig | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > 16_384) throw Error('Invalid Streamer.bot companion configuration');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw Error('Invalid Streamer.bot companion configuration'); }
  return validateCompanionStreamerbotConfig(value);
}


/** Route only an exact host-selected room; relay callers cannot choose transport. */
export function matchesStreamerbotRoom(config: CompanionStreamerbotConfig | undefined,
  platform: string, target: string): boolean {
  if (!config || (config.platform ?? 'twitch') !== platform) return false;
  return config.platform === 'youtube' ? target.trim() === config.videoId :
    target.trim().toLowerCase() === config.channelName;
}
