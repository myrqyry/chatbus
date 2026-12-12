import { describe, expect, it } from 'vitest';
import { normalizeStreamerbotEvent } from '../src/platforms/streamerbot/normalize';

const room = { channelName: 'example', channelId: '42' };
const packet = <T>(type: string, data: T, source = 'Twitch') => ({
  timeStamp: '2026-01-02T03:04:05Z', event: { source, type }, data,
});
const message = { msgId: 'm1', userId: 'u1', username: 'alice', displayName: 'Alice',
  channel: 'example', message: 'hi', subscriber: true, isTest: false,
  badges: [{ name: 'moderator', version: '1' }] };

describe('Streamer.bot Twitch social normalization', () => {
  it('keeps message and moderation IDs compatible with the Chatbus timeline', () => {
    const raw = packet('ChatMessage', { message });
    const event = normalizeStreamerbotEvent(raw, room);
    expect(event).toMatchObject({ id: 'm1', type: 'message', platform: 'twitch',
      channelId: '42', timestamp: Date.parse(raw.timeStamp), data: { source: 'streamerbot' },
      message: { id: 'm1', text: 'hi', fragments: [{ type: 'text', text: 'hi' }],
        user: { id: 'u1', username: 'alice', roles: ['moderator', 'subscriber'] } }, raw });
    expect(event?.origin).toBeUndefined();
    expect(normalizeStreamerbotEvent(packet('ChatMessageDeleted', { targetMessageId: 'm1' }), room))
      .toMatchObject({ type: 'message-delete', data: { messageId: 'm1' } });
  });
  it('rejects wrong rooms, malformed timestamps, and unrelated event sources', () => {
    expect(normalizeStreamerbotEvent(packet('ChatMessage', { message: { ...message, channel: 'elsewhere' } }), room)).toBeNull();
    expect(normalizeStreamerbotEvent({ ...packet('ChatMessage', { message }), timeStamp: 'bad' }, room)).toBeNull();
    expect(normalizeStreamerbotEvent(packet('ChatMessage', { message }, 'Obs'), room)).toBeNull();
    expect(normalizeStreamerbotEvent(packet('ChatMessageDeleted', {}), room)).toBeNull();
  });
  it('preserves explicit test status and never invents live origin', () => {
    expect(normalizeStreamerbotEvent(packet('ChatMessage', { message: { ...message, isTest: true } }), room)?.origin).toBe('test');
    expect(normalizeStreamerbotEvent(packet('Follow', { user_id: 'u', user_login: 'a' }), room)?.origin).toBeUndefined();
  });
  it('keeps reward IDs and input, timeout targets, and raid destination scoped', () => {
    expect(normalizeStreamerbotEvent(packet('RewardRedemption', { id: 'r1', user_id: 'u', user_login: 'alice',
      user_input: 'hello', reward: { id: 'reward', title: 'Hi', cost: 100 } }), room))
      .toMatchObject({ id: 'r1', type: 'reward-redemption', data: { redemptionId: 'r1', userInput: 'hello', reward: { id: 'reward' } } });
    expect(normalizeStreamerbotEvent(packet('UserTimedOut', { target_user_id: 'u1', target_user_login: 'alice', duration: 10 }), room))
      .toMatchObject({ type: 'user-timeout', user: { id: 'u1' }, data: { durationSeconds: 10, kind: 'chat-clear-user' } });
    expect(normalizeStreamerbotEvent(packet('Raid', { from_broadcaster_user_login: 'raider',
      to_broadcaster_user_id: '99', viewers: 5 }), room)).toBeNull();
  });
});

describe('Streamer.bot v1.0.7+ documented event schema', () => {
  const broadcaster = { id: '42', login: 'example', name: 'Example', type: 'twitch' };
  const user = { id: 'u1', login: 'alice', name: 'Alice', subscribed: true };
  const base = { broadcaster, isTest: false, createdAt: '2026-01-02T03:04:05Z', isInSharedChat: false };
  it('reads flattened chat and rejects wrong broadcaster IDs and shared guest events', () => {
    const data = { ...base, user, messageId: 'm1', text: 'hi', meta: { firstMessage: true } };
    expect(normalizeStreamerbotEvent(packet('ChatMessage', data), room)).toMatchObject({
      type: 'message', message: { id: 'm1', text: 'hi', user: { id: 'u1', roles: ['subscriber'] }, traits: { firstMessage: true } },
    });
    expect(normalizeStreamerbotEvent(packet('ChatMessage', { ...data, broadcaster: { ...broadcaster, id: '99' } }), room)).toBeNull();
    expect(normalizeStreamerbotEvent(packet('ChatMessage', { ...data, isFromSharedChatGuest: true }), room)).toBeNull();
  });
  it('maps documented current social and moderation shapes', () => {
    expect(normalizeStreamerbotEvent(packet('ChatMessageDeleted', { ...base, messageId: 'm1', targetUser: user }), room))
      .toMatchObject({ type: 'message-delete', data: { messageId: 'm1' } });
    expect(normalizeStreamerbotEvent(packet('UserBanned', { ...base, targetUser: user }), room)).toMatchObject({ type: 'user-ban', user: { id: 'u1' } });
    expect(normalizeStreamerbotEvent(packet('Follow', { ...base, targetUser: user }), room)).toMatchObject({ type: 'follow', user: { id: 'u1' } });
    expect(normalizeStreamerbotEvent(packet('RewardRedemption', { ...base, user, redemptionId: 'r1', userInput: 'hi', reward: { id: 'rw' } }), room))
      .toMatchObject({ type: 'reward-redemption', id: 'r1', data: { userInput: 'hi' } });
    expect(normalizeStreamerbotEvent(packet('Raid', { isTest: false, raider: user, viewers: 4 }), room))
      .toMatchObject({ type: 'raid', data: { viewers: 4 } });
    expect(normalizeStreamerbotEvent(packet('Sub', { ...base, user, messageId: 's1', subTier: '1000', durationMonths: 1 }), room))
      .toMatchObject({ type: 'subscription', id: 's1', data: { tier: '1000' } });
    expect(normalizeStreamerbotEvent(packet('Cheer', { ...base, user, messageId: 'c1', text: 'cheer100', bits: 100 }), room))
      .toMatchObject({ type: 'cheer', id: 'c1', data: { bits: 100 } });
  });
});

it('accepts only verified native Twitch artwork spans and keeps plain text on invalid spans', () => {
  const raw = packet('ChatMessage', { message: { ...message, message: 'hi Kappa',
    emotes: [{ name: 'Kappa', startIndex: 3, endIndex: 7,
      imageUrl: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' }] } });
  expect(normalizeStreamerbotEvent(raw, room)?.message?.fragments).toMatchObject([
    { type: 'text', text: 'hi ' }, { type: 'emote', text: 'Kappa', emote: { id: '25', provider: 'twitch' } },
  ]);
  raw.data.message.emotes[0].imageUrl = 'https://example.com/emoticons/v2/25/default/dark/1.0';
  expect(normalizeStreamerbotEvent(raw, room)?.message?.fragments).toEqual([{ type: 'text', text: 'hi Kappa' }]);
});

it('normalizes a documented room-scoped chat clear, never an ambiguous legacy clear', () => {
  expect(normalizeStreamerbotEvent(packet('ChatCleared', { broadcaster: { id: '42' }, isTest: false }), room))
    .toMatchObject({ type: 'system', data: { kind: 'chat-clear' } });
  expect(normalizeStreamerbotEvent(packet('ChatCleared', {}), room)).toBeNull();
});
