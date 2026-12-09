import { CommonMessageData, User, WebcastChatMessage, WebcastGiftMessage, Gift } from 'tiktok-live-connector';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { ChatTimeline, createChatBus, deserializeChatEvent, serializeChatEvent, toSocialSignal } from '../src/index';
import { connectTikTokChat, createTikTokLiveDriver, normalizeTikTokEvent, normalizeTikTokChannel, type TikTokDriver } from '../src/platforms/tiktok';
const context={channel:'creator',roomId:'7260000000000000001',receivedAt:1700000001000};
const user={id:'7260000000000000002',displayId:'viewer',nickname:'Viewer'};
const common={msgId:'7260000000000000003',roomId:context.roomId,createTime:'1700000000000'};
const message={common,user,content:'Hello LOCAL'};
class Driver extends EventEmitter implements TikTokDriver {
  disconnect=vi.fn(async()=>{});
  connect=vi.fn(async()=>({isConnected:true,roomId:context.roomId}));
}
describe('TikTok LIVE read-only connector',()=>{
 it('normalizes usernames and exact string IDs and uses the shared emote parser',()=>{
  expect(normalizeTikTokChannel('https://www.tiktok.com/@Creator/live')).toBe('creator');
  expect(normalizeTikTokChannel('@Creator')).toBe('creator');
  expect(()=>normalizeTikTokChannel('https://example.com/@creator/live')).toThrow();
  const event=normalizeTikTokEvent('chat',message,{...context,emotes:{LOCAL:{id:'local',code:'LOCAL',provider:'custom',url:'https://example.com/e.png',zeroWidth:false}}})!;
  expect(event).toMatchObject({id:common.msgId,type:'message',platform:'tiktok',channelId:context.roomId,timestamp:1700000000000,user:{id:user.id,username:'viewer',displayName:'Viewer'},message:{text:'Hello LOCAL',fragments:[{type:'text',text:'Hello '},{type:'emote',emote:{id:'local'}}]}});
  expect(event.origin).toBeUndefined();
  expect(deserializeChatEvent(serializeChatEvent(event))).toEqual(event);
  expect(toSocialSignal(event,{receivedAtMs:context.receivedAt}).source.platform).toBe('tiktok');
  expect(normalizeTikTokEvent('chat',{...message,user:undefined},context)).toBeNull();
  expect(normalizeTikTokEvent('chat',{...message,common:{...common,msgId:''}},context)).toBeNull();
 });
 it('handles final gift streaks without treating diamonds as cash or subscriptions',()=>{
  const gift={common,user,giftId:'5655',repeatCount:3,repeatEnd:0,groupId:'987',gift:{type:1,name:'Rose',diamondCount:1}};
  expect(normalizeTikTokEvent('gift',gift,context)).toBeNull();
  expect(normalizeTikTokEvent('gift',{...gift,repeatEnd:1},context)).toMatchObject({type:'donation',data:{source:'tiktok-live',giftId:'5655',giftName:'Rose',count:3,diamondsPerGift:1}});
  expect(toSocialSignal(normalizeTikTokEvent('gift',{...gift,repeatEnd:1},context)!).measurements).toEqual({count:3});
  expect(normalizeTikTokEvent('follow',{common,user},context)?.type).toBe('follow');
 });

 it('consumes messages decoded by the pinned v3 protobuf implementation',async()=>{
  const source=WebcastChatMessage.decode(new Uint8Array());
  source.common={...CommonMessageData.decode(new Uint8Array()),...common};
  source.user={...User.decode(new Uint8Array()),...user};
  source.content='hello 🌱';
  const decoded=WebcastChatMessage.decode(WebcastChatMessage.encode(source).finish());
  expect(normalizeTikTokEvent('chat',decoded,context)).toMatchObject({id:common.msgId,user:{id:user.id,username:'viewer'},message:{text:'hello 🌱'}});
  const gift=WebcastGiftMessage.decode(new Uint8Array());
  gift.common=source.common;gift.user=source.user;gift.giftId='5655';gift.repeatCount=5;gift.repeatEnd=1;
  gift.gift={...Gift.decode(new Uint8Array()),id:'5655',type:1,name:'Rose',diamondCount:1};
  const decodedGift=WebcastGiftMessage.decode(WebcastGiftMessage.encode(gift).finish());
  expect(normalizeTikTokEvent('gift',decodedGift,context)).toMatchObject({type:'donation',data:{giftId:'5655',count:5,diamondsPerGift:1}});
  const actual=await createTikTokLiveDriver('creator');
  expect(actual).toMatchObject({options:{processInitialData:false,authenticateWs:false,useMobile:false}});
  await actual.disconnect();
 });

 it('bounds setup and disposes late driver creation without starting a provider',async()=>{
  vi.useFakeTimers();
  try {
    let finish!:(driver:TikTokDriver)=>void;
    const driver=new Driver(),states=vi.fn(),errors=vi.fn();
    const handle=connectTikTokChat({channel:'creator',createDriver:()=>new Promise(resolve=>{finish=resolve;}),onEvent:vi.fn(),onStateChange:states,onError:errors});
    await vi.advanceTimersByTimeAsync(25000);
    expect(states.mock.calls.map(c=>c[0])).toEqual(['connecting','error']);
    expect(errors).toHaveBeenCalledTimes(1);
    finish(driver);
    await vi.advanceTimersByTimeAsync(0);
    expect(driver.connect).not.toHaveBeenCalled();
    expect(driver.disconnect).toHaveBeenCalledTimes(1);
    handle.close();
    expect(vi.getTimerCount()).toBe(0);
  }finally{vi.useRealTimers();}
 });

 it('uses the real bus interface, gates readiness on upstream connect and closes on stream end',async()=>{
  const driver=new Driver(),events=vi.fn(),states:string[]=[];
  const bus=createChatBus({onEvent:events,onConnectionStateChange:s=>states.push(s.state)});
  const handle=await bus.connect({platform:'tiktok',options:{channel:'@creator',createDriver:()=>driver}});
  expect(handle.target).toBe('creator');
  await vi.waitFor(()=>expect(states).toContain('connected'));
  driver.emit('chat',message);driver.emit('chat',message);
  expect(events).toHaveBeenCalledTimes(1);
  expect(events.mock.calls[0]?.[0]).toMatchObject({origin:'live',platform:'tiktok'});
  driver.emit('streamEnd',{action:3});
  await vi.waitFor(()=>expect(states.at(-1)).toBe('disconnected'));
  driver.emit('chat',{...message,common:{...common,msgId:'other'}});
  expect(events).toHaveBeenCalledTimes(2);
  expect(events.mock.calls[1]?.[0].type).toBe('stream-offline');
  handle.close();
  expect(driver.disconnect).toHaveBeenCalledTimes(1);
 });
 it('closes a late upstream handle if the attempt is cancelled during connect',async()=>{
  const driver=new Driver(),events=vi.fn(),states=vi.fn();
  let finish!:(state:{isConnected:boolean;roomId:string})=>void;
  driver.connect.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
  const connection=connectTikTokChat({channel:'creator',createDriver:()=>driver,onEvent:events,onStateChange:states});
  await vi.waitFor(()=>expect(driver.connect).toHaveBeenCalledTimes(1));
  connection.close();
  finish({isConnected:true,roomId:context.roomId});
  await vi.waitFor(()=>expect(driver.disconnect).toHaveBeenCalledTimes(2));
  driver.emit('chat',message);
  expect(events).not.toHaveBeenCalled();
  expect(states.mock.calls.map(c=>c[0])).toEqual(['connecting','disconnected']);
 });
 it('reports a failed connection only once and never retries signing automatically',async()=>{
  const driver=new Driver(),errors=vi.fn(),states=vi.fn();
  driver.connect.mockImplementationOnce(async()=>{driver.emit('error',{info:'signing failed',exception:Error('key rejected')});throw Error('key rejected');});
  const handle=connectTikTokChat({channel:'creator',createDriver:()=>driver,onEvent:vi.fn(),onError:errors,onStateChange:states});
  await vi.waitFor(()=>expect(errors).toHaveBeenCalledTimes(1));
  expect(states.mock.calls.map(c=>c[0])).toEqual(['connecting','error']);
  expect(driver.connect).toHaveBeenCalledTimes(1);
  handle.close();
 });
});

