import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createKickSocket,
  normalizeKickEvent,
  parseKickMessageContent,
  parseKickPusherFrame,
} from '../src/index';

class MockWebSocket {
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readonly sent: string[] = [];
  closeCount = 0;

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCount += 1;
  }

  emitOpen(): void {
    this.onopen?.({} as Event);
  }

  emitMessage(data: string): void {
    this.onmessage?.({ data } as MessageEvent<unknown>);
  }

  emitClose(): void {
    this.onclose?.({} as CloseEvent);
  }
}

describe('Kick protocol', () => {
  it('parses supported Pusher events and ignores control or malformed frames', () => {
    const frame = JSON.stringify({
      event: 'App\\Events\\ChatMessageEvent',
      data: JSON.stringify({
        id: 'message-1',
        chatroom_id: 42,
        content: 'hello',
        created_at: '2026-09-12T18:00:00Z',
        sender: { id: 7, username: 'viewer' },
      }),
    });

    expect(parseKickPusherFrame(frame)).toMatchObject({
      type: 'ChatMessage',
      data: { id: 'message-1', content: 'hello' },
    });
    expect(parseKickPusherFrame(JSON.stringify({ event: 'pusher:ping', data: '{}' }))).toBeNull();
    expect(parseKickPusherFrame(JSON.stringify({
      event: 'App\\Events\\ChatMessageEvent',
      data: JSON.stringify({ id: 'broken' }),
    }))).toBeNull();
    expect(parseKickPusherFrame(JSON.stringify({
      event: 'App\\Events\\ChannelSubscriptionEvent',
      data: JSON.stringify({ id: 99, user: { id: 8, username: 'subscriber' } }),
    }))).toMatchObject({ type: 'ChannelSubscription' });
    expect(parseKickPusherFrame(JSON.stringify({
      event: 'App\\Events\\LuckyUsersWhoGotGiftSubscriptionsEvent',
      data: JSON.stringify({ gifted_usernames: ['lucky'] }),
    }))).toMatchObject({ type: 'LuckyGiftedSubscriptions' });
  });
});

describe('Kick emotes', () => {
  it('turns native markers into display text plus native emote spans', () => {
    const parsed = parseKickMessageContent('yo [emote:37226:KEKW] wow');

    expect(parsed.text).toBe('yo KEKW wow');
    expect(parsed.nativeEmotes).toHaveLength(1);
    expect(parsed.nativeEmotes[0]).toMatchObject({
      id: '37226',
      start: 3,
      end: 6,
      provider: 'kick',
      emote: {
        id: '37226',
        code: 'KEKW',
        provider: 'kick',
        url: 'https://d2egosedh0nm8l.cloudfront.net/emotes/37226/fullsize',
      },
    });
  });
});

describe('Kick normalization', () => {
  it('normalizes messages, native emotes, badges, and replies', () => {
    const event = normalizeKickEvent({
      type: 'ChatMessage',
      data: {
        id: 'message-1',
        chatroom_id: 42,
        content: 'yo [emote:37226:KEKW]',
        created_at: '2026-09-12T18:00:00Z',
        sender: {
          id: 7,
          username: 'viewer',
          identity: {
            color: '#53fc18',
            badges: [{ type: 'subscriber', text: 'Subscriber', count: 3 }],
          },
        },
        metadata: {
          original_message: { id: 'parent-1', content: 'hey' },
        },
      },
    }, { channelName: 'example' });

    expect(event).toMatchObject({
      id: 'message-1',
      type: 'message',
      platform: 'kick',
      channelId: '42',
      channelName: 'example',
      user: {
        id: '7',
        username: 'viewer',
        roles: ['subscriber'],
        badgeRefs: [{ id: 'subscriber', provider: 'kick', version: '3' }],
      },
      message: {
        text: 'yo KEKW',
        replyToMessageId: 'parent-1',
      },
    });
    expect(event?.message?.fragments[1]).toMatchObject({
      type: 'emote',
      text: 'KEKW',
      emote: { id: '37226', provider: 'kick' },
    });
  });

  it('keeps Kick host/poll/pin semantics as system events instead of calling them raids', () => {
    expect(normalizeKickEvent({
      type: 'StreamHost',
      data: { host_username: 'hoster', number_viewers: 12 },
    }, { now: () => 123 })).toMatchObject({
      type: 'system',
      timestamp: 123,
      data: { kind: 'host', host_username: 'hoster', number_viewers: 12 },
    });
  });

  it('normalizes channel-level subscription events used outside the chatroom feed', () => {
    expect(normalizeKickEvent({
      type: 'ChannelSubscription',
      data: { id: 99, user: { id: 8, username: 'subscriber' } },
    })).toMatchObject({
      id: '99',
      type: 'subscription',
      user: { id: '8', username: 'subscriber' },
      data: { kind: 'channel-subscription' },
    });
    expect(normalizeKickEvent({
      type: 'LuckyGiftedSubscriptions',
      data: { id: 'gift-1', gifter_username: 'gifter', gifted_usernames: ['lucky'] },
    })).toMatchObject({
      id: 'gift-1',
      type: 'gift-subscription',
      user: { username: 'gifter' },
      data: { kind: 'lucky-gift-subscriptions', giftedUsernames: ['lucky'] },
    });
  });
});

