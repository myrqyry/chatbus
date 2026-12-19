import { describe, expect, it } from 'vitest';
import {
  ChatTimeline,
  createTestChatEvent,
  createTestMessageEvent,
  reduceChatEvents,
  reduceChatTimeline,
  channelIdentityOf,
  messageKeyOf,
  sameChannelIdentity,
  timelineDeletionWindow,
} from '../src/index';

describe('ChatTimeline', () => {
  it('keeps deterministic timestamp order and trims the oldest entries by time', () => {
    const entries = reduceChatEvents([
      createTestMessageEvent({ messageId: 'late', timestamp: 30 }),
      createTestMessageEvent({ messageId: 'early', timestamp: 10 }),
      createTestMessageEvent({ messageId: 'middle', timestamp: 20 }),
    ], { limit: 2 });

    expect(entries.map((entry) => entry.event.message?.id)).toEqual(['middle', 'late']);
  });

  it('marks message deletions without destroying the captured event', () => {
    const timeline = new ChatTimeline();
    timeline.apply(createTestMessageEvent({
      platform: 'twitch',
      channelId: 'channel-1',
      messageId: 'message-1',
      timestamp: 10,
    }));
    timeline.apply(createTestChatEvent('message-delete', {
      id: 'delete-event',
      platform: 'twitch',
      channelId: 'channel-1',
      timestamp: 20,
      data: { messageId: 'message-1' },
    }));

    expect(timeline.snapshot()).toMatchObject([{
      deleted: true,
      event: { message: { id: 'message-1' } },
      deletion: {
        reason: 'message-delete',
        timestamp: 20,
        eventId: 'delete-event',
      },
    }]);
    expect(timeline.visibleEvents()).toEqual([]);
  });

  it('scopes timeout and ban removals by platform, channel, and target user', () => {
    const timeline = new ChatTimeline();
    timeline.applyMany([
      createTestMessageEvent({
        platform: 'twitch', channelId: 'one', messageId: 'target', userId: 'user-1', username: 'same',
      }),
      createTestMessageEvent({
        platform: 'twitch', channelId: 'one', messageId: 'other-user', userId: 'user-2', username: 'other',
      }),
      createTestMessageEvent({
        platform: 'twitch', channelId: 'two', messageId: 'other-channel', userId: 'user-1', username: 'same',
      }),
      createTestMessageEvent({
        platform: 'kick', channelId: 'one', messageId: 'other-platform', userId: 'user-1', username: 'same',
      }),
    ]);

    timeline.apply(createTestChatEvent('user-timeout', {
      platform: 'twitch',
      channelId: 'one',
      timestamp: 100,
      user: { platform: 'twitch', id: 'user-1', username: 'same' },
    }));

    const states = Object.fromEntries(timeline.snapshot().map((entry) => [entry.event.message?.id, entry.deleted]));
    expect(states).toEqual({
      target: true,
      'other-user': false,
      'other-channel': false,
      'other-platform': false,
    });

    timeline.apply(createTestChatEvent('user-ban', {
      platform: 'twitch',
      channelId: 'one',
      timestamp: 110,
      data: { targetUsername: 'other' },
    }));
    expect(timeline.visibleEvents().map((event) => event.message?.id).sort()).toEqual([
      'other-channel',
      'other-platform',
    ]);
  });

  it('applies Twitch user clears and whole-chat clears to existing message state', () => {
    const timeline = new ChatTimeline();
    timeline.applyMany([
      createTestMessageEvent({
        platform: 'twitch', channelId: 'channel-1', messageId: 'one', userId: 'user-1', timestamp: 1,
      }),
      createTestMessageEvent({
        platform: 'twitch', channelId: 'channel-1', messageId: 'two', userId: 'user-2', timestamp: 2,
      }),
      createTestChatEvent('subscription', {
        platform: 'twitch', channelId: 'channel-1', id: 'sub', timestamp: 3,
      }),
    ]);

    timeline.apply(createTestChatEvent('system', {
      platform: 'twitch',
      channelId: 'channel-1',
      timestamp: 4,
      data: { kind: 'chat-clear-user', targetUserId: 'user-1' },
    }));
    expect(timeline.snapshot().find((entry) => entry.event.message?.id === 'one')?.deletion?.reason)
      .toBe('chat-clear-user');
    expect(timeline.snapshot().find((entry) => entry.event.message?.id === 'two')?.deleted).toBe(false);

    timeline.apply(createTestChatEvent('system', {
      platform: 'twitch',
      channelId: 'channel-1',
      timestamp: 5,
      data: { kind: 'chat-clear' },
    }));

    expect(timeline.snapshot().filter((entry) => entry.event.message).every((entry) => entry.deleted)).toBe(true);
    expect(timeline.snapshot().find((entry) => entry.event.id === 'sub')?.deleted).toBe(false);
  });

  it('restores bounded state and supports channel-scoped bootstrap snapshots', () => {
    const source = new ChatTimeline({ limit: 4 });
    source.applyMany([
      createTestMessageEvent({ platform: 'twitch', channelId: 'a', messageId: 'a2', timestamp: 20 }),
      createTestMessageEvent({ platform: 'kick', channelId: 'b', messageId: 'b1', timestamp: 10 }),
      createTestMessageEvent({ platform: 'twitch', channelId: 'a', messageId: 'a1', timestamp: 15 }),
    ]);
    source.apply(createTestChatEvent('message-delete', {
      platform: 'twitch', channelId: 'a', timestamp: 25, data: { messageId: 'a1' },
    }));

    const restored = new ChatTimeline({ limit: 2 });
    restored.restore(source.snapshot());

    expect(restored.snapshot().map((entry) => entry.event.message?.id)).toEqual(['a1', 'a2']);
    expect(restored.snapshot({
      includeDeleted: false,
      platform: 'twitch',
      channelId: 'a',
    }).map((entry) => entry.event.message?.id)).toEqual(['a2']);
  });

  it('matches same-channel moderation when only one side carries channelId and preserves isolation on conflicts', () => {
    const timeline = new ChatTimeline();
    timeline.applyMany([
      createTestMessageEvent({
        platform: 'twitch', channelName: 'host', messageId: 'no-id-msg', userId: 'u1', username: 'viewer', timestamp: 1,
      }),
      createTestMessageEvent({
        platform: 'twitch', channelId: '10', channelName: 'host', messageId: 'with-id-msg', userId: 'u2', username: 'other', timestamp: 2,
      }),
      createTestMessageEvent({
        platform: 'twitch', channelId: '20', channelName: 'host', messageId: 'conflicting-id-msg', userId: 'u1', username: 'viewer', timestamp: 3,
      }),
      createTestMessageEvent({
        platform: 'twitch', channelName: 'different', messageId: 'different-name-msg', userId: 'u1', username: 'viewer', timestamp: 4,
      }),
    ]);

    // Deletion with channelId + channelName must delete a message that arrived with channelName only.
    timeline.apply(createTestChatEvent('message-delete', {
      platform: 'twitch', channelId: '10', channelName: 'HOST', timestamp: 10, data: { messageId: 'no-id-msg' },
    }));
    // Timeout with channelId + channelName must not cross into a conflicting channelId even with matching channelName.
    timeline.apply(createTestChatEvent('user-timeout', {
      platform: 'twitch', channelId: '10', channelName: 'host', timestamp: 11,
      user: { platform: 'twitch', id: 'u1', username: 'viewer' },
    }));
    // Pending deletion arriving before a name-only message must still apply.
    timeline.apply(createTestChatEvent('message-delete', {
      platform: 'twitch', channelId: '10', channelName: 'host', timestamp: 12, data: { messageId: 'late-no-id' },
    }));
    timeline.apply(createTestMessageEvent({
      platform: 'twitch', channelName: 'host', messageId: 'late-no-id', userId: 'u3', username: 'late', timestamp: 13,
    }));
    // Name-only ban must apply to message with channelId + matching channelName, but not to another channelName.
    timeline.apply(createTestChatEvent('user-ban', {
      platform: 'twitch', channelName: 'host', timestamp: 14,
      user: { platform: 'twitch', id: 'u2', username: 'other' },
    }));

    const deletedById = Object.fromEntries(timeline.snapshot().map((entry) => [entry.event.message?.id, entry.deleted]));
    expect(deletedById).toEqual({
      'no-id-msg': true,
      'with-id-msg': true,
      'late-no-id': true,
      'conflicting-id-msg': false,
      'different-name-msg': false,
    });
  });

  it('deduplicates messages symmetrically regardless of arrival order and isolates conflicting or disjoint channel scopes', () => {
    const withId = createTestMessageEvent({
      platform: 'twitch', channelId: '10', channelName: 'host', messageId: 'dup-1', timestamp: 10,
    });
    const nameOnly = createTestMessageEvent({
      platform: 'twitch', channelName: 'HOST', messageId: 'dup-1', timestamp: 10,
    });
    const conflictingId = createTestMessageEvent({
      platform: 'twitch', channelId: '20', channelName: 'host', messageId: 'dup-1', timestamp: 10,
    });
    const idOnly = createTestMessageEvent({
      platform: 'twitch', channelId: '10', messageId: 'dup-1', timestamp: 10,
    });
    const unscoped = createTestMessageEvent({
      platform: 'twitch', messageId: 'dup-1', timestamp: 10,
    });

    for (const pair of [[withId, nameOnly], [nameOnly, withId]]) {
      const reduced = reduceChatEvents(pair);
      expect(reduced).toHaveLength(1);
      expect(reduced[0]?.event).toBe(pair[0]);
    }
    for (const pair of [[withId, conflictingId], [conflictingId, withId]]) {
      expect(reduceChatEvents(pair)).toHaveLength(2);
    }
    for (const pair of [[idOnly, nameOnly], [nameOnly, idOnly], [idOnly, unscoped], [unscoped, idOnly]]) {
      expect(reduceChatEvents(pair)).toHaveLength(2);
    }
  });

  it('consumes a pending deletion so a later delivery reusing the ID is not suppressed', () => {
    const timeline = new ChatTimeline({ limit: 2 });
    timeline.apply(createTestChatEvent('message-delete', {
      id: 'del-1', platform: 'twitch', channelId: 'c1', channelName: 'host',
      timestamp: 1, data: { messageId: 'm1' },
    }));
    timeline.apply(createTestMessageEvent({
      platform: 'twitch', channelId: 'c1', channelName: 'host', messageId: 'm1', timestamp: 2,
    }));
    expect(timeline.snapshot().find((e) => e.event.message?.id === 'm1')?.deleted).toBe(true);
    timeline.apply(createTestMessageEvent({
      platform: 'twitch', channelId: 'c1', channelName: 'host', messageId: 'm2', timestamp: 3,
    }));
    timeline.apply(createTestMessageEvent({
      platform: 'twitch', channelId: 'c1', channelName: 'host', messageId: 'm3', timestamp: 4,
    }));
    expect(timeline.snapshot().map((e) => e.event.message?.id)).not.toContain('m1');
    timeline.apply(createTestMessageEvent({
      platform: 'twitch', channelId: 'c1', channelName: 'host', messageId: 'm1', timestamp: 5,
    }));
    expect(timeline.snapshot().find((e) => e.event.message?.id === 'm1')?.deleted).toBe(false);
  });

  it('prefers data.targetUserId over the event actor for timeout/ban targeting', () => {
    const timeline = new ChatTimeline();
    timeline.applyMany([
      createTestMessageEvent({ platform: 'twitch', channelId: 'c', messageId: 'mod-msg', userId: 'mod-1', username: 'mod', timestamp: 1 }),
      createTestMessageEvent({ platform: 'twitch', channelId: 'c', messageId: 'target-msg', userId: 'u-target', username: 'bad', timestamp: 2 }),
    ]);
    timeline.apply(createTestChatEvent('user-ban', {
      platform: 'twitch', channelId: 'c', timestamp: 3,
      user: { platform: 'twitch', id: 'mod-1', username: 'mod' },
      data: { targetUserId: 'u-target', targetUsername: 'bad', moderator: { id: 'mod-1', username: 'mod' } },
    }));
    const byId = Object.fromEntries(timeline.snapshot().map((e) => [e.event.message?.id, e.deleted]));
    expect(byId).toEqual({ 'mod-msg': false, 'target-msg': true });
  });
});

