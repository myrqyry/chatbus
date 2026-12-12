import {describe,it,expect} from 'vitest';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createKickWebhookReceiver} from '../src/platforms/kick/webhook';
import {toSocialSignal,normalizeKickEvent} from '../src/index';
import type {ChatEvent} from '../src/types/chat';
const now=Date.parse('2026-11-27T22:00:00Z'),timestamp=new Date(now).toISOString();
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const broadcaster={user_id:1,username:'Garden',channel_slug:'garden'};
const actor={user_id:2,username:'fox'};
const fixtures:Record<string,Record<string,unknown>>={
 'channel.followed':{broadcaster,follower:actor},
 'channel.subscription.new':{broadcaster,subscriber:actor,duration:1,created_at:timestamp},
 'channel.subscription.renewal':{broadcaster,subscriber:actor,duration:3,created_at:timestamp},
 'channel.subscription.gifts':{broadcaster,gifter:{is_anonymous:true,...actor},giftees:[actor,{user_id:3,username:'owl'}]},
 'channel.reward.redemption.updated':{broadcaster,id:'reward-redemption-id',redeemer:actor,reward:{id:'reward-id',title:'Song',cost:500},status:'pending',user_input:'Hello'},
 'kicks.gifted':{broadcaster,sender:actor,gift:{amount:500,name:'Rage Quit',type:'LEVEL_UP',tier:'MID',message:'hi',pinned_time_seconds:600}},
 'livestream.status.updated':{broadcaster,is_live:true,title:'Live'},
 'livestream.metadata.updated':{broadcaster,metadata:{title:'New title'}},
 'moderation.banned':{broadcaster,banned_user:actor,metadata:{banned_at:timestamp,expires_at:'2026-11-27T23:00:00Z'}},
 'chat.message.sent':{broadcaster,sender:{...actor,identity:{username_color:'#53fc18',badges:[{type:'moderator',text:'Moderator'}]}},content:'Hello [emote:37226:KEKW]',message_id:'chat-id',replies_to:{message_id:'parent'},created_at:timestamp}
};
const frame=(type:string,body:Record<string,unknown>,id='delivery-1',time=timestamp)=>{
 const bytes=Buffer.from(JSON.stringify(body)),signature=sign('RSA-SHA256',Buffer.concat([Buffer.from(id+'.'+time+'.'),bytes]),privateKey).toString('base64');
 return {body:bytes,headers:{'kick-event-message-id':id,'kick-event-message-timestamp':time,'kick-event-type':type,'kick-event-version':'1','kick-event-subscription-id':'sub-'+type,'kick-event-signature':signature}};
};
const receiver=(events:ChatEvent[])=>createKickWebhookReceiver({now:()=>now,getPublicKey:async()=>publicKey,resolveSubscription:id=>id.startsWith('sub-')?{type:id.slice(4),version:'1',broadcasterId:'1'}:undefined,onEvent:e=>{events.push(e)}});
describe('official Kick webhook intake',()=>{
 it('normalizes all documented v1 event families, preserving units and anonymous identities',async()=>{
  const events:ChatEvent[]=[],r=receiver(events);
  for(const [type,body] of Object.entries(fixtures))expect(await r.receive(frame(type,body,type.replaceAll('.','-')))).toBe('accepted');
  const signals=events.map(e=>toSocialSignal(e));
  expect(signals.map(s=>s.event.type)).toEqual(['follow','subscription','subscription','gift-subscription','reward-redemption','donation','stream-online','channel-update','user-timeout','message']);
  expect(signals[2]?.subscription).toEqual({phase:'resub',durationMonths:3});
  expect(signals[3]).toMatchObject({subscription:{phase:'gift',anonymous:true},measurements:{count:2}});
  expect(signals[3]?.actor).toBeUndefined();
  expect(signals[4]?.reward).toMatchObject({id:'reward-id',status:'pending',cost:500,input:'Hello',redemptionId:'reward-redemption-id'});
  expect(signals[5]?.kickGift).toEqual({amount:500,name:'Rage Quit',type:'LEVEL_UP',tier:'MID',quote:'hi',pinnedSeconds:600});
  expect(signals[5]?.measurements?.bits).toBeUndefined();
  expect(signals[5]?.measurements?.currency).toBeUndefined();
  expect(events[9]?.message).toMatchObject({id:'chat-id',text:'Hello KEKW',replyToMessageId:'parent',user:{color:'#53fc18',roles:['moderator']}});
 });
 it('rejects altered raw bytes, wrong subscription binding, replay timestamps, and duplicate concurrent deliveries',async()=>{
  const events:ChatEvent[]=[],r=receiver(events),f=frame('channel.followed',fixtures['channel.followed']!);
  expect(await r.receive({...f,body:Buffer.concat([f.body,Buffer.from(' ')])})).toBe('invalid');
  expect(await r.receive({...f,headers:{...f.headers,'kick-event-type':'channel.subscription.new'}})).toBe('invalid');
  expect(await r.receive(frame('channel.followed',{...fixtures['channel.followed'],broadcaster:{...broadcaster,user_id:8}},'wrong'))).toBe('invalid');
  expect(await r.receive(frame('channel.followed',fixtures['channel.followed']!,'old',new Date(now-600001).toISOString()))).toBe('invalid');
  expect((await Promise.all([r.receive(f),r.receive(f)])).sort()).toEqual(['accepted','unavailable']);
  expect(await r.receive(f)).toBe('duplicate');
  expect(events).toHaveLength(1);
 });
 it('retains accurate gift counts from the existing anonymous browser transport',()=>{
  const e=normalizeKickEvent({type:'GiftedSubscriptions',data:{gifter_username:'fox',gifted_usernames:['a','b','c']}})!;
  expect(toSocialSignal(e)).toMatchObject({event:{type:'gift-subscription'},measurements:{count:3},subscription:{phase:'gift'}});
 });
});

