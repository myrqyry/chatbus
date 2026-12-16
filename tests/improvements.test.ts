import { describe, expect, it } from 'vitest';
import {
  createGenerationClock,
  createTestChatEvent,
  createTestMessageEvent,
  toSocialSignal,
  asRecord,
  channelIdentityOf,
  sameChannelIdentity,
  messageKeyOf,
} from '../src/index';

describe('GenerationClock', () => {
  it('tracks independent scopes and invalidates only bumped tokens', () => {
    const clock = createGenerationClock();
    expect(clock.current('a')).toBe(0);
    expect(clock.current('b')).toBe(0);
    const a0 = clock.current('a');
    const b0 = clock.current('b');
    expect(clock.bump('a')).toBe(1);
    expect(clock.isCurrent('a', a0)).toBe(false);
    expect(clock.isCurrent('a', 1)).toBe(true);
    expect(clock.isCurrent('b', b0)).toBe(true);
    clock.bump('b');
    expect(clock.isCurrent('b', b0)).toBe(false);
  });
});

describe('declarative social projection helpers remain wire-identical', () => {
  it('projects bounded text/count fields from untrusted data', () => {
    const signal = toSocialSignal({
      type: 'stream-online', platform: 'twitch', timestamp: 10,
      data: { streamId: 'stream-1', title: 'Live!', startedAt: 'not-a-date', extra: 'secret' },
    });
    expect(signal.stream).toEqual({ live: true, id: 'stream-1', title: 'Live!' });
    expect(JSON.stringify(signal)).not.toContain('secret');
  });

  it('keeps shoutout, kick gift, and pin projections intact', () => {
    expect(toSocialSignal({
      type: 'shoutout', platform: 'kick', timestamp: 10, channelId: 'c',
      data: { direction: 'sent', otherId: 'o1', otherName: 'Other', displayName: 'Disp' },
    }).shoutout).toEqual({ direction: 'sent', channelId: 'o1', channelName: 'Other', displayName: 'Disp' });
    expect(toSocialSignal({
      type: 'donation', platform: 'kick', timestamp: 10,
      data: { kickGift: { amount: 5, name: 'Gift', type: 'tier', tier: '1', quote: 'q', pinnedSeconds: 3 } },
    }).kickGift).toEqual({ amount: 5, name: 'Gift', type: 'tier', tier: '1', quote: 'q', pinnedSeconds: 3 });
    expect(toSocialSignal({
      type: 'message-pin', platform: 'kick', timestamp: 10,
      data: { messageId: 'm1', text: 't', username: 'u', pinnedBy: 'mod', expiresAtMs: 20 },
    }).pin).toEqual({ phase: 'set', messageId: 'm1', text: 't', username: 'u', pinnedBy: 'mod', expiresAtMs: 20 });
  });
});

describe('shared record guard', () => {
  it('returns null for arrays/primitives and the object otherwise', () => {
    expect(asRecord(null)).toBeNull();
    expect(asRecord([])).toBeNull();
    expect(asRecord('x')).toBeNull();
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('typed channel identity reuse', () => {
  it('matches a timeline snapshot filter consistently with event identity', () => {
    const a = createTestMessageEvent({ platform: 'twitch', channelId: '10', channelName: 'Host', messageId: 'm', timestamp: 1 });
    expect(channelIdentityOf(a)).toEqual({ platform: 'twitch', channelId: '10', channelName: 'Host' });
    expect(messageKeyOf(a)).toMatchObject({ platform: 'twitch', messageId: 'm' });
    expect(sameChannelIdentity(channelIdentityOf(a), channelIdentityOf(createTestChatEvent('message', {
      platform: 'twitch', channelName: 'host', timestamp: 2,
    })))).toBe(true);
  });
});
