import { describe, it, expect, vi } from 'vitest';
import { StreamerbotClient } from '@streamerbot/client';
import { WebSocket } from 'ws';
import { createHash } from 'node:crypto';
import { createStreamerbotCompatibilityServer } from '../src/platforms/streamerbot/server';
import type { ChatEvent } from '../src/types/chat';

const room = { channelName:'example', channelId:'42' };
const password = 'fixture-password';
const user = { platform:'twitch' as const, id:'123', username:'alice', displayName:'Alice', roles:['subscriber'] };
const message = { platform:'twitch' as const, channelName:'example', channelId:'42', id:'m1', user, text:'hello', timestamp:Date.now(), fragments:[] };
const event:ChatEvent = {...message,type:'message',origin:'live',message,raw:{secret:'never-forward'}};

describe('read-only compatibility server',()=>{
 it('works with the official SDK, scopes live events, and refuses action requests',async()=>{
  const server=await createStreamerbotCompatibilityServer({room,password,port:0});
  const received:unknown[]=[];
  const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
  client.on('Twitch.ChatMessage',payload=>received.push(payload));
  try{
   await client.connect();
   await vi.waitFor(()=>expect(client.authenticated).toBe(true));
   const subscription=await client.subscribe({Twitch:['ChatMessage']});
   expect(subscription.status).toBe('ok');
   expect((await client.getInfo()).info.name).toBe('Chatbus Compatibility');
   await expect(client.request({request:'DoAction',action:{id:'anything'}})).rejects.toThrow();
   await expect(client.request({request:'SendMessage',message:'hello'})).rejects.toThrow();
   server.publish({...event,origin:'replay'});
   server.publish({...event,origin:undefined});
   server.publish({...event,channelId:'99'});
   server.publish(event);
   server.publish(event);
   await vi.waitFor(()=>expect(received).toHaveLength(1));
   expect(received[0]).toMatchObject({event:{source:'Twitch',type:'ChatMessage'},data:{messageId:'m1',text:'hello',user:{id:'123',login:'alice'},broadcaster:{id:'42',login:'example'},isTest:false}});
   expect(JSON.stringify(received)).not.toContain('never-forward');
   await client.request({request:'UnSubscribe',events:{Twitch:['ChatMessage']}});
   server.publish({...event,id:'m2',message:{...message,id:'m2'}});
   await new Promise(r=>setTimeout(r,60));
   expect(received).toHaveLength(1);
  }finally{await client.disconnect();await server.close();}
 });
 it('requires auth, rejects unapproved browser origins, and isolates subscriptions',async()=>{
  const server=await createStreamerbotCompatibilityServer({room,password,port:0});
  const clients:WebSocket[]=[];
  const hash=(s:string)=>createHash('sha256').update(s).digest('base64');
  try{
   const rejected=new WebSocket(server.url,{origin:'https://unapproved.invalid'});
   clients.push(rejected);
   await new Promise<void>(r=>{rejected.once('error',()=>r());});
   const open=async()=>{
    const ws=new WebSocket(server.url);clients.push(ws);
    const packets:any[]=[];ws.on('message',raw=>packets.push(JSON.parse(String(raw))));
    await vi.waitFor(()=>expect(packets[0]?.request).toBe('Hello'));
    const send=(request:object)=>ws.send(JSON.stringify(request));
    const auth=packets[0].authentication;
    return {ws,packets,send,authenticate:()=>send({request:'Authenticate',id:'auth',authentication:hash(hash(password+auth.salt)+auth.challenge)})};
   };
   const a=await open(),b=await open();
   a.send({request:'GetEvents',id:'unauth'});
   await vi.waitFor(()=>expect(a.packets.find(p=>p.id==='unauth')?.status).toBe('error'));
   a.authenticate();b.authenticate();
   await vi.waitFor(()=>expect([a,b].every(c=>c.packets.find(p=>p.id==='auth')?.status==='ok')).toBe(true));
   a.send({request:'Subscribe',id:'sub',events:{Twitch:['ChatMessage']}});
   await vi.waitFor(()=>expect(a.packets.find(p=>p.id==='sub')?.status).toBe('ok'));
   server.publish(event);
   await vi.waitFor(()=>expect(a.packets.filter(p=>p.event)).toHaveLength(1));
   expect(b.packets.filter(p=>p.event)).toHaveLength(0);
  }finally{clients.forEach(ws=>ws.terminate());await server.close();}
 });
});