it('preserves TikTok activity evidence and exact deletion targets from the pinned decoder',async()=>{
 const driver=new Driver(),events:import('../src/types/chat').ChatEvent[]=[];
 const handle=connectTikTokChat({channel:'creator',createDriver:()=>driver,onEvent:e=>events.push(e)});
 try{
  await vi.waitFor(()=>expect(driver.connect).toHaveBeenCalledTimes(1));
  const sdk=await import('tiktok-live-connector');
  const c={...sdk.CommonMessageData.decode(new Uint8Array()),...common};
  const u={...sdk.User.decode(new Uint8Array()),...user};
  const like={...sdk.WebcastLikeMessage.decode(new Uint8Array()),common:c,user:u,count:7,total:'9007199254740993'};
  driver.emit('like',sdk.WebcastLikeMessage.decode(sdk.WebcastLikeMessage.encode(like).finish()));
  driver.emit('like',like);
  driver.emit('share',{...sdk.WebcastSocialMessage.decode(new Uint8Array()),common:{...c,msgId:'23'},user:u,shareCount:12});
  driver.emit('member',{...sdk.WebcastMemberMessage.decode(new Uint8Array()),common:{...c,msgId:'24'},user:u,action:1});
  driver.emit('member',{common:{...c,msgId:'25'},user:u,action:3});
  const deletion={...sdk.WebcastImDeleteMessage.decode(new Uint8Array()),common:{...c,msgId:'26'},deleteMsgIds:['7260000000000000005','7260000000000000005','7260000000000000006'],deleteUserIds:['7260000000000000007']};
  driver.emit('imDelete',sdk.WebcastImDeleteMessage.decode(sdk.WebcastImDeleteMessage.encode(deletion).finish()));
  driver.emit('imDelete',deletion);
  driver.emit('imDelete',{...deletion,common:{...c,roomId:'999'}});
  expect(events.map(e=>e.type)).toEqual(['system','system','system','message-delete','message-delete','system']);
  expect(events[0]?.data).toMatchObject({kind:'tiktok-like',count:7,totalLikes:'9007199254740993'});
  expect(toSocialSignal(events[0]!).tiktokAudience).toEqual({kind:'like',count:7,totalLikes:'9007199254740993'});
  expect(toSocialSignal(events[1]!).tiktokAudience).toEqual({kind:'share',reportedShareCount:12});
  expect(toSocialSignal(events[2]!).tiktokAudience).toEqual({kind:'join'});
  expect(events.slice(3).map(e=>e.data)).toEqual([{messageId:'7260000000000000005'},{messageId:'7260000000000000006'},{kind:'chat-clear-user',targetUserId:'7260000000000000007'}]);
  expect(events[5]?.user).toBeUndefined();
  expect(events.every(e=>e.origin==='live')).toBe(true);
  for(const event of events)expect(deserializeChatEvent(serializeChatEvent(event))).toEqual(JSON.parse(JSON.stringify(event)));
  handle.close();driver.emit('like',{...like,common:{...c,msgId:'27'}});
  expect(events).toHaveLength(6);
 }finally{handle.close();}
});


