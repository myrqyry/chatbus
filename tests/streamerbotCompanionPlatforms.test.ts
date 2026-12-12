import { describe, it, expect, vi } from 'vitest';
import { createManagedCompanion } from '../src/companion/launcher';
import { resolveCompanionRoom } from '../src/companion/rooms';
import { validateCompanionStreamerbotConfig } from '../src/companion/streamerbot-config';
import { WebSocketServer, WebSocket } from 'ws';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
const kick = { platform:'kick' as const, channelName:'Example', channelId:'42', password:'fixture-only' };
const youtube = { platform:'youtube' as const, channelName:'Example Channel',
  channelId:'UC1234567890123456789012', videoId:'AbCdEfGhI12', password:'fixture-only' };

describe('configured companion platform routes', () => {
  it('uses explicit exact room routing while leaving other native rooms alone', () => {
    const kc = validateCompanionStreamerbotConfig(kick);
    const yt = validateCompanionStreamerbotConfig(youtube);
    expect(resolveCompanionRoom({platform:'kick',target:'EXAMPLE'},kc)).toMatchObject({kind:'streamerbot',platform:'kick',key:'streamerbot:kick:example'});
    expect(resolveCompanionRoom({platform:'kick',target:'other'},kc)).toMatchObject({kind:'native'});
    expect(resolveCompanionRoom({platform:'youtube',target:youtube.videoId},yt)).toMatchObject({kind:'streamerbot',platform:'youtube',key:'streamerbot:youtube:'+youtube.videoId});
    expect(resolveCompanionRoom({platform:'youtube',target:youtube.videoId.toLowerCase()},yt)).toMatchObject({kind:'native'});
    expect(resolveCompanionRoom({platform:'kick',target:'example'})).toMatchObject({kind:'native'});
  });
  it('validates platform-specific IDs and preserves the YouTube label', () => {
    expect(validateCompanionStreamerbotConfig(youtube)).toMatchObject(youtube);
    for (const value of [{...youtube,videoId:undefined},{...youtube,channelId:'42'},
      {...kick,platform:'tiktok'},{...kick,videoId:youtube.videoId},{...kick,password:''}]) {
      expect(()=>validateCompanionStreamerbotConfig(value)).toThrow();
    }
  });
  it('routes Kick and YouTube through actual companion children with per-room sharing', async () => {
    const server = new WebSocketServer({host:'127.0.0.1',port:0});
    await new Promise<void>(r=>server.once('listening',r));
    const addr=server.address();
    if(!addr||typeof addr==='string')throw Error('missing port');
    const url='ws://127.0.0.1:'+addr.port;
    const hash=(value:string)=>createHash('sha256').update(value).digest('base64');
    const subscriptions:string[]=[];
    server.on('connection',ws=>{
      const info={name:'fixture',version:'1.0.7',source:'websocketServer'};
      ws.on('message',raw=>{
        const req=JSON.parse(String(raw));
        const reply=(data:object,status='ok')=>ws.send(JSON.stringify({id:req.id,status,...data}));
        if(req.request==='Authenticate')reply({},req.authentication===hash(hash('fixture-onlysalt')+'challenge')?'ok':'error');
        else if(req.request==='GetInfo')reply({info});
        else if(req.request==='GetEvents')reply({events:{}});
        else if(req.request==='GetBroadcaster')reply({platforms:{
          kick:{broadcasterLogin:'example',broadcasterUserId:'42'},
          youtube:{broadcastUserName:youtube.channelName,broadcastUserId:youtube.channelId}
        },connected:['kick','youtube'],disconnected:[]});
        else if(req.request==='Subscribe'){subscriptions.push(...Object.keys(req.events));reply({events:req.events});}
        else reply({},'error');
      });
      ws.send(JSON.stringify({request:'Hello',info,authentication:{salt:'salt',challenge:'challenge'}}));
    });
    const dir=await mkdtemp(resolve('node_modules/.streamerbot-platforms-'));
    const entry=resolve(dir,'entry.mjs');
    try {
      await build({entryPoints:['src/companion/main.ts'],outfile:entry,bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
      for(const config of [kick,youtube]){
        const target=config.platform==='kick'?'EXAMPLE':youtube.videoId;
        expect(resolveCompanionRoom({platform:config.platform,target},validateCompanionStreamerbotConfig(config)).kind).toBe('streamerbot');
        const manager=createManagedCompanion({entry,streamerbot:{...config,url}});
        const sockets:WebSocket[]=[];
        try{
          const lease=await manager.acquire();
          const open=()=>{
            const ws=new WebSocket(lease.origin.replace('http:','ws:')+'/api/chatbus/live',{headers:{Origin:lease.origin,Authorization:'Bearer '+lease.token}});
            sockets.push(ws);
            const packets:Array<Record<string,any>>=[];
            ws.on('message',raw=>{const p=JSON.parse(String(raw));packets.push(p);if(p.type==='ready')ws.send(JSON.stringify({type:'connect',platform:config.platform,target}));});
            return {ws,packets};
          };
          const a=open(),b=open();
          await vi.waitFor(()=>expect([a,b].every(c=>c.packets.some(p=>p.state==='connected'))).toBe(true),{timeout:4000});
          expect(server.clients.size).toBe(1);
          const peer=[...server.clients][0];
          const user={id:'u1',login:'alice',name:'Alice'};
          const send=(id:string,isTest?:boolean,videoId=youtube.videoId)=>peer.send(JSON.stringify({
            timeStamp:'2026-01-02T03:04:05Z',event:{source:config.platform==='kick'?'Kick':'YouTube',type:config.platform==='kick'?'ChatMessage':'Message'},
            data:config.platform==='kick'?{user,messageId:id,text:'hi',isTest}:{user,eventId:id,message:'hi',isTest,broadcast:{channelId:youtube.channelId,id:videoId,liveChatId:'chat'}}
          }));
          if(config.platform==='youtube')send('wrong-video',false,youtube.videoId.toLowerCase());
          send('test',true);send('unknown');send('one',false);send('one',false);
          await vi.waitFor(()=>expect(b.packets.filter(p=>p.type==='event').map(p=>p.event.id)).toEqual(['one']));
          await vi.waitFor(()=>expect(a.packets.filter(p=>p.type==='event').map(p=>p.event.id)).toEqual(['one']));
          expect(a.packets.find(p=>p.type==='event')?.event).toMatchObject({platform:config.platform,origin:'live',channelId:config.channelId});
          a.ws.close();
          await vi.waitFor(()=>expect(a.ws.readyState).toBe(3));
          send('two',false);
          await vi.waitFor(()=>expect(b.packets.filter(p=>p.type==='event').map(p=>p.event.id)).toEqual(['one','two']));
          b.ws.close();
          await vi.waitFor(()=>expect(server.clients.size).toBe(0));
          await lease.release();
          expect(manager.running()).toBe(false);
        }finally{sockets.forEach(ws=>ws.terminate());await manager.close();}
      }
      expect(subscriptions).toEqual(['Kick','YouTube']);
    }finally{
      for(const peer of server.clients)peer.terminate();
      await new Promise<void>(r=>server.close(()=>r()));
      await rm(dir,{recursive:true,force:true});
    }
  },20000);
});
