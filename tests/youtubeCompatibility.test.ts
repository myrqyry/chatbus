import {afterEach,describe,it,expect,vi} from 'vitest';
import {StreamerbotClient} from '@streamerbot/client';
import {connectYouTubeChat,resolveYouTubeLiveChat} from '../src/platforms/youtube/connect';
import {createStreamerbotCompatibilityServer} from '../src/platforms/streamerbot/server';
import type {ChatEvent} from '../src/types/chat';

const videoId='AbCdEfGhI12',channelId='UC1234567890123456789012',liveChatId='verified-chat';
const room={platform:'youtube' as const,channelName:'Display Channel',channelId,videoId};
const password='fixture-only';
const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200});
const video={id:videoId,snippet:{channelId,channelTitle:room.channelName},liveStreamingDetails:{activeLiveChatId:liveChatId}};
const item=(id:string,chat:string|undefined=liveChatId)=>({id,snippet:{type:'textMessageEvent',liveChatId:chat,publishedAt:'2026-12-11T12:00:00Z',displayMessage:id},authorDetails:{channelId:'viewer',displayName:'Viewer',isChatModerator:true}});
afterEach(()=>vi.unstubAllGlobals());
describe('YouTube compatibility output',()=>{
 it('verifies the official video/chat binding, never exports history or mismatched broadcast evidence',async()=>{
  let pages=0;
  vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
   const url=new URL(String(input));
   if(url.pathname.endsWith('/videos'))return response({items:[video]});
   if(url.pathname.endsWith('/liveChat/messages')){
    expect(url.searchParams.get('liveChatId')).toBe(liveChatId);
    return response(++pages===1?{nextPageToken:'page2',pollingIntervalMillis:100,items:[item('history')]}:
     {offlineAt:'2026-12-11T12:01:00Z',items:[item('wrong','other-chat'),item('missing',''),item('live'),item('live')]});
   }
   throw Error('unexpected fixture URL');
  }));
  const server=await createStreamerbotCompatibilityServer({room,password,port:0});
  const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
  const received:unknown[]=[],events:ChatEvent[]=[];
  let connection:Awaited<ReturnType<typeof connectYouTubeChat>>|undefined;
  try{
   client.on('YouTube.Message',p=>received.push(p));
   await client.connect();await vi.waitFor(()=>expect(client.authenticated).toBe(true));
   await client.subscribe({YouTube:['Message']});
   connection=await connectYouTubeChat({videoId,apiKey:'fixture',onEvent:e=>{events.push(e);server.publish(e);}});
   await vi.waitFor(()=>expect(received).toHaveLength(1));
   expect(received[0]).toMatchObject({event:{source:'YouTube',type:'Message'},data:{eventId:'live',message:'live',broadcast:{id:videoId,channelId,liveChatId},user:{id:'viewer',name:'Viewer',isModerator:true},isTest:false}});
   expect(events.find(e=>e.id==='history')?.origin).toBe('replay');
   expect(events.find(e=>e.id==='wrong')).toBeUndefined();
   const live=events.find(e=>e.id==='live')!;
   expect(live.data).toMatchObject({youtubeBroadcast:{videoId,channelId,liveChatId}});
   server.publish({...live,id:'forged',message:{...live.message!,id:'forged'},data:undefined});
   server.publish({...live,id:'wrong-video',message:{...live.message!,id:'wrong-video'},data:{youtubeBroadcast:{videoId:videoId.toLowerCase(),channelId,liveChatId}}});
   await new Promise(r=>setTimeout(r,70));
   expect(received).toHaveLength(1);
  }finally{connection?.close();await client.disconnect();await server.close();}
 });
 it('does not accept mismatched video lookup or override verified channel identity',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>response({items:[{...video,id:'abcdefghI12'}]})));
  await expect(resolveYouTubeLiveChat(videoId,{apiKey:'fixture'})).rejects.toThrow(/video/i);
  vi.stubGlobal('fetch',vi.fn(async()=>response({items:[video]})));
  await expect(connectYouTubeChat({videoId,channelId:'UC0000000000000000000000',apiKey:'fixture',onEvent:()=>{}})).rejects.toThrow(/channel/i);
 });
 it('does not certify caller-provided chat IDs or missing video response IDs',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>response({items:[{...video,id:undefined}]})));
  expect((await resolveYouTubeLiveChat(videoId,{apiKey:'fixture'})).verifiedBroadcast).toBeUndefined();
  vi.stubGlobal('fetch',vi.fn(async()=>response({offlineAt:'2026-12-11T12:01:00Z',items:[item('direct')]})));
  const events:ChatEvent[]=[];
  const connection=await connectYouTubeChat({liveChatId,videoId,channelId,apiKey:'fixture',onEvent:e=>events.push(e)});
  try{await vi.waitFor(()=>expect(events.some(e=>e.id==='direct')).toBe(true));
   expect(events.find(e=>e.id==='direct')?.data).toBeUndefined();
  }finally{connection.close();}
 });
});