describe('typed channel identity and deletion windows',()=>{
 it('messageKeyOf keeps channel identity platform-scoped and id-authoritative',()=>{
  const a=createTestMessageEvent({platform:'twitch',channelId:'10',channelName:'Host',messageId:'m',timestamp:1});
  const b=createTestMessageEvent({platform:'twitch',channelName:'host',messageId:'m',timestamp:1});
  const c=createTestMessageEvent({platform:'kick',channelId:'10',channelName:'host',messageId:'m',timestamp:1});
  const ka=messageKeyOf(a)!,kb=messageKeyOf(b)!,kc=messageKeyOf(c)!;
  expect(sameChannelIdentity(ka.channel,kb.channel)).toBe(true);
  expect(sameChannelIdentity(ka.channel,kc.channel)).toBe(false);
  expect(channelIdentityOf(a)).toEqual({platform:'twitch',channelId:'10',channelName:'Host'});
 });

 it('derives bounded timeout windows and classifies late-arriving messages',()=>{
  const timeline=new ChatTimeline();
  // timeout 60s at t=1000 for user u1
  const timeout=createTestChatEvent('user-timeout',{
   platform:'twitch',channelId:'c',timestamp:1000,user:{platform:'twitch',id:'u1',username:'bad'},
   data:{durationSeconds:60},
  });
  const window=timelineDeletionWindow(timeout)!;
  expect(window).toMatchObject({reason:'user-timeout',fromMs:1000,toMs:61000});
  timeline.apply(timeout);
  // message arriving with timestamp inside the window is hidden even though it arrives later
  const inside=createTestMessageEvent({platform:'twitch',channelId:'c',messageId:'inside',userId:'u1',timestamp:2000});
  timeline.apply(inside);
  expect(timeline.snapshot().find(e=>e.event.message?.id==='inside')?.deleted).toBe(true);
  // message after the window expires stays visible
  const after=createTestMessageEvent({platform:'twitch',channelId:'c',messageId:'after',userId:'u1',timestamp:62000});
  timeline.apply(after);
  expect(timeline.snapshot().find(e=>e.event.message?.id==='after')?.deleted).toBe(false);
 });
});