it('projects authenticated Kick alerts through verified native-room arbitration to the official SDK',async()=>{
 const {createStreamerbotCompatibilityServer}=await import('../src/platforms/streamerbot/server');
 const {createKickTransportArbiter}=await import('../src/platforms/kick/arbitration');
 const {StreamerbotClient}=await import('@streamerbot/client');
 const {vi}=await import('vitest');
 const binding={channelName:'garden',broadcasterId:'1',nativeChannelId:'20'};
 const server=await createStreamerbotCompatibilityServer({room:{platform:'kick',channelName:'garden',channelId:'20'},password:'fixture-only',port:0});
 const arbiter=createKickTransportArbiter(binding);
 arbiter.setNativeConnected(true);
 arbiter.setOfficialCoverage(['channel.followed','channel.subscription.new','channel.subscription.renewal','channel.subscription.gifts']);
 const events:ChatEvent[]=[];
 const r=receiver(events);
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password:'fixture-only',immediate:false,autoReconnect:false,logger:null});
 const received:any[]=[];
 const types=['Follow','Subscription','Resubscription','GiftSubscription','MassGiftSubscription'] as const;
 const dates={created_at:timestamp,expires_at:'2026-12-27T22:00:00Z'};
 const giftee={user_id:3,username:'owl'};
 try{
  for(const type of types)client.on('Kick.'+type as any,p=>received.push(p));
  await client.connect();await vi.waitFor(()=>expect(client.authenticated).toBe(true));
  await client.request({request:'Subscribe',events:{Kick:[...types]}});
  const send=async(type:string,body:Record<string,unknown>,delivery:string)=>{
   expect(await r.receive(frame(type,{broadcaster,...body},delivery))).toBe('accepted');
   const event=events.at(-1)!;
   const accepted=arbiter.accept('official',event);
   expect(accepted?.channelId).toBe('20');
   server.publish(event); // mismatched official ID must be refused
   if(accepted){server.publish(accepted);server.publish(accepted);}
  };
  await send('channel.followed',{follower:actor},'follow');
  await send('channel.subscription.new',{subscriber:actor,duration:1,...dates},'sub');
  await send('channel.subscription.renewal',{subscriber:actor,duration:3,...dates},'resub');
  await send('channel.subscription.gifts',{gifter:actor,giftees:[giftee],...dates},'single');
  await send('channel.subscription.gifts',{gifter:{is_anonymous:true,user_id:null,username:null},giftees:[giftee,{user_id:4,username:'cat'}],...dates},'mass');
  await send('channel.subscription.new',{subscriber:actor,duration:1},'missing-dates');
  await send('channel.subscription.gifts',{gifter:actor,giftees:[{user_id:5}],...dates},'missing-recipient');
  server.publish(normalizeKickEvent({type:'Subscription',data:{username:'fox',months:3}},{channelId:'20',channelName:'garden'})!);
  await vi.waitFor(()=>expect(received.map(p=>p.event.type)).toEqual(types));
  expect(received[0].data).toMatchObject({timestamp:new Date(now).toISOString(),user:{id:'2',login:'fox'}});
  expect(received[1].data).toMatchObject({duration:1,months:1,subscribedAt:new Date(now).toISOString(),expiresAt:'2026-12-27T22:00:00.000Z'});
  expect(received[2].data).toMatchObject({duration:3,months:3});
  expect(received[3].data).toMatchObject({isAnonymous:false,giftCount:1,recipient:{id:'3',login:'owl'}});
  expect(received[4].data).toMatchObject({isAnonymous:true,user:null,giftCount:2,recipients:[{id:'3',login:'owl'},{id:'4',login:'cat'}]});
  expect(received[0].data.user.role).toBeUndefined();
  expect(received[0].data.user.isSubscribed).toBeUndefined();
 }finally{await client.disconnect();await server.close();}
});