describe('Kick socket lifecycle', () => {
  const endpoint='wss://realtime.us-east-1.platform.kick.com/connection/websocket';
  let fetcher:ReturnType<typeof vi.fn>;

  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    fetcher=vi.fn(async(input:string|URL|Request)=>{
      const url=String(input);
      if(url.endsWith('/api/v1/realtime/auth/connection')){
        return new Response(JSON.stringify({data:{token:'guest-token'}}),{
          status:200,headers:{'content-type':'application/json'},
        });
      }
      if(url.includes('/api/v1/realtime/')){
        return new Response(JSON.stringify({data:{mode:'websocket',connections:[
          {provider:'centrifugo',credentials:{url:endpoint}},
        ]}}),{status:200,headers:{'content-type':'application/json'}});
      }
      throw new Error('unexpected fetch '+url);
    });
    vi.stubGlobal('fetch',fetcher);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses a host-supplied negotiation base for initial and refresh requests',async()=>{
    const base='/api/kick-realtime';
    fetcher.mockImplementation(async(input:string|URL|Request)=>{
      const url=String(input);
      if(!url.startsWith(base+'/'))throw Error('Unexpected URL '+url);
      return new Response(JSON.stringify(url.endsWith('/auth/connection')
        ? {data:{token:'guest-token'}}
        : {data:{connections:[{provider:'centrifugo',credentials:{url:endpoint}}]}}),{status:200});
    });
    const handle=createKickSocket(42,{channelId:'99',realtimeBaseUrl:base+'/'});
    try{
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
      const ws=MockWebSocket.instances[0]!;
      expect(ws.url).toBe(endpoint);
      ws.emitOpen();
      const connect=JSON.parse(ws.sent[0]!);
      ws.emitMessage(JSON.stringify({id:connect.id,connect:{expires:true,ttl:20,ping:25}}));
      for(const frame of ws.sent.slice(1).map(entry=>JSON.parse(entry)))ws.emitMessage(JSON.stringify({id:frame.id,subscribe:{}}));
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetcher.mock.calls.map(args=>String(args[0]))).toEqual([
        base+'/connection',base+'/channels/99/chat/connection',base+'/auth/connection',base+'/auth/connection',
      ]);
      expect(JSON.parse(ws.sent.at(-1)!)).toMatchObject({refresh:{token:'guest-token'}});
    }finally{handle.close();}
  });

  it('negotiates Centrifugo, authenticates, subscribes all current Kick chat feeds, and only then reports connected', async () => {
    const states:string[]=[];
    const handle=createKickSocket(42,{channelId:'99',additionalChannels:[' fixture-extra ','chatroom_42','fixture-extra',''],onStateChange:s=>states.push(s)});

    await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
    expect(fetcher).toHaveBeenCalledWith(
      'https://web.kick.com/api/v1/realtime/connection',
      expect.objectContaining({method:'POST'}),
    );
    expect(fetcher).toHaveBeenCalledWith(
      'https://web.kick.com/api/v1/realtime/channels/99/chat/connection',
      expect.objectContaining({method:'POST'}),
    );
    expect(fetcher).toHaveBeenCalledWith(
      'https://web.kick.com/api/v1/realtime/auth/connection',
      expect.objectContaining({method:'POST'}),
    );

    const ws=MockWebSocket.instances[0];
    expect(ws.url).toBe(endpoint);
    ws.emitOpen();
    const connect=JSON.parse(ws.sent[0]!);
    expect(connect).toMatchObject({connect:{token:'guest-token',name:'js'}});
    expect(states.at(-1)).toBe('connecting');

    ws.emitMessage(JSON.stringify({id:connect.id,connect:{expires:true,ttl:2700,ping:25}}));
    const subscriptions=ws.sent.slice(1).map(entry=>JSON.parse(entry));
    expect(subscriptions.map(frame=>frame.subscribe?.channel)).toEqual([
      'channel_99','channel.99','chatroom_42','chatrooms.42','chatrooms.42.v2','fixture-extra',
    ]);
    expect(states.at(-1)).toBe('connecting');

    for(const frame of subscriptions){
      ws.emitMessage(JSON.stringify({id:frame.id,subscribe:{recoverable:false}}));
    }
    expect(states.at(-1)).toBe('connected');
    handle.close();
  });

  it('handles bundled control frames and closes on an invalid refresh response',async()=>{
    const handle=createKickSocket(42,{channelId:'99'});
    try{
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
      const ws=MockWebSocket.instances[0]!;ws.emitOpen();
      const connect=JSON.parse(ws.sent[0]!);
      ws.emitMessage(JSON.stringify({id:connect.id,connect:{expires:true,ttl:20,ping:25}})+'\n{}');
      expect(ws.sent.at(-1)).toBe('{}');
      for(const frame of ws.sent.slice(1,-1).map(row=>JSON.parse(row)))ws.emitMessage(JSON.stringify({id:frame.id,subscribe:{}}));
      await vi.advanceTimersByTimeAsync(5000);
      const refresh=JSON.parse(ws.sent.at(-1)!);
      expect(refresh.refresh).toBeDefined();
      ws.emitMessage(JSON.stringify({id:refresh.id}));
      expect(ws.closeCount).toBe(1);
    }finally{handle.close();}
  });

  it('reports socket close once per transport and on explicit shutdown',async()=>{
    const onClose=vi.fn();
    const handle=createKickSocket(42,{appKey:'fixture',onClose});
    try{
      const ws=MockWebSocket.instances[0]!;
      ws.emitClose();
      expect(onClose).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(2));
      handle.close();handle.close();
      expect(onClose).toHaveBeenCalledTimes(2);
    }finally{handle.close();}
  });

  it('unwraps Centrifugo publications into the existing Kick event envelope and answers server pings', async()=>{
    const frames:string[]=[];
    const handle=createKickSocket(42,{channelId:'99',onMessage:value=>frames.push(value)});
    await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
    const ws=MockWebSocket.instances[0];
    ws.emitOpen();
    const connect=JSON.parse(ws.sent[0]!);
    ws.emitMessage(JSON.stringify({id:connect.id,connect:{ping:25}}));
    const subscriptions=ws.sent.slice(1).map(entry=>JSON.parse(entry));
    for(const frame of subscriptions)ws.emitMessage(JSON.stringify({id:frame.id,subscribe:{}}));

    ws.emitMessage('{}');
    expect(ws.sent.at(-1)).toBe('{}');

    const data={
      id:'message-1',chatroom_id:42,content:'hello',
      created_at:'2026-10-27T20:00:00Z',sender:{id:7,username:'viewer'},
    };
    ws.emitMessage(JSON.stringify({push:{channel:'chatrooms.42.v2',pub:{data:{
      event:'App\\Events\\ChatMessageEvent',data:JSON.stringify(data),
    }}}}));
    expect(frames).toHaveLength(1);
    expect(parseKickPusherFrame(frames[0]!)).toMatchObject({
      type:'ChatMessage',data:{id:'message-1',content:'hello'},
    });
    handle.close();
  });

  it('refreshes public Pusher metadata on reconnect without negotiating from the browser', async()=>{
    const resolvePublicPusher=vi.fn().mockResolvedValueOnce({appKey:'publickey1',cluster:'us2'}).mockResolvedValueOnce({appKey:'publickey2',cluster:'eu'});
    const handle=createKickSocket(42,{channelId:'99',resolvePublicPusher,additionalChannels:['fixture-extra','fixture-extra']});
    try{
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
      expect(MockWebSocket.instances[0]!.url).toContain('ws-us2.pusher.com/app/publickey1');
      MockWebSocket.instances[0]!.emitMessage(JSON.stringify({event:'pusher:connection_established',data:'{}'}));
      expect(MockWebSocket.instances[0]!.sent.map(row=>JSON.parse(row).data.channel).filter(c=>c==='fixture-extra')).toHaveLength(1);
      MockWebSocket.instances[0]!.emitClose();
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(2));
      expect(MockWebSocket.instances[1]!.url).toContain('ws-eu.pusher.com/app/publickey2');
      expect(resolvePublicPusher).toHaveBeenCalledTimes(2);
      expect(fetcher).not.toHaveBeenCalled();
    }finally{handle.close();}
  });

  it('uses a dynamically negotiated Pusher endpoint as fallback instead of a retired hard-coded app key', async()=>{
    fetcher.mockImplementation(async(input:string|URL|Request)=>{
      const url=String(input);
      if(url.includes('/api/v1/realtime/')){
        return new Response(JSON.stringify({data:{mode:'websocket',connections:[
          {provider:'pusher',credentials:{app_key:'freshkey123',cluster:'us2'}},
        ]}}),{status:200,headers:{'content-type':'application/json'}});
      }
      throw new Error('unexpected fetch '+url);
    });
    const handle=createKickSocket(42,{channelId:'99'});
    await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
    expect(MockWebSocket.instances[0]!.url).toContain('ws-us2.pusher.com/app/freshkey123');
    expect(MockWebSocket.instances[0]!.url).not.toContain('32cbd69e4b950bf97679');
    handle.close();
  });
  it('reconnects if subscription acknowledgements never finish despite ongoing heartbeats',async()=>{
    const states:string[]=[],errors:Error[]=[];
    const handle=createKickSocket(42,{appKey:'fixture',channelId:'99',onStateChange:s=>states.push(s),onError:e=>errors.push(e)});
    try{
      const ws=MockWebSocket.instances[0]!;
      ws.emitMessage(JSON.stringify({event:'pusher:connection_established',data:'{}'}));
      ws.emitMessage(JSON.stringify({event:'pusher_internal:subscription_succeeded',channel:'chatrooms.42.v2'}));
      for(let n=0;n<3;n++){await vi.advanceTimersByTimeAsync(5000);ws.emitMessage(JSON.stringify({event:'pusher:ping'}));}
      expect(ws.closeCount).toBe(1);
      expect(states).not.toContain('connected');
      expect(errors.some(e=>e.message.includes('handshake'))).toBe(true);
      ws.emitClose();await vi.advanceTimersByTimeAsync(1000);
      expect(MockWebSocket.instances).toHaveLength(2);
      const next=MockWebSocket.instances[1]!;
      next.emitMessage(JSON.stringify({event:'pusher:connection_established',data:'{}'}));
      for(const row of next.sent.map(s=>JSON.parse(s)))next.emitMessage(JSON.stringify({event:'pusher_internal:subscription_succeeded',channel:row.data.channel}));
      expect(states.at(-1)).toBe('connected');
      // Duplicate or foreign acknowledgements do not signal a new connection.
      const count=states.length;
      next.emitMessage(JSON.stringify({event:'pusher_internal:subscription_succeeded',channel:'unrequested'}));
      expect(states).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(15000);expect(next.closeCount).toBe(0);
    }finally{handle.close();}
  });
  it('retries an explicitly rejected Centrifugo subscription rather than waiting for heartbeats forever',async()=>{
    const handle=createKickSocket(42,{channelId:'99'});
    try{
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(1));
      const ws=MockWebSocket.instances[0]!;ws.emitOpen();
      const connect=JSON.parse(ws.sent[0]!);
      ws.emitMessage(JSON.stringify({id:connect.id,connect:{ping:25}}));
      const sub=JSON.parse(ws.sent[1]!);
      ws.emitMessage(JSON.stringify({id:sub.id,error:{code:103}}));
      expect(ws.closeCount).toBe(1);
      ws.emitClose();await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(()=>expect(MockWebSocket.instances).toHaveLength(2));
    }finally{handle.close();}
  });

});