describe('chat clear replay bounds', () => {
  const scope = { platform: 'twitch', channelId: 'room' } as const;
  const msg = (messageId: string, timestamp: number, userId = 'victim', username = 'victim') =>
    createTestMessageEvent({ ...scope, messageId, timestamp, userId, username });

  it.each(['chat-clear', 'chat-clear-user'])('treats %s as a cutoff, not a future suppression window', (kind) => {
    const clear = createTestChatEvent('system', {
      ...scope, id: 'clear', timestamp: 20, data: { kind, targetUserId: 'victim' },
    });
    const lateNew = msg('already-newer', 21);
    const events = [msg('existing-old', 10), lateNew, clear, msg('late-old', 19),
      msg('at-clear', 20), msg('new', 22)];
    expect(reduceChatEvents(events).map((entry) => [entry.event.id, entry.deleted])).toEqual([
      ['existing-old', true], ['late-old', true], ['at-clear', true],
      ['already-newer', false], ['new', false],
    ]);
    expect(reduceChatTimeline(reduceChatTimeline([], lateNew), clear)[0]?.deleted).toBe(false);
  });

  it.each([
    [{ targetUserId: 'victim' }, '', 'moderator', 'victim', 'victim'],
    [{ targetUsername: 'victim' }, 'mod-id', '', 'victim', 'victim'],
  ] as const)('never fills a partial target from the moderator: %j', (target, modId, modName, victimId, victimName) => {
    const timeline = new ChatTimeline();
    timeline.apply(createTestChatEvent('system', {
      ...scope, timestamp: 20, user: { platform: 'twitch', id: 'mod-id', username: 'moderator' },
      data: { kind: 'chat-clear-user', ...target },
    }));
    timeline.applyMany([
      msg('moderator-before', 19, modId, modName), msg('victim-before', 19, victimId, victimName),
      msg('moderator-after', 21, modId, modName),
    ]);
    expect(timeline.snapshot().map((entry) => [entry.event.id, entry.deleted])).toEqual([
      ['moderator-before', false], ['victim-before', true], ['moderator-after', false],
    ]);
  });
});

