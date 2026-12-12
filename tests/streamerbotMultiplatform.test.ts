import { describe, expect, it } from 'vitest';
import { normalizeStreamerbotEvent } from '@myrqyry/chatbus/streamerbot';
const packet = (source: string, type: string, data: unknown) =>
  ({ event: { source, type }, data, timeStamp: '2026-01-02T03:04:05Z' });
const kick = { platform: 'kick' as const, channelName: 'example', channelId: '42' };
const youtube = { platform: 'youtube' as const, channelName: 'Example Channel',
  channelId: 'UC1234567890123456789012', videoId: 'AbCdEfGhI12' };
const broadcast = { channelId: youtube.channelId, id: youtube.videoId, liveChatId: 'live-chat' };
const user = { id: 'u1', login: 'alice', name: 'Alice' };

describe('documented Streamer.bot platform payloads', () => {
  it('normalizes Kick chat and exact reply identity without inventing numeric roles', () => {
    const data = { user: { ...user, isSubscribed: true, role: 4 }, text: 'hello', messageId: 'm1',
      isReply: true, reply: { messageId: 'parent', content: 'before', sender: user }, isTest: false };
    expect(normalizeStreamerbotEvent(packet('Kick', 'ChatMessage', data), kick)).toMatchObject({
      platform: 'kick', channelId: '42', type: 'message', id: 'm1', message: {
        text: 'hello', replyToMessageId: 'parent', user: { id: 'u1', roles: ['subscriber'] },
        reply: { parentMessageId: 'parent', parentMessageBody: 'before' } } });
    expect(normalizeStreamerbotEvent(packet('Kick', 'ChatMessage', {...data, isAnonymous:true}), kick)).toBeNull();
    expect(normalizeStreamerbotEvent(packet('Kick', 'ChatMessage', data), youtube)).toBeNull();
  });
  it('maps Kick follows and subscriptions without fabricating event IDs or test status', () => {
    expect(normalizeStreamerbotEvent(packet('Kick', 'Follow', { user }), kick)).toMatchObject({ type: 'follow' });
    const sub = normalizeStreamerbotEvent(packet('Kick', 'Subscription', { user, duration: 1, isTest: true }), kick);
    expect(sub).toMatchObject({ type: 'subscription', origin: 'test' });
    expect(sub?.id).toBeUndefined();
    expect(normalizeStreamerbotEvent(packet('Kick', 'UserBanned', {user}), kick)).toBeNull();
  });
  it('isolates case-sensitive YouTube broadcasts and channel identities', () => {
    const data = { broadcast, user: {...user, isOwner: true, isSponsor: true }, eventId: 'yt-1', message: 'hi',
      meta: { FirstMessage: true }, isTest: false };
    expect(normalizeStreamerbotEvent(packet('YouTube', 'Message', data), youtube)).toMatchObject({
      platform: 'youtube', channelId: youtube.channelId, type: 'message', id: 'yt-1',
      message: { text: 'hi', traits: { firstMessage: true }, user: {roles: ['owner', 'member']} } });
    for (const b of [{...broadcast,id:'abcdefghI12'}, {...broadcast,channelId:'other'}, null]) {
      expect(normalizeStreamerbotEvent(packet('YouTube', 'Message', {...data,broadcast:b}), youtube)).toBeNull();
    }
  });
  it('preserves YouTube monetary micros and moderation target, not actor guesses', () => {
    const base = { broadcast, eventId: 'paid-1', user, isTest: false };
    expect(normalizeStreamerbotEvent(packet('YouTube', 'SuperChat', {...base, message:'nice', microAmount:4200000,
      currencyCode:'USD', amount:'$4.20', tier:2}), youtube)).toMatchObject({
      type:'donation', data:{ kind:'super-chat', amountMicros:'4200000', currency:'USD', amountDisplayString:'$4.20' } });
    expect(normalizeStreamerbotEvent(packet('YouTube','UserBanned',{...base,targetUser:user}),youtube)).toMatchObject({
      type:'user-ban', user:{id:'u1'},data:{targetUserId:'u1'} });
    expect(normalizeStreamerbotEvent(packet('YouTube','UserBanned',base),youtube)).toBeNull();
    expect(normalizeStreamerbotEvent(packet('YouTube','MessageDeleted',base),youtube)).toBeNull();
  });
});

