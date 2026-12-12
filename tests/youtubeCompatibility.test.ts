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
   expect(received[0]).toMatchObject({event:{source:'YouTube',type:'Message'},data:{eventId:'live',messageId:'live',message:'live',broadcast:{id:videoId,channelId,liveChatId},user:{id:'viewer',name:'Viewer',isModerator:true},isTest:false}});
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

it('projects verified YouTube paid events, membership and moderation without invented fields',async()=>{
 const row=(id:string,type:string,details:object)=>({...item(id),snippet:{...item(id).snippet,type,...details}});
 const paid={amountMicros:'1250000',currency:'USD',amountDisplayString:'$1.25',tier:2};
 const target={channelId:'target',displayName:'Target'};
 const items=[
  row('super','superChatEvent',{superChatDetails:{...paid,userComment:'thanks'}}),
  row('sticker','superStickerEvent',{superStickerDetails:{...paid,superStickerMetadata:{stickerId:'s1',altText:'Hi',language:'en'}}}),
  row('member','newSponsorEvent',{newSponsorDetails:{memberLevelName:'Gold',isUpgrade:false}}),
  row('milestone','memberMilestoneChatEvent',{memberMilestoneChatDetails:{memberLevelName:'Gold',memberMonth:12,userComment:'year!'}}),
  row('ban','userBannedEvent',{userBannedDetails:{banType:'permanent',bannedUserDetails:target}}),
  row('timeout','userBannedEvent',{userBannedDetails:{banType:'temporary',banDurationSeconds:'300',bannedUserDetails:target}}),
  row('bad-amount','superChatEvent',{superChatDetails:{...paid,amountMicros:'9007199254740993'}}),
  row('bad-ban','userBannedEvent',{userBannedDetails:{banType:'unknown',bannedUserDetails:target}}),
  row('bad-timeout','userBannedEvent',{userBannedDetails:{banType:'temporary',banDurationSeconds:'0',bannedUserDetails:target}}),
  row('jewels','giftEvent',{giftEventDetails:{giftMetadata:{jewelsAmount:10}}}),
 ];
 let pages=0;
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  const url=new URL(String(input));
  if(url.pathname.endsWith('/videos'))return response({items:[video]});
  return response(++pages===1?{nextPageToken:'next',pollingIntervalMillis:100,items:[row('history','superChatEvent',{superChatDetails:paid})]}:{items,offlineAt:'2026-12-11T12:01:00Z'});
 }));
 const server=await createStreamerbotCompatibilityServer({room,password,port:0});
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
 const received:any[]=[];
 let connection:Awaited<ReturnType<typeof connectYouTubeChat>>|undefined;
 try{
  const types=['SuperChat','SuperSticker','NewSponsor','MemberMileStone','UserBanned','UserTimedout'] as const;
  for(const type of types)client.on('YouTube.'+type as any,p=>received.push(p));
  await client.connect();await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  await client.request({request:"Subscribe",events:{YouTube:[...types]}});
  connection=await connectYouTubeChat({videoId,apiKey:'fixture',onEvent:e=>server.publish(e)});
  await vi.waitFor(()=>expect(received.map(p=>p.event.type)).toEqual(types));
  expect(received[0].data).toMatchObject({eventId:'super',microAmount:1250000,decimalAmount:1.25,currencyCode:'USD',message:'thanks',tier:2});
  expect(received[1].data).toMatchObject({sticker:{id:'s1',alternativeText:'Hi',language:'en'}});
  expect(received[1].data.sticker.imageUrl).toBeUndefined();
  expect(received[2].data).toMatchObject({levelName:'Gold',isUpgrade:false});
  expect(received[3].data).toMatchObject({levelName:'Gold',months:12,message:'year!'});
  expect(received[4].data).toMatchObject({targetUser:{id:'target'},moderator:{id:'viewer'}});
  expect(received[5].data).toMatchObject({duration:300,targetUser:{id:'target'}});
  for(const p of received)expect(p.data.broadcast).toEqual({id:videoId,channelId,liveChatId});
 }finally{connection?.close();await client.disconnect();await server.close();}
});

it('exports membership purchases and receipt identities separately; retains same-ID deletion evidence',async()=>{
 const row=(id:string,type:string,details:object)=>({...item(id),snippet:{...item(id).snippet,type,...details}});
 const gifterChannelId='UCabcdefghijklmnopqrstuv';
 const gift=row('purchase','membershipGiftingEvent',{membershipGiftingDetails:{giftMembershipsCount:5,giftMembershipsLevelName:'Gold'}});
 const receipt=row('receipt','giftMembershipReceivedEvent',{giftMembershipReceivedDetails:{memberLevelName:'Gold',gifterChannelId,associatedMembershipGiftingMessageId:'purchase'}});
 const tombstone={id:'original',snippet:{type:'tombstone',liveChatId,publishedAt:'2026-12-11T12:00:00Z',authorChannelId:'viewer'}};
 let pages=0;
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
  if(new URL(String(input)).pathname.endsWith('/videos'))return response({items:[video]});
  return response(++pages===1?{nextPageToken:'next',pollingIntervalMillis:100,items:[item('original'),gift]}:
    {offlineAt:'2026-12-11T12:01:00Z',items:[row('purchase2','membershipGiftingEvent',{membershipGiftingDetails:{giftMembershipsCount:5,giftMembershipsLevelName:'Gold'}}),receipt,receipt,gift,tombstone,tombstone,item('original'),row('invalid','membershipGiftingEvent',{membershipGiftingDetails:{giftMembershipsCount:0}})]});
 }));
 const server=await createStreamerbotCompatibilityServer({room,password,port:0});
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
 const received:any[]=[],events:ChatEvent[]=[];
 let connection:Awaited<ReturnType<typeof connectYouTubeChat>>|undefined;
 try{
  client.on('YouTube.MembershipGift',p=>received.push(p));
  client.on('YouTube.GiftMembershipReceived',p=>received.push(p));
  await client.connect();await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  await client.subscribe({YouTube:['MembershipGift','GiftMembershipReceived']});
  connection=await connectYouTubeChat({videoId,apiKey:'fixture',onEvent:e=>{events.push(e);server.publish(e);}});
  await vi.waitFor(()=>expect(received.map(p=>p.event.type)).toEqual(['MembershipGift','GiftMembershipReceived']));
  expect(received[0].data).toMatchObject({eventId:'purchase2',count:5,tier:'Gold'});
  expect(received[1].data).toMatchObject({eventId:'receipt',tier:'Gold',gifter:{id:gifterChannelId,type:'youtube'},user:{id:'viewer'}});
  expect(received[1].data.gifter.name).toBeUndefined();
  expect(received[1].data.gifter.isSponsor).toBeUndefined();
  expect(events.filter(e=>e.id==='original').map(e=>[e.type,e.origin])).toEqual([['message','replay'],['message-delete','live']]);
  expect(events.find(e=>e.type==='message-delete')?.data).toMatchObject({messageId:'original',youtubeBroadcast:{videoId,channelId,liveChatId}});
 }finally{connection?.close();await client.disconnect();await server.close();}
});