it('delivers Twitch moderation and follows without losing same-ID events of different types',async()=>{
 const server=await createStreamerbotCompatibilityServer({room,password,port:0});
 const received:any[]=[];
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
 try{
  await client.connect();
  await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  const types=['ChatMessage','ChatMessageDeleted','UserBanned','UserTimedOut','Follow'] as const;
  for(const type of types)client.on('Twitch.'+type as any,p=>received.push(p));
  expect((await client.subscribe({Twitch:[...types]})).status).toBe('ok');
  server.publish(event);
  server.publish({...event,type:'message-delete',message:undefined,data:{messageId:'m1',targetUserId:'123',targetUsername:'alice'}});
  server.publish({...event,id:'ban',type:'user-ban',message:undefined,data:{reason:'fixture'}});
  server.publish({...event,id:'timeout',type:'user-timeout',message:undefined,data:{durationSeconds:60}});
  server.publish({...event,id:'bad-timeout',type:'user-timeout',message:undefined,data:{durationSeconds:-1}});
  server.publish({...event,id:'follow',type:'follow',message:undefined,data:{followedAt:'2026-01-02T03:04:05Z'}});
  await vi.waitFor(()=>expect(received.map(p=>p.event.type)).toEqual(types));
  expect(received[1].data).toMatchObject({messageId:'m1',targetUser:{id:'123',login:'alice'}});
  expect(received[3].data).toMatchObject({duration:60,targetUser:{id:'123'}});
  expect(received[4].data).toMatchObject({followedAt:'2026-01-02T03:04:05.000Z'});
  expect(JSON.stringify(received)).not.toContain('never-forward');
 }finally{await client.disconnect();await server.close();}
});
it('supports exactly one configured Kick room and advertises only its supported events',async()=>{
 const kickRoom={...room,platform:'kick' as const};
 const server=await createStreamerbotCompatibilityServer({room:kickRoom,password,port:0});
 const received:any[]=[];
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
 try{
  await client.connect();
  await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  expect((await client.getEvents()).events).toEqual({Kick:['ChatMessage','Follow','Subscription','Resubscription','GiftSubscription','MassGiftSubscription']});
  client.on('Kick.ChatMessage',p=>received.push(p));
  expect((await client.subscribe({Kick:['ChatMessage']})).status).toBe('ok');
  const kickUser={...user,platform:'kick' as const};
  const kickMessage={...message,platform:'kick' as const,user:kickUser};
  const kickEvent:ChatEvent={...event,platform:'kick',user:kickUser,message:kickMessage};
  server.publish(event);
  server.publish({...kickEvent,channelId:'99'});
  server.publish(kickEvent);server.publish(kickEvent);
  await vi.waitFor(()=>expect(received).toHaveLength(1));
  expect(received[0]).toMatchObject({event:{source:'Kick',type:'ChatMessage'},data:{messageId:'m1',text:'hello',user:{id:'123',login:'alice'},isTest:false}});
 }finally{await client.disconnect();await server.close();}
});

it('projects native Twitch alert evidence through the official SDK without inventing missing fields',async()=>{
 const {normalizeTwitchEventSubNotification,parseTwitchEventSubFrame}=await import('../src/index');
 const server=await createStreamerbotCompatibilityServer({room,password,port:0});
 const received:any[]=[];
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
 const native=(type:string,id:string,data:Record<string,unknown>):ChatEvent=>{
  const raw=parseTwitchEventSubFrame(JSON.stringify({metadata:{message_id:id,message_type:'notification',message_timestamp:'2026-12-11T12:00:00Z',subscription_type:type},payload:{event:{broadcaster_user_id:'42',broadcaster_user_login:'example',user_id:'123',user_login:'alice',user_name:'Alice',...data}}}))!;
  return {...normalizeTwitchEventSubNotification(raw)!,origin:'live'};
 };
 const notice=(id:string,type:string,detail:object)=>native('channel.chat.notification',id,{message_id:id,chatter_user_id:'123',chatter_user_login:'alice',chatter_user_name:'Alice',notice_type:type,[type]:detail});
 try{
  await client.connect();await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  const types=['Sub','ReSub','GiftSub','Cheer','Raid','RewardRedemption'] as const;
  for(const type of types)client.on('Twitch.'+type as any,p=>received.push(p));
  await client.subscribe({Twitch:[...types]});
  const sub=native('channel.subscribe','sub',{tier:'1000',is_gift:false});
  server.publish(sub);server.publish(sub);
  server.publish(native('channel.subscription.message','resub',{tier:'2000',cumulative_months:8,duration_months:2,streak_months:3,message:{text:'hello'}}));
  server.publish(notice('gift','sub_gift',{sub_tier:'1000',duration_months:1,recipient_user_id:'456',recipient_user_login:'bob',recipient_user_name:'Bob'}));
  server.publish(native('channel.cheer','cheer',{bits:150,is_anonymous:false,message:'Cheer150'}));
  server.publish(notice('raid','raid',{viewer_count:42,user_id:'123',user_login:'alice',user_name:'Alice'}));
  server.publish(native('channel.channel_points_custom_reward_redemption.add','reward',{id:'r1',status:'unfulfilled',redeemed_at:'2026-12-11T12:00:00Z',reward:{id:'rw',title:'Song',cost:100,prompt:'request'},user_input:'private-input'}));
  server.publish(native('channel.channel_points_custom_reward_redemption.add','reward-retry',{id:'r1',status:'unfulfilled',redeemed_at:'2026-12-11T12:00:00Z',reward:{id:'rw',title:'Song',cost:100}}));
  server.publish({...sub,id:'replay-sub',origin:'replay'});
  server.publish(notice('missing-recipient','sub_gift',{sub_tier:'1000'}));
  server.publish(native('channel.subscription.gift','batch',{tier:'1000',total:5,is_anonymous:false}));
  server.publish(native('channel.cheer','anon',{bits:100,is_anonymous:true}));
  server.publish(native('channel.cheer','bad',{bits:-1,is_anonymous:false}));
  server.publish(notice('shared','shared_chat_sub',{sub_tier:'1000'}));
  server.publish(native('channel.channel_points_custom_reward_redemption.add','cancel',{id:'r2',status:'canceled',reward:{id:'rw'}}));
  await vi.waitFor(()=>expect(received.map(p=>p.event.type)).toEqual(types));
  expect(received[0].data).toMatchObject({subTier:'1000',sub_tier:'1000',user:{id:'123'}});
  expect(received[0].data.messageId).toBeUndefined();
  expect(received[1].data).toMatchObject({subTier:'2000',cumulativeMonths:8,durationMonths:2,streakMonths:3,text:'hello'});
  expect(received[2].data).toMatchObject({recipient:{id:'456',login:'bob'},durationMonths:1});
  expect(received[3].data).toMatchObject({bits:150,text:'Cheer150'});
  expect(received[4].data).toMatchObject({raider:{id:'123'},user:{id:'123'},viewers:42});
  expect(received[5].data).toMatchObject({redemptionId:'r1',reward:{id:'rw',title:'Song',cost:100},status:'unfulfilled'});
  expect(JSON.stringify(received)).not.toContain('private-input');
  expect(received[5].data.counter).toBeUndefined();
 }finally{await client.disconnect();await server.close();}
});