describe('ChatTimeline pending-state boundaries', () => {
  const scope = { platform: 'twitch', channelId: 'scope' } as const;
  const message = (messageId: string, timestamp: number) =>
    createTestMessageEvent({ ...scope, messageId, timestamp });
  const deletion = (messageId: string) => createTestChatEvent('message-delete', {
    ...scope, timestamp: 20, data: { messageId },
  });

  it('does not reserve a deletion after applying it to a present target', () => {
    const timeline = new ChatTimeline({ limit: 1 });
    timeline.applyMany([message('same-id', 10), deletion('same-id')]);
    expect(timeline.snapshot()[0]?.deleted).toBe(true);
    timeline.applyMany([message('evict', 30), message('same-id', 40)]);
    expect(timeline.visibleEvents().map(event => event.message?.id)).toEqual(['same-id']);
  });

  it('does not carry unseen deletes or clear windows through clear()', () => {
    const timeline = new ChatTimeline();
    timeline.applyMany([deletion('unseen'), createTestChatEvent('system', {
      ...scope, timestamp: 20, data: { kind: 'chat-clear' },
    })]);
    timeline.clear();
    timeline.applyMany([message('unseen', 30), message('older', 10)]);
    expect(timeline.visibleEvents().map(event => event.message?.id)).toEqual(['older', 'unseen']);
  });
});