it('does not let audience activity evict chat, and applies deletes to their own room',async()=>{
 const timeline=new ChatTimeline({limit:2});
 const chat=normalizeTikTokEvent('chat',message,context)!;
 const other=normalizeTikTokEvent('chat',{...message,common:{...common,roomId:'999'}},{...context,roomId:'999',channel:'other'})!;
 timeline.applyMany([chat,other]);
 for(let i=0;i<20;i++)timeline.apply(normalizeTikTokEvent('like',{common:{...common,msgId:'like-'+i},user,count:1,total:'20'},context)!);
 expect(timeline.visibleEvents()).toEqual([chat,other]);
 const {normalizeTikTokDeletions}=await import('../src/platforms/tiktok');
 timeline.applyMany(normalizeTikTokDeletions({common:{...common,msgId:'delete'},deleteMsgIds:[common.msgId]},context));
 expect(timeline.visibleEvents()).toEqual([other]);
 const sameUser=normalizeTikTokEvent('chat',{...message,common:{...common,msgId:'second-message'}},context)!;
 timeline.apply(sameUser);
 timeline.applyMany(normalizeTikTokDeletions({common:{...common,msgId:'clear'},deleteUserIds:[user.id]},context));
 expect(timeline.visibleEvents()).toEqual([other]);
});


it('does not infer activity from invalid payloads or another provider',()=>{
 for(const value of [undefined,-1,0,1.5,'7',Infinity]){
  expect(normalizeTikTokEvent('like',{common,user,count:value},context)).toBeNull();
 }
 expect(normalizeTikTokEvent('like',{common,user:undefined,count:3},context)).toBeNull();
 expect(normalizeTikTokEvent('share',{common:{...common,msgId:''},user},context)).toBeNull();
 const like=normalizeTikTokEvent('like',{common,user,count:3,total:'not a number'},context)!;
 expect(toSocialSignal(like).tiktokAudience).toEqual({kind:'like',count:3});
 expect(toSocialSignal({...like,platform:'twitch'}).tiktokAudience).toBeUndefined();
});

it('accepts a safe numeric room ID from the driver and exposes deletion normalization at the root',async()=>{
 const driver=new Driver(),onEvent=vi.fn(),onStateChange=vi.fn();
 driver.connect.mockResolvedValue({isConnected:true,roomId:42 as unknown as string});
 const handle=connectTikTokChat({channel:'creator',createDriver:()=>driver,onEvent,onStateChange});
 try{
  await vi.waitFor(()=>expect(onStateChange).toHaveBeenCalledWith('connected'));
  driver.emit('chat',{...message,common:{...common,roomId:'42'}});
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({channelId:'42',type:'message'}));
  const root=await import('../src/index');
  expect(root).toHaveProperty('normalizeTikTokDeletions',expect.any(Function));
 }finally{handle.close();}
});