it('offers an explicit legacy Twitch schema without changing the modern default or exporting unknown fields',async()=>{
 const {parseMessageFragments}=await import('../src/messages/parse');
 const {normalizeStreamerbotEvent}=await import('../src/platforms/streamerbot/normalize');
 const server=await createStreamerbotCompatibilityServer({room,password,port:0,payloadSchema:'legacy-twitch'});
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
 const received:any[]=[];
 try{
  for(const type of ['ChatMessage','ChatMessageDeleted','Follow'] as const)client.on('Twitch.'+type as any,p=>received.push(p));
  await client.connect();await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  expect((await client.getEvents()).events).toEqual({Twitch:['ChatMessage','ChatMessageDeleted','Follow']});
  await expect(client.request({request:'Subscribe',events:{Twitch:['Sub']}})).rejects.toThrow();
  await client.subscribe({Twitch:['ChatMessage','ChatMessageDeleted','Follow']});
  const rich={...message,text:'😀 Kappa',fragments:parseMessageFragments('😀 Kappa',{nativeEmotes:[{id:'25',start:3,end:7,provider:'twitch'}]})};
  server.publish({...event,origin:'replay',message:rich});
  server.publish({...event,channelId:'99',message:rich});
  server.publish({...event,message:rich});server.publish({...event,message:rich});
  server.publish({...event,type:'message-delete',message:undefined,data:{messageId:'m1',targetUsername:'alice'}});
  server.publish({...event,type:'follow',id:'follow',message:undefined,data:{followedAt:'2026-01-02T03:04:05Z'}});
  await vi.waitFor(()=>expect(received.map(p=>p.event.type)).toEqual(['ChatMessage','ChatMessageDeleted','Follow']));
  expect(received[0].data).toMatchObject({message:{msgId:'m1',userId:'123',username:'alice',displayName:'Alice',channel:'example',message:'😀 Kappa',subscriber:true,isTest:false,emotes:[{name:'Kappa',type:'twitch',startIndex:3,endIndex:7,imageUrl:'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/3.0'}]}});
  expect(received[0].data.broadcaster).toBeUndefined();
  expect(received[0].data.message.role).toBeUndefined();
  expect(received[0].data.message.monthsSubscribed).toBeUndefined();
  expect(received[1].data).toMatchObject({targetMessageId:'m1',userName:'alice',isTest:false});
  expect(received[2].data).toMatchObject({user_id:'123',user_login:'alice',followed_at:'2026-01-02T03:04:05.000Z'});
  const roundtrip=normalizeStreamerbotEvent(received[0],room);
  expect(roundtrip?.message?.fragments).toMatchObject([{type:'text',text:'😀 '},{type:'emote',emote:{id:'25'}}]);
  expect(JSON.stringify(received)).not.toContain('never-forward');
 }finally{await client.disconnect();await server.close();}
 await expect(createStreamerbotCompatibilityServer({room:{...room,platform:'kick'},password,port:0,payloadSchema:'legacy-twitch'})).rejects.toThrow();
});
