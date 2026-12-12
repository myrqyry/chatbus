import type { ChatEvent, ChatUser, ChatMessage } from '../../types/chat';
import { parseMessageFragments } from '../../messages/parse';
import type { StreamerbotRoom } from './normalize';

type Row = Record<string, unknown>;
const obj = (v: unknown): Row | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Row : undefined;
const str = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v : undefined;
const count = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

export const KICK_EVENTS = ['ChatMessage', 'Follow', 'Subscription', 'Resubscription', 'GiftSubscription'] as const;
export const KICK_SESSION_EVENTS = ['BroadcasterAuthenticated', 'BroadcasterChatDisconnected'] as const;
export const YOUTUBE_EVENTS = ['Message', 'SuperChat', 'UserBanned', 'UserTimedout', 'NewSponsor'] as const;

function userFrom(raw: unknown, platform: 'kick' | 'youtube'): ChatUser | undefined {
  const row = obj(raw);
  const id = str(row?.id), username = str(row?.login) ?? (platform === 'youtube' ? str(row?.name) : undefined);
  if (!row || !id || !username) return undefined;
  const roles: string[] = [];
  if (platform === 'kick') {
    if (row.isSubscribed === true) roles.push('subscriber');
  } else {
    if (row.isOwner === true) roles.push('owner');
    if (row.isModerator === true) roles.push('moderator');
    if (row.isSponsor === true) roles.push('member');
    if (row.isVerified === true) roles.push('verified');
  }
  return { platform, id, username, displayName: str(row.name), color: str(row.color),
    roles, badgeRefs: roles.map(id => ({ id, provider: platform })) };
}

export function normalizeOtherStreamerbotEvent(raw: unknown, room: StreamerbotRoom): ChatEvent | null {
  const platform = room.platform;
  if ((platform !== 'kick' && platform !== 'youtube') || !room.channelId || !room.channelName) return null;
  const envelope = obj(raw), event = obj(envelope?.event), data = obj(envelope?.data);
  if (!data || event?.source !== (platform === 'kick' ? 'Kick' : 'YouTube')) return null;
  const type = str(event.type), timestamp = Date.parse(str(envelope?.timeStamp) ?? '');
  if (!type || !Number.isFinite(timestamp)) return null;
  const broadcast = obj(data.broadcast);
  // YouTube can monitor multiple broadcasts. Channel match alone is insufficient.
  if (platform === 'youtube' && (!room.videoId || str(broadcast?.id) !== room.videoId ||
      str(broadcast?.channelId) !== room.channelId)) return null;
  // Kick's documented broadcaster-only events do not carry a room ID;
  // the caller must supply verified session context.
  if (data.isAnonymous === true) return null;
  const user = userFrom((type === 'UserBanned' || type === 'UserTimedout') ? data.targetUser : data.user, platform);
  if (!user) return null;
  const id = str(platform === 'kick' ? data.messageId : data.eventId);
  const base = { platform, channelId: room.channelId, channelName: room.channelName,
    timestamp, raw, origin: data.isTest === true ? 'test' as const : undefined };
  const provenance = { source: 'streamerbot', sourceType: type,
    ...(platform === 'youtube' ? { videoId: room.videoId, liveChatId: str(broadcast?.liveChatId) } : {}) };
  const text = platform === 'kick' ? data.text : data.message;
  const meta = obj(data.meta);
  const reply = platform === 'kick' && data.isReply === true ? obj(data.reply) : undefined;
  const parentMessageId = str(reply?.messageId);
  const sender = userFrom(reply?.sender, platform);
  const message: ChatMessage | undefined = id && typeof text === 'string' ? {
    ...base, id, user, text, fragments: parseMessageFragments(text, { emotes: room.emotes }),
    traits: { firstMessage: (platform === 'kick' ? data.FirstMessage : meta?.FirstMessage) === true },
    ...(parentMessageId ? { replyToMessageId: parentMessageId, reply: { parentMessageId,
      parentMessageBody: str(reply?.content), parentUserId: sender?.id,
      parentUsername: sender?.username, parentDisplayName: sender?.displayName } } : {}),
  } : undefined;
  if (platform === 'kick') {
    if (type === 'ChatMessage') return message ? { ...base, id, type: 'message', user, message, data: provenance } : null;
    if (type === 'Follow') return { ...base, type: 'follow', user, data: { ...provenance, followedAt: str(data.timestamp) } };
    if (type === 'Subscription' || type === 'Resubscription') return { ...base, type: 'subscription', user,
      data: { ...provenance, duration: count(data.duration), subscribedAt: str(data.subscribedAt), expiresAt: str(data.expiresAt) } };
    if (type === 'GiftSubscription') {
      const recipient = userFrom(data.recipient, platform);
      return recipient ? { ...base, type: 'gift-subscription', user,
        data: { ...provenance, recipientUserId: recipient.id, recipientUsername: recipient.username,
          subscribedAt: str(data.subscribedAt), expiresAt: str(data.expiresAt) } } : null;
    }
    return null;
  }
  if (!id) return null;
  if (type === 'Message') return message ? { ...base, id, type: 'message', user, message, data: provenance } : null;
  if (type === 'UserBanned') return { ...base, id, type: 'user-ban', user,
    data: { ...provenance, targetUserId: user.id, targetUsername: user.username } };
  if (type === 'UserTimedout') {
    const durationSeconds = count(data.duration);
    if (!durationSeconds) return null;
    return { ...base, id, type: 'user-timeout', user,
      data: { ...provenance, targetUserId: user.id, targetUsername: user.username, durationSeconds } };
  }
  if (type === 'NewSponsor') return { ...base, id, type: 'subscription', user, message,
    data: { ...provenance, kind: 'new-member', memberLevelName: str(data.levelName), isUpgrade: typeof data.isUpgrade === 'boolean' ? data.isUpgrade : undefined } };
  if (type === 'SuperChat') {
    const amount = count(data.microAmount), currency = str(data.currencyCode);
    if (amount === undefined || !currency || !/^[A-Z]{3}$/.test(currency)) return null;
    return { ...base, id, type: 'donation', user, message,
      data: { ...provenance, kind: 'super-chat', amountMicros: String(amount),
        currency, amountDisplayString: str(data.amount), tier: count(data.tier) } };
  }
  return null;
}