describe('multiplatform SDK transport', () => {
  it('subscribes only to the selected source and fences Kick broadcaster changes', async () => {
    const { connectStreamerbot, KICK_EVENTS, YOUTUBE_EVENTS } = await import('@myrqyry/chatbus/streamerbot');
    const { WebSocketServer } = await import('ws');
    const { createHash } = await import('node:crypto');
    const hash = (value: string) => createHash('sha256').update(value).digest('base64');
    const { vi } = await import('vitest');
    for (const platform of ['kick','youtube'] as const) {
      const source = platform === 'kick' ? 'Kick' : 'YouTube';
      const server = new WebSocketServer({ host:'127.0.0.1', port:0 });
      await new Promise<void>(r => server.once('listening', r));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw Error('missing port');
      const subscriptions: unknown[] = [];
      server.on('connection', ws => {
        const info = { name:'fixture', version:'1.0.7', source:'websocketServer' };
        ws.on('message', raw => {
          const req = JSON.parse(String(raw));
          const reply = (data: object, status = 'ok') => ws.send(JSON.stringify({ id:req.id,status,...data }));
          if (req.request === 'Authenticate') reply({}, req.authentication === hash(hash('test-passwordsalt')+'challenge') ? 'ok' : 'error');
          else if (req.request === 'GetInfo') reply({info});
          else if (req.request === 'GetEvents') reply({events:{kick:[...KICK_EVENTS,'BroadcasterAuthenticated','BroadcasterChatDisconnected'],youTube:[...YOUTUBE_EVENTS]}});
          else if (req.request === 'GetBroadcaster') reply({platforms:{
            kick:{broadcasterLogin:'example',broadcasterUserId:'42'},
            youtube:{broadcastUserName:'Example Channel',broadcastUserId:youtube.channelId}
          },connected:['kick','youtube'],disconnected:[]});
          else if (req.request === 'Subscribe') { subscriptions.push(req.events); reply({events:req.events}); }
          else reply({},'error');
        });
        ws.send(JSON.stringify({request:'Hello',info,authentication:{salt:'salt',challenge:'challenge'}}));
      });
      const events: unknown[] = [];
      const handle = connectStreamerbot({ ...(platform === 'kick' ? kick : youtube),
        password:'test-password',url:'ws://127.0.0.1:'+addr.port,onEvent:e=>events.push(e) });
      try {
        await vi.waitFor(()=>expect(handle.state()).toBe('connected'),{timeout:4000});
        expect(subscriptions).toHaveLength(1);
        expect(Object.keys(subscriptions[0] as object)).toEqual([source]);
        const ws = [...server.clients][0];
        ws.send(JSON.stringify(packet('Twitch','ChatMessage',{message:{msgId:'wrong'}})));
        if (platform === 'kick') {
          ws.send(JSON.stringify(packet('Kick','ChatMessage',{user,messageId:'one',text:'hi',isTest:false})));
          await vi.waitFor(()=>expect(events).toHaveLength(1));
          expect(events[0]).toMatchObject({platform,origin:'live',id:'one'});
          ws.send(JSON.stringify(packet('Kick','BroadcasterAuthenticated',{})));
          ws.send(JSON.stringify(packet('Kick','ChatMessage',{user,messageId:'after',text:'hi',isTest:false})));
          await vi.waitFor(()=>expect(handle.state()).toBe('error'));
          expect(events).toHaveLength(1);
        } else {
          ws.send(JSON.stringify(packet('YouTube','Message',{broadcast:{...broadcast,id:'wrong'},user,eventId:'wrong',message:'wrong',isTest:false})));
          ws.send(JSON.stringify(packet('YouTube','Message',{broadcast,user,eventId:'one',message:'hi',isTest:false})));
          await vi.waitFor(()=>expect(events).toHaveLength(1));
          expect(events[0]).toMatchObject({platform,origin:'live',id:'one'});
        }
      } finally {
        handle.close();
        for(const peer of server.clients) peer.terminate();
        await new Promise<void>(r=>server.close(()=>r()));
      }
    }
  },12000);
  it('requires exact channel and broadcast IDs for YouTube', async () => {
    const { connectStreamerbot } = await import('@myrqyry/chatbus/streamerbot');
    expect(()=>connectStreamerbot({platform:'youtube',channelName:'Example',onEvent:()=>{}})).toThrow();
    expect(()=>connectStreamerbot({platform:'youtube',channelName:'Example',channelId:youtube.channelId,videoId:'wrong',onEvent:()=>{}})).toThrow();
  });
});

it('preserves gift recipients, YouTube timeout duration, and membership upgrades', () => {
  const recipient = { id:'u2', login:'bob', name:'Bob' };
  expect(normalizeStreamerbotEvent(packet('Kick','GiftSubscription',{user,recipient,isTest:false}),kick))
    .toMatchObject({type:'gift-subscription',data:{recipientUserId:'u2',recipientUsername:'bob'}});
  expect(normalizeStreamerbotEvent(packet('Kick','GiftSubscription',{user,isTest:false}),kick)).toBeNull();
  const base = {broadcast,eventId:'event-1',isTest:false};
  expect(normalizeStreamerbotEvent(packet('YouTube','UserTimedout',{...base,targetUser:user,duration:30}),youtube))
    .toMatchObject({type:'user-timeout',user:{id:'u1'},data:{durationSeconds:30}});
  expect(normalizeStreamerbotEvent(packet('YouTube','UserTimedout',{...base,targetUser:user,duration:-1}),youtube)).toBeNull();
  expect(normalizeStreamerbotEvent(packet('YouTube','NewSponsor',{...base,user,levelName:'Gold',isUpgrade:true}),youtube))
    .toMatchObject({type:'subscription',data:{memberLevelName:'Gold',isUpgrade:true}});
});
