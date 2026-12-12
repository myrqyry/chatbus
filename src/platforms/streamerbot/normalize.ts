import type { ChatEvent, ChatUser, NativeEmoteSpan, ParseMessageOptions } from '../../types/chat';
import { normalizeOtherStreamerbotEvent } from './other-platforms';
import { parseMessageFragments } from '../../messages/parse';

export interface StreamerbotRoom extends Pick<ParseMessageOptions, 'emotes'> {
  platform?: 'twitch' | 'kick' | 'youtube';
  videoId?: string;
  channelName: string;
  channelId: string;
}

const obj = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const login = (value: string): string => value.replace(/^#/, '').toLowerCase();
const actor = (id: unknown, name: unknown, display: unknown): ChatUser | undefined => {
  const username = str(name);
  return username ? { platform: 'twitch', username, id: str(id), displayName: str(display) } : undefined;
};

// Only extract native IDs from the official CDN. Exact text matching
// avoids guessing at offsets or relabelling third-party image URLs.
function nativeSpans(text: string, values: unknown): NativeEmoteSpan[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap(value => {
    const item = obj(value);
    const code = str(item?.Name ?? item?.name);
    const url = str(item?.ImageUrl ?? item?.imageUrl);
    const id = url?.match(/^https:\/\/static-cdn\.jtvnw\.net\/emoticons\/v2\/([A-Za-z0-9_-]+)\/(?:default|static|animated)\/(?:dark|light)\/[123]\.0$/)?.[1];
    const start = count(item?.StartIndex ?? item?.startIndex);
    const end = count(item?.EndIndex ?? item?.endIndex);
    if (!id || !code || start === undefined || end === undefined || end < start) return [];
    const exclusive = start + code.length;
    if ((end !== exclusive && end !== exclusive - 1) || text.slice(start, exclusive) !== code) return [];
    return [{ id, start, end: exclusive - 1, provider: 'twitch' as const }];
  });
}

export const TWITCH_EVENTS = [
  'ChatMessage', 'ChatMessageDeleted', 'ChatCleared', 'UserBanned', 'UserTimedOut',
  'Follow', 'Raid', 'RewardRedemption', 'Sub', 'ReSub', 'GiftSub', 'Cheer',
] as const;

/** Pure normalization. Room context comes from the caller's verified broadcaster;
 * neither a parser nor an unauthenticated feed can assert live provenance. */
export function normalizeStreamerbotEvent(raw: unknown, room: StreamerbotRoom): ChatEvent | null {
  if (room.platform === 'kick' || room.platform === 'youtube') return normalizeOtherStreamerbotEvent(raw, room);
  const envelope = obj(raw), event = obj(envelope?.event), data = obj(envelope?.data);
  if (event?.source !== 'Twitch' || !data || !room.channelId || !room.channelName) return null;
  const type = str(event.type);
  const timestamp = Date.parse(str(envelope?.timeStamp) ?? '');
  if (!type || !Number.isFinite(timestamp)) return null;
  if (data.isFromSharedChatGuest === true) return null;
  const broadcaster = obj(data.broadcaster);
  // v1.0.7 removed the nested legacy message payload. Modern room-scoped
  // events must carry the verified broadcaster ID; incoming Raid has no
  // broadcaster in the documented schema and uses the verified session.
  const modern = Object.hasOwn(data, 'broadcaster') || Object.hasOwn(data, 'createdAt') ||
    Object.hasOwn(data, 'user') || Object.hasOwn(data, 'targetUser') || Object.hasOwn(data, 'raider');
  if ((modern && type !== 'Raid') || broadcaster) {
    if (str(broadcaster?.id) !== room.channelId ||
        (str(broadcaster?.login) && login(str(broadcaster?.login)!) !== login(room.channelName))) return null;
  }
  const modernUser = obj(data.user), meta = obj(data.meta);
  const body = (type === 'ChatMessage' || type === 'Cheer') && modern
    ? { ...data, msgId: data.messageId, message: data.text,
      userId: modernUser?.id, username: modernUser?.login, displayName: modernUser?.name,
      color: modernUser?.color, badges: modernUser?.badges, subscriber: modernUser?.subscribed,
      channel: room.channelName, isAnonymous: data.anonymous,
      isHighlighted: meta?.isHighlighted, firstMessage: meta?.firstMessage,
      isTest: data.isTest === true || meta?.isTest === true ? true : data.isTest }
    : type === 'ChatMessage' ? obj(data.message) : data;
  if (!body) return null;
  const channel = str(body.channel);
  if (channel && login(channel) !== login(room.channelName)) return null;
  const origin = data.isTest === true || body.isTest === true ? 'test' as const : undefined;
  const base = { platform: 'twitch' as const, channelId: room.channelId,
    channelName: login(room.channelName), timestamp, origin, raw };
  const provenance = { source: 'streamerbot', sourceType: type };
  if (type === 'ChatMessage' || type === 'Cheer') {
    const user = actor(body.userId, body.username, body.displayName);
    const id = str(body.msgId), text = body.message;
    if (!id || !user || typeof text !== 'string' || !channel) return null;
    if (body.isAnonymous === true) return null;
    const badgeRefs = (Array.isArray(body.badges) ? body.badges : []).flatMap(value => {
      const badge = obj(value), id = str(badge?.name);
      return id ? [{ id, provider: 'twitch' as const, version: str(badge?.version), info: str(badge?.info) }] : [];
    });
    const roles = new Set(badgeRefs.map(badge => badge.id));
    if (body.subscriber === true) roles.add('subscriber');
    user.roles = [...roles];
    user.badgeRefs = badgeRefs;
    user.color = str(body.color);
    const bits = count(body.bits);
    const message = { ...base, id, user, text,
      fragments: parseMessageFragments(text, { emotes: room.emotes, nativeEmotes: nativeSpans(text, body.emotes) }),
      traits: { highlighted: body.isHighlighted === true, firstMessage: body.firstMessage === true,
        customRewardId: str(body.customRewardId) } };
    if (type === 'Cheer') {
      if (!bits) return null;
      return { ...base, id, type: 'cheer', user, data: { ...provenance, bits, text }, message };
    }
    return { ...base, id, type: 'message', user, message, data: { ...provenance, bits } };
  }
  if (type === 'ChatCleared') {
    return modern ? { ...base, type: 'system', data: { ...provenance, kind: 'chat-clear' } } : null;
  }
  if (type === 'ChatMessageDeleted') {
    const messageId = str(modern ? data.messageId : data.targetMessageId);
    return messageId ? { ...base, id: messageId, type: 'message-delete',
      data: { ...provenance, messageId } } : null;
  }
  if (type === 'UserBanned' || type === 'UserTimedOut') {
    const target = obj(data.targetUser);
    const user = modern ? actor(target?.id, target?.login, target?.name) : actor(data.target_user_id, data.target_user_login, data.target_user_display);
    if (!user?.id) return null;
    const durationSeconds = count(data.duration);
    if (type === 'UserTimedOut' && !durationSeconds) return null;
    return { ...base, type: type === 'UserBanned' ? 'user-ban' : 'user-timeout', user,
      data: { ...provenance, kind: 'chat-clear-user', targetUserId: user.id, targetUsername: user.username, durationSeconds } };
  }
  if (type === 'Follow' || type === 'RewardRedemption') {
    const target = type === 'Follow' ? obj(data.targetUser) : modernUser;
    const user = modern ? actor(target?.id, target?.login, target?.name) : actor(data.user_id, data.user_login, data.user_name);
    if (!user?.id) return null;
    if (type === 'Follow') return { ...base, type: 'follow', user, data: { ...provenance, followedAt: str(modern ? data.followedAt : data.followed_at) } };
    const id = str(modern ? data.redemptionId : data.id), reward = obj(data.reward);
    if (!id || !str(reward?.id)) return null;
    return { ...base, id, type: 'reward-redemption', user,
      data: { ...provenance, redemptionId: id, reward, userInput: str(modern ? data.userInput : data.user_input),
        status: str(data.status), redeemedAt: str(modern ? data.redeemedAt : data.redeemed_at) } };
  }
  if (type === 'Raid') {
    if (!modern && str(data.to_broadcaster_user_id) !== room.channelId) return null;
    const raider = obj(data.raider);
    const user = modern ? actor(raider?.id, raider?.login, raider?.name) : actor(data.from_broadcaster_user_id, data.from_broadcaster_user_login, data.from_broadcaster_user_name);
    const viewers = count(data.viewers);
    return user?.id && viewers !== undefined ? { ...base, type: 'raid', user,
      data: { ...provenance, viewers } } : null;
  }
  if (type === 'Sub' || type === 'ReSub' || type === 'GiftSub') {
    // Aggregate gifts and individual recipients are not interchangeable.
    if (type === 'GiftSub' && (data.fromSubBomb === true || data.fromCommunitySubGift === true)) return null;
    const user = modern ? actor(modernUser?.id, modernUser?.login, modernUser?.name) : actor(data.userId, data.userName, data.displayName);
    if (!user?.id || data.isAnonymous === true) return null;
    const recipient = obj(data.recipient);
    return { ...base, id: modern ? str(data.messageId) : undefined, type: type === 'GiftSub' ? 'gift-subscription' : 'subscription', user,
      data: { ...provenance, tier: str(data.subTier) ?? count(data.subTier), months: count(data.cumulativeMonths) ?? count(data.durationMonths),
        recipientUserId: str(modern ? recipient?.id : data.recipientUserId), recipientUsername: str(modern ? recipient?.login : data.recipientUsername),
        text: str(modern ? data.text : data.message) } };
  }
  return null;
}
