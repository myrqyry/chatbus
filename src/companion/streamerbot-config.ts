import { streamerbotEndpoint } from '../platforms/streamerbot/endpoint';

/** Trusted native host configuration, never accepted in relay messages. */
export interface CompanionStreamerbotConfig {
  channelName: string;
  channelId?: string;
  url?: string;
  password: string;
}
export const COMPANION_STREAMERBOT_ENV = 'CHATBUS_COMPANION_STREAMERBOT';

export function validateCompanionStreamerbotConfig(value: unknown): CompanionStreamerbotConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid Streamer.bot companion configuration');
  const config = value as Record<string, unknown>;
  const channelName = typeof config.channelName === 'string' ? config.channelName.trim().toLowerCase() : '';
  if (!/^[a-z0-9_]{1,25}$/.test(channelName) ||
      typeof config.password !== 'string' || !config.password.trim() ||
      config.password.length > 4096 || config.password.includes('\0') ||
      (config.channelId !== undefined && (typeof config.channelId !== 'string' || !/^[0-9]{1,32}$/.test(config.channelId))) ||
      (config.url !== undefined && (typeof config.url !== 'string' || config.url.length > 2048))) {
    throw Error('Invalid Streamer.bot companion configuration');
  }
  const url = config.url ?? 'ws://127.0.0.1:8080/';
  try { streamerbotEndpoint(url); } catch { throw Error('Invalid Streamer.bot companion endpoint'); }
  return { channelName, channelId: config.channelId as string | undefined, url, password: config.password };
}

export function parseCompanionStreamerbotConfig(raw: string | undefined): CompanionStreamerbotConfig | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > 16_384) throw Error('Invalid Streamer.bot companion configuration');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw Error('Invalid Streamer.bot companion configuration'); }
  return validateCompanionStreamerbotConfig(value);
}
