import type { ChatConnectionState, ChatEvent } from '../types/chat';
import { isChatEvent } from '../testing/events';

export const RELAY_PROTOCOL_VERSION = 1 as const;
export type RelayPlatform = 'twitch' | 'kick' | 'youtube' | 'tiktok';

export interface RelayConnectRequest {
  platform: RelayPlatform;
  target: string;
}

export interface RelayConnectCommand extends RelayConnectRequest {
  type: 'connect';
  protocol: typeof RELAY_PROTOCOL_VERSION;
}

export type RelayServerPacket =
  | { type: 'ready'; protocol: typeof RELAY_PROTOCOL_VERSION }
  | { type: 'state'; state: ChatConnectionState }
  | { type: 'event'; event: ChatEvent }
  | { type: 'error'; message: string };

export const isRelayPlatform = (value: unknown): value is RelayPlatform =>
  value === 'twitch' || value === 'kick' || value === 'youtube' || value === 'tiktok';

export function parseRelayCommand(input: string): RelayConnectCommand {
  let value: unknown;
  try { value = JSON.parse(input); } catch { throw new Error('Malformed relay command'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid relay command');
  const record = value as Record<string, unknown>;
  if (record.type !== 'connect' || !isRelayPlatform(record.platform) || typeof record.target !== 'string') {
    throw new Error('Invalid relay connect command');
  }
  if (record.protocol !== undefined && record.protocol !== RELAY_PROTOCOL_VERSION) throw new Error('Unsupported relay protocol version');
  const target = record.target.trim();
  if (!target || target.length > 500) throw new Error('Relay target must be 1-500 characters');
  return { type: 'connect', platform: record.platform, target, protocol: RELAY_PROTOCOL_VERSION };
}

const states = new Set<string>(['idle','connecting','connected','reconnecting','disconnected','error']);

export function parseRelayServerPacket(input: string): RelayServerPacket {
  const value: unknown = JSON.parse(input);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid relay packet');
  const packet = value as Record<string, unknown>;
  switch (packet.type) {
    case 'ready':
      if (packet.protocol === RELAY_PROTOCOL_VERSION) return { type: 'ready', protocol: RELAY_PROTOCOL_VERSION };
      throw new Error('Unsupported relay protocol version');
    case 'state':
      if (typeof packet.state === 'string' && states.has(packet.state)) return { type: 'state', state: packet.state as ChatConnectionState };
      break;
    case 'event':
      if (isChatEvent(packet.event)) return { type: 'event', event: packet.event };
      break;
    case 'error':
      if (typeof packet.message === 'string') return { type: 'error', message: packet.message };
      break;
  }
  throw new Error('Invalid relay packet');
}
