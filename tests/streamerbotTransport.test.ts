import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createHash } from 'node:crypto';
import type { ChatConnectionState, ChatEvent } from '../src/types/chat';
import { connectStreamerbot, TWITCH_EVENTS } from '@myrqyry/chatbus/streamerbot';

const servers: WebSocketServer[] = [];
const handles: { close(): void }[] = [];
afterEach(async () => {
  handles.splice(0).forEach(handle => handle.close());
  for (const server of servers.splice(0)) {
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('fixture condition timed out');
};
const hash = (value: string) => createHash('sha256').update(value).digest('base64');
async function fixture(broadcaster = 'example', auth = false, rejectSubscribe = false) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const peers: WebSocket[] = [];
  const requests: string[] = [];
  server.on('connection', socket => {
    peers.push(socket);
    const info = { name: 'fixture', version: '1.0.7', source: 'websocketServer' };
    socket.on('message', message => {
      const req = JSON.parse(message.toString());
      requests.push(req.request);
      const respond = (data: object, status = 'ok') =>
        socket.send(JSON.stringify({ id: req.id, status, ...data }));
      switch (req.request) {
        case 'GetInfo': respond({ info }); break;
        case 'Authenticate': respond({}, req.authentication === hash(hash('fixture-passwordsalt') + 'challenge') ? 'ok' : 'error'); break;
        case 'GetEvents': respond({ events: { twitch: [...TWITCH_EVENTS] } }); break;
        case 'GetBroadcaster': respond({ platforms: { twitch: { broadcastUser: broadcaster, broadcastUserId: 42 } }, connected: ['twitch'], disconnected: [] }); break;
        case 'Subscribe': respond({ events: req.events }, rejectSubscribe ? 'error' : 'ok'); break;
        default: respond({}, 'error');
      }
    });
    socket.send(JSON.stringify({ request: 'Hello', info,
      ...(auth ? { authentication: { salt: 'salt', challenge: 'challenge' } } : {}) }));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return { url: 'ws://127.0.0.1:' + address.port, peers, requests };
}
function send(socket: WebSocket, id: string, isTest = false) {
  socket.send(JSON.stringify({ timeStamp: '2026-01-02T03:04:05Z', event: { source: 'Twitch', type: 'ChatMessage' },
    data: { messageId: id, user: { id: 'u', login: 'alice' }, broadcaster: { id: '42', login: 'example' }, text: 'hello', isTest } }));
}

describe('Streamer.bot SDK transport over a real loopback WebSocket', () => {
  it('authenticates, verifies broadcaster, subscribes, deduplicates and reconnects', async () => {
    const { url, peers, requests } = await fixture('example', true);
    const events: ChatEvent[] = [], states: ChatConnectionState[] = [];
    const handle = connectStreamerbot({ url, channelName: 'example', password: 'fixture-password',
      onEvent: e => events.push(e), onStateChange: s => states.push(s) });
    handles.push(handle);
    await until(() => handle.state() === 'connected');
    expect(requests).toEqual(['Authenticate', 'GetEvents', 'GetBroadcaster', 'Subscribe']);
    send(peers[0], 'one'); send(peers[0], 'one'); send(peers[0], 'test', true);
    await until(() => events.length === 1);
    expect(events[0]).toMatchObject({ origin: 'live', id: 'one', channelId: '42' });
    peers[0].close();
    await until(() => peers.length === 2 && handle.state() === 'connected');
    send(peers[1], 'one'); send(peers[1], 'two');
    await until(() => events.length === 2);
    expect(events.map(e => e.id)).toEqual(['one', 'two']);
    expect(states).toContain('reconnecting');
    handle.close();
    expect(handle.state()).toBe('disconnected');
    await until(() => peers[1].readyState === 3);
  }, 12000);
  it('does not mark an unauthenticated local feed live', async () => {
    const { url, peers } = await fixture();
    const events: ChatEvent[] = [];
    const handle = connectStreamerbot({ url, channelName: 'example', onEvent: e => events.push(e) });
    handles.push(handle);
    await until(() => handle.state() === 'connected');
    send(peers[0], 'one');
    await until(() => events.length === 1);
    expect(events[0].origin).toBeUndefined();
  });
  it('fails closed for a mismatched broadcaster and rejected subscription', async () => {
    for (const [name, rejected] of [['other', false], ['example', true]] as const) {
      const { url, peers } = await fixture(name, false, rejected);
      const events: ChatEvent[] = [], errors: Error[] = [];
      const handle = connectStreamerbot({ url, channelName: 'example', onEvent: e => events.push(e),
        onError: e => errors.push(e) });
      handles.push(handle);
      await until(() => errors.length > 0);
      expect(handle.state()).not.toBe('connected');
      if (peers[0]?.readyState === 1) send(peers[0], 'one');
      handle.close();
      expect(events).toEqual([]);
    }
  });
  it('rejects plaintext non-loopback endpoints and URL credentials', () => {
    for (const url of ['ws://example.com:8080', 'ws://user:password@127.0.0.1:8080']) {
      expect(() => connectStreamerbot({ url, channelName: 'example', onEvent: () => {} })).toThrow();
    }
  });
});

describe('managed companion Streamer.bot routing', () => {
  it('shares one authenticated feed across actual child relay clients, and refuses other rooms', async () => {
    const { createManagedCompanion } = await import('../src/companion/launcher');
    const { build } = await import('esbuild');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { resolve } = await import('node:path');
    const { WebSocket } = await import('ws');
    const { url, peers, requests } = await fixture('example', true);
    const dir = await mkdtemp(resolve('node_modules/.streamerbot-companion-'));
    const entry = resolve(dir, 'entry.mjs');
    const manager = createManagedCompanion({ entry, streamerbot: {
      url, channelName: 'Example', channelId: '42', password: 'fixture-password',
    } });
    const sockets: WebSocket[] = [];
    try {
      await build({ entryPoints: ['src/companion/main.ts'], outfile: entry,
        bundle: true, platform: 'node', format: 'esm', packages: 'external', target: 'node24' });
      const lease = await manager.acquire();
      const open = (target: string) => {
        const ws = new WebSocket(lease.origin.replace('http:', 'ws:') + '/api/chatbus/live',
          { headers: { Origin: lease.origin, Authorization: 'Bearer ' + lease.token } });
        sockets.push(ws);
        const packets: Array<Record<string, any>> = [];
        ws.on('message', raw => {
          const packet = JSON.parse(String(raw));
          packets.push(packet);
          if (packet.type === 'ready') ws.send(JSON.stringify({ type: 'connect', platform: 'twitch', target }));
        });
        return { ws, packets };
      };
      const wrong = open('elsewhere');
      await until(() => wrong.packets.some(p => p.type === 'error'));
      expect(peers).toHaveLength(0);
      const a = open('example'), b = open('EXAMPLE');
      await until(() => a.packets.some(p => p.state === 'connected') && b.packets.some(p => p.state === 'connected'));
      expect(peers).toHaveLength(1);
      expect(requests.filter(r => r === 'Subscribe')).toHaveLength(1);
      expect(wrong.packets.some(p => p.type === 'event')).toBe(false);
      send(peers[0], 'one'); send(peers[0], 'one'); send(peers[0], 'test', true);
      peers[0].send(JSON.stringify({ timeStamp: '2026-01-02T03:04:05Z', event: { source: 'Twitch', type: 'ChatMessage' },
        data: { messageId: 'unlabelled', user: { id: 'u', login: 'alice' }, broadcaster: { id: '42' }, text: 'unknown' } }));
      await until(() => a.packets.some(p => p.event?.id === 'one') && b.packets.some(p => p.event?.id === 'one'));
      expect(a.packets.filter(p => p.type === 'event').map(p => p.event.id)).toEqual(['one']);
      expect(a.packets.find(p => p.type === 'event')?.event).toMatchObject({ origin: 'live', channelId: '42' });
      a.ws.close();
      await until(() => a.ws.readyState === 3);
      send(peers[0], 'two');
      await until(() => b.packets.some(p => p.event?.id === 'two'));
      expect(peers[0].readyState).toBe(1);
      expect(b.packets.filter(p => p.type === 'event').map(p => p.event.id)).toEqual(['one', 'two']);
      expect(JSON.stringify(b.packets)).not.toContain('fixture-password');
      b.ws.close();
      await until(() => peers[0].readyState === 3);
      expect(wrong.packets.some(p => p.type === 'event')).toBe(false);
      await lease.release();
      expect(manager.running()).toBe(false);
    } finally {
      sockets.forEach(ws => ws.terminate());
      await manager.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 15000);

  it('requires explicit trusted configuration and does not enable arbitrary Twitch rooms', async () => {
    const { resolveCompanionRoom } = await import('../src/companion/rooms');
    const { createManagedCompanion } = await import('../src/companion/launcher');
    expect(() => resolveCompanionRoom({ platform: 'twitch', target: 'example' })).toThrow();
    expect(() => createManagedCompanion({ entry: '/tmp/unused.mjs', streamerbot: {
      channelName: 'example', password: '', url: 'ws://127.0.0.1:8080/',
    } })).toThrow();
    expect(() => createManagedCompanion({ entry: '/tmp/unused.mjs', streamerbot: {
      channelName: 'example', password: 'fixture-password', url: 'ws://example.com/',
    } })).toThrow();
  });
});

it('exposes one configured browser-local Streamer.bot room, shares it and filters provenance', async () => {
  const { createServer } = await import('node:http');
  const { attachLocalKickRelay } = await import('../src/relay/server');
  const { getLocalChatbusRelayStatus } = await import('../src/relay/status');
  const { WebSocket } = await import('ws');
  const { url, peers } = await fixture('example', true);
  const server = createServer((req,res)=>{if(!relay.handleStatus(req,res)){res.statusCode=404;res.end();}});
  const relay = attachLocalKickRelay({server,emitInitialHistory:true,streamerbot:{channelName:'example',url,password:'fixture-password'}});
  const clients: WebSocket[] = [];
  try {
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
    const address=server.address();
    if(!address||typeof address==='string')throw Error('no address');
    const origin='http://127.0.0.1:'+address.port;
    const status=await getLocalChatbusRelayStatus((path,init)=>fetch(origin+path,init));
    expect(status).toEqual({available:true,protocol:1,platforms:['kick','twitch'],streamerbotRoom:{platform:'twitch',target:'example'}});
    expect(JSON.stringify(status)).not.toContain('fixture-password');
    const open=(target:string)=>{
      const ws=new WebSocket(origin.replace('http:','ws:')+'/api/chatbus/live',{headers:{Origin:origin}});
      clients.push(ws);
      const packets:Array<Record<string,any>>=[];
      ws.on('message',raw=>{const p=JSON.parse(String(raw));packets.push(p);if(p.type==='ready')ws.send(JSON.stringify({type:'connect',platform:'twitch',target}));});
      return {ws,packets};
    };
    const wrong=open('other');
    await until(()=>wrong.packets.some(p=>p.type==='error'));
    expect(peers).toHaveLength(0);
    const a=open('EXAMPLE'),b=open('example');
    await until(()=>[a,b].every(c=>c.packets.some(p=>p.state==='connected')));
    expect(peers).toHaveLength(1);
    send(peers[0],'one');send(peers[0],'one');send(peers[0],'test',true);
    await until(()=>[a,b].every(c=>c.packets.some(p=>p.event?.id==='one')));
    expect(b.packets.filter(p=>p.type==='event').map(p=>p.event.id)).toEqual(['one']);
    a.ws.close();
    await until(()=>a.ws.readyState===3);
    send(peers[0],'two');
    await until(()=>b.packets.some(p=>p.event?.id==='two'));
    b.ws.close();
    await until(()=>peers[0].readyState===3);
  }finally{clients.forEach(ws=>ws.terminate());relay.close();await new Promise<void>(r=>server.close(()=>r()));}
});

it('built automation pipe authenticates and forwards only minimal live command evidence', async () => {
  const {spawn}=await import('node:child_process');
  const {resolve}=await import('node:path');
  const {url,peers}=await fixture('example',true);
  const {build}=await import('esbuild');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const dir=await mkdtemp(resolve('node_modules/.streamerbot-pipe-test-'));
  const entry=resolve(dir,'pipe.mjs');
  await build({entryPoints:['src/companion/streamerbot-pipe-main.ts'],outfile:entry,bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
  const proc=spawn(process.execPath,[entry],{
    env:{...process.env,CHATBUS_COMPANION_STREAMERBOT:JSON.stringify({platform:'twitch',channelName:'example',channelId:'42',password:'fixture-password',url})},
    stdio:['pipe','pipe','pipe'],
  });
  let output='',err='';
  proc.stdout.on('data',c=>output+=String(c));proc.stderr.on('data',c=>err+=String(c));
  const exit=new Promise<void>(r=>proc.once('close',()=>r()));
  const packets=()=>output.split('\n').slice(0,-1).filter(Boolean).map(line=>JSON.parse(line));
  try{
    await until(()=>output.includes('"state":"connected"'));
    const ws=peers[0]!;
    const emit=(id:string,isTest?:boolean,channel='42')=>ws.send(JSON.stringify({timeStamp:new Date().toISOString(),event:{source:'Twitch',type:'ChatMessage'},data:{messageId:id,user:{id:'123',login:'alice'},broadcaster:{id:channel,login:'example'},text:'!hide',isTest,secret:'never-forward-this'}}));
    emit('test',true);emit('unknown');emit('wrong',false,'43');emit('one',false);emit('one',false);
    await until(()=>packets().some(p=>p.event?.id==='one'));
    const events=packets().filter(p=>p.type==='event');
    expect(events).toHaveLength(1);
    expect(events[0].event).toMatchObject({type:'message',id:'one',origin:'live',platform:'twitch',channelName:'example',user:{id:'123',platform:'twitch'},message:{id:'one',text:'!hide',user:{id:'123'}}});
    ws.send(JSON.stringify({timeStamp:new Date().toISOString(),event:{source:'Twitch',type:'ChatMessage'},data:{messageId:'ordinary',user:{id:'123',login:'alice'},broadcaster:{id:'42',login:'example'},text:'ordinary chat should stay private',isTest:false}}));
    const reward=(id:string,extra:object={},rewardExtra:object={})=>ws.send(JSON.stringify({
      timeStamp:new Date().toISOString(),event:{source:'Twitch',type:'RewardRedemption'},
      data:{redemptionId:id,user:{id:'123',login:'alice'},broadcaster:{id:'42',login:'example'},reward:{id:'rw',...rewardExtra},status:'unfulfilled',userInput:'never-forward-reward-input',isTest:false,...extra},
    }));
    reward('automatic',{}, {kind:'automatic'});
    reward('bits',{bits:10});
    reward('canceled',{status:'canceled'});
    reward('invalid-status',{status:123});
    reward('reward-ok');
    await until(()=>packets().some(p=>p.event?.id==='reward-ok'));
    expect(packets().filter(p=>p.type==='event').map(p=>p.event.id)).toEqual(['one','reward-ok']);
    expect(packets().find(p=>p.event?.id==='reward-ok').event.data).toEqual({redemptionId:'reward-ok',reward:{id:'rw'},status:'unfulfilled'});
    expect(output+err).not.toContain('ordinary chat should stay private');
    expect(output+err).not.toContain('never-forward-reward-input');
    expect(output+err).not.toContain('never-forward-this');
    expect(output+err).not.toContain('fixture-password');
    proc.stdin.end();
    await exit;
    await until(()=>ws.readyState===3);
  }finally{proc.kill();await exit;await rm(dir,{recursive:true,force:true});}
});
