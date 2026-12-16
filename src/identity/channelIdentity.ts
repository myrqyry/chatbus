import type { ChatEvent, ChatPlatform } from '../types/chat';
import { asRecord } from '../util/record';

/**
 * Normalized, platform-scoped channel identity.
 *
 * A channel may be known by a provider ID, a display/login name, both, or
 * neither. Matching is intentionally asymmetric-safe: an ID is authoritative
 * when both sides carry one; otherwise matching falls back to a normalized
 * name; if neither side carries a usable identifier the scopes only match when
 * both are unscoped (matching the historical timeline behavior).
 */
export interface ChannelIdentity {
  platform: ChatPlatform;
  channelId?: string;
  channelName?: string;
}

export const normalizedChannelName = (value: string | undefined): string | undefined =>
  value?.trim().toLowerCase() || undefined;

export const normalizedChannelId = (value: string | undefined): string | undefined =>
  value?.trim() || undefined;

export function channelIdentityOf(event: ChatEvent): ChannelIdentity {
  const message = event.message;
  const channelId = normalizedChannelId(event.channelId) ?? normalizedChannelId(message?.channelId);
  const channelName = event.channelName ?? message?.channelName;
  return {
    platform: event.platform,
    ...(channelId !== undefined ? { channelId } : {}),
    ...(channelName !== undefined ? { channelName } : {}),
  };
}

export function sameChannelIdentity(a: ChannelIdentity, b: ChannelIdentity): boolean {
  if (a.platform !== b.platform) return false;

  const aId = normalizedChannelId(a.channelId);
  const bId = normalizedChannelId(b.channelId);
  if (aId && bId) return aId === bId;

  const aName = normalizedChannelName(a.channelName);
  const bName = normalizedChannelName(b.channelName);
  if (aName && bName) return aName === bName;

  return !aId && !bId && !aName && !bName;
}

export function channelIdentityMatches(
  identity: ChannelIdentity,
  target: Pick<ChannelIdentity, 'platform' | 'channelId' | 'channelName'>,
): boolean {
  return sameChannelIdentity(identity, target);
}

export interface MessageKey {
  platform: ChatPlatform;
  channel: ChannelIdentity;
  messageId: string;
}

export function messageKeyOf(event: ChatEvent): MessageKey | undefined {
  const messageId = event.message?.id?.trim();
  if (!messageId) return undefined;
  return {
    platform: event.platform,
    channel: channelIdentityOf(event),
    messageId,
  };
}

export function sameMessageKey(a: MessageKey, b: MessageKey): boolean {
  return a.messageId === b.messageId &&
    a.platform === b.platform &&
    sameChannelIdentity(a.channel, b.channel);
}

/**
 * A moderation visibility window: messages from `userId` in `channel` whose
 * upstream timestamp falls inside [fromMs, toMs] are hidden. Timeout events
 * produce a bounded window; bans and clears produce an open-ended window
 * (`toMs` omitted). This lets visibility be computed from state rather than by
 * mutating each event, so late/out-of-order deliveries are still classified.
 */
export interface DeletionWindow {
  reason: 'user-timeout' | 'user-ban' | 'chat-clear-user' | 'chat-clear';
  platform: ChatPlatform;
  channel?: ChannelIdentity;
  userId?: string;
  username?: string;
  fromMs: number;
  toMs?: number;
  eventId?: string;
}

const dataString = (event: ChatEvent, key: string): string | undefined => {
  const data = asRecord(event.data);
  return typeof data?.[key] === 'string' ? data[key] as string : undefined;
};

export const timelineDeletionWindow = (
  event: ChatEvent,
): DeletionWindow | undefined => {
  const reason =
    event.type === 'user-timeout' ? 'user-timeout' :
    event.type === 'user-ban' ? 'user-ban' :
    event.type === 'system' && dataString(event, 'kind') === 'chat-clear' ? 'chat-clear' :
    event.type === 'system' && dataString(event, 'kind') === 'chat-clear-user' ? 'chat-clear-user' :
    undefined;
  if (!reason) return undefined;

  const targetId = dataString(event, 'targetUserId') ??
    (event.user?.id || event.user?.username ? event.user?.id : undefined);
  const targetUsername = dataString(event, 'targetUsername') ??
    (event.user?.id || event.user?.username ? event.user?.username : undefined);

  if (reason === 'chat-clear') {
    return {
      reason, platform: event.platform, channel: channelIdentityOf(event),
      fromMs: event.timestamp,
      ...(event.id ? { eventId: event.id } : {}),
    };
  }
  if (!targetId && !targetUsername) return undefined;

  const durationSeconds = (() => {
    const data = asRecord(event.data);
    const raw = data?.durationSeconds;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
    if (typeof raw === 'string') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    return undefined;
  })();

  return {
    reason,
    platform: event.platform,
    channel: channelIdentityOf(event),
    ...(targetId !== undefined ? { userId: targetId } : {}),
    ...(targetUsername !== undefined ? { username: targetUsername } : {}),
    fromMs: event.timestamp,
    ...(reason === 'user-timeout' && durationSeconds !== undefined
      ? { toMs: event.timestamp + durationSeconds * 1000 }
      : {}),
    ...(event.id ? { eventId: event.id } : {}),
  };
};

export function deletionWindowMatches(
  window: DeletionWindow,
  platform: ChatPlatform,
  channel: ChannelIdentity,
  userId: string | undefined,
  username: string | undefined,
  timestamp: number,
): boolean {
  if (window.platform !== platform) return false;
  if (window.channel && !sameChannelIdentity(window.channel, channel)) return false;
  if (timestamp < window.fromMs) return false;
  if (window.toMs !== undefined && timestamp > window.toMs) return false;
  if (window.reason === 'chat-clear') return true;
  if (window.userId && userId) return window.userId === userId;
  if (window.username && username) {
    return window.username.trim().toLowerCase() === username.trim().toLowerCase();
  }
  return false;
}
