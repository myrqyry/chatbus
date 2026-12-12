import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { ChatEvent } from '../../types/chat';
import { compatibilityMessageParts, projectMessageEmotes } from './project-emotes';

export interface CompatibilityRoom { platform?: "twitch" | "kick" | "youtube"; channelName: string; channelId: string; videoId?: string }
export interface CompatibilityOptions {
  room: CompatibilityRoom;
  password: string;
  port?: number;
  /** Host-selected wire schema; legacy support is intentionally Twitch-only. */
  payloadSchema?: "modern" | "legacy-twitch";
  /** Exact trusted browser origins only. Native clients need no Origin header. */
  origins?: readonly string[];
}
const twitchEvents = ['ChatMessage','ChatMessageDeleted','UserBanned','UserTimedOut','Follow','Sub','ReSub','GiftSub','Cheer','Raid','RewardRedemption'] as const;
const legacyTwitchEvents = ['ChatMessage','ChatMessageDeleted','Follow'] as const;
const kickEvents = ['ChatMessage','Follow','Subscription','Resubscription','GiftSubscription','MassGiftSubscription'] as const;
const youtubeEvents = ['Message','SuperChat','SuperSticker','NewSponsor','MemberMileStone','UserBanned','UserTimedout','MembershipGift','GiftMembershipReceived'] as const;
const sha = (value: string) => createHash('sha256').update(value).digest('base64');
const record = (value: unknown): Record<string,unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : undefined;
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');

type CompatibilityFrame = {timeStamp:string;event:{source:'Twitch'|'Kick'|'YouTube';type:string};data:Record<string,unknown>};
function projectUser(user:ChatEvent['user'], platform:'twitch'|'kick'|'youtube') {
  if (!user || user.platform!==platform || !validText(user.id,128) || !validText(user.username,128)) return null;
  return {id:user.id,login:user.username,name:validText(user.displayName,256)?user.displayName:user.username,type:platform};
}
function iso(value:unknown):string|undefined {
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return undefined;
  return new Date(value).toISOString();
}
/** Project only normalized, room-scoped live evidence. No provider raw data. */
export function projectCompatibilityEvent(event: ChatEvent, room: CompatibilityRoom):CompatibilityFrame|null {
  const platform=room.platform??'twitch';
  if(platform==='youtube'){
    const data=record(event.data),evidence=record(data?.youtubeBroadcast),m=event.message;
    if(event.origin!=='live'||event.platform!=='youtube'||event.channelId!==room.channelId||
       !evidence||evidence.videoId!==room.videoId||evidence.channelId!==room.channelId||!validText(evidence.liveChatId,512)||
       !validText(event.id,256)||!Number.isSafeInteger(event.timestamp)||event.timestamp<0||event.timestamp>8640000000000000)return null;
    if(m&&(m.id!==event.id||m.platform!=='youtube'||m.channelId!==room.channelId||m.source||
       m.user.platform!=='youtube'||(event.user&&(event.user.id!==m.user.id||event.user.platform!=='youtube'))))return null;
    const timeStamp=new Date(event.timestamp).toISOString();
    const frame=(type:string,fields:Record<string,unknown>):CompatibilityFrame=>({timeStamp,event:{source:'YouTube',type},
      data:{eventId:event.id,publishedAt:timeStamp,broadcast:{id:room.videoId,channelId:room.channelId,liveChatId:evidence.liveChatId},isTest:false,...fields}});
    const userFields=(u:ChatEvent['user'])=>{
      const user=projectUser(u,'youtube');
      return user&&u?{id:user.id,name:user.name,type:'youtube',isOwner:u.roles?.includes('owner'),isModerator:u.roles?.includes('moderator'),
        isSponsor:u.roles?.includes('member'),isVerified:u.roles?.includes('verified')}:null;
    };
    const user=userFields(event.user??m?.user);
    if(!user)return null;
    const optional=(v:unknown,max=8192)=>validText(v,max)?v:undefined;
    const positive=(v:unknown):number|undefined=>{
      const n=typeof v==='string'&&/^\d{1,16}$/.test(v)?Number(v):v;
      return typeof n==='number'&&Number.isSafeInteger(n)&&n>0?n:undefined;
    };
    if(event.type==='message')return m&&validText(m.text,8192)?frame('Message',{user,messageId:m.id,message:m.text,...compatibilityMessageParts(m,'youtube')}):null;
    if(event.type==='donation'&&(data?.kind==='super-chat'||data?.kind==='super-sticker')){
      const microAmount=positive(data.amountMicros),tier=positive(data.tier);
      if(!microAmount||!tier||tier>2147483647||typeof data.currency!=='string'||! /^[A-Z]{3}$/.test(data.currency))return null;
      const paid={user,microAmount,decimalAmount:microAmount/1000000,currencyCode:data.currency,amount:optional(data.amountDisplayString,128),tier};
      if(data.kind==='super-chat')return frame('SuperChat',{...paid,message:optional(data.userComment)});
      const sticker=record(data.superStickerMetadata);
      if(!validText(sticker?.stickerId,256))return null;
      return frame('SuperSticker',{...paid,sticker:{id:sticker.stickerId,alternativeText:optional(sticker.altText,256),language:optional(sticker.language,32)}});
    }
    if(event.type==='subscription'&&data?.kind==='new-member'){
      if(typeof data.isUpgrade!=='boolean')return null;
      return frame('NewSponsor',{user,levelName:optional(data.memberLevelName,256),isUpgrade:data.isUpgrade});
    }
    if(event.type==='subscription'&&data?.kind==='member-milestone'){
      const months=positive(data.memberMonth);
      if(!months||months>2147483647)return null;
      return frame('MemberMileStone',{user,levelName:optional(data.memberLevelName,256),months,message:optional(data.userComment)});
    }
    if(event.type==='gift-subscription'&&data?.kind==='membership-gifting'){
      const count=positive(data.giftMembershipsCount);
      if(!count||count>2147483647)return null;
      return frame('MembershipGift',{user,count,tier:optional(data.giftMembershipsLevelName,256)});
    }
    if(event.type==='gift-subscription'&&data?.kind==='gift-membership-received'){
      const gifterId=data.gifterChannelId;
      if(typeof gifterId!=='string'||!/^UC[A-Za-z0-9_-]{22}$/.test(gifterId)||gifterId===user.id)return null;
      // The API supplies only the gifter's channel ID, not name or roles.
      return frame('GiftMembershipReceived',{user,tier:optional(data.memberLevelName,256),gifter:{id:gifterId,type:'youtube'}});
    }
    if(event.type==='user-ban'||event.type==='user-timeout'){
      const moderator=record(data?.moderator);
      const mod=moderator?.platform==='youtube'&&validText(moderator.id,128)&&validText(moderator.username,128)&&moderator.id!==user.id
        ?{id:moderator.id,name:optional(moderator.displayName,256)??moderator.username,type:'youtube'}:null;
      if(event.type==='user-ban'&&data?.banType==='permanent')return frame('UserBanned',{targetUser:user,moderator:mod});
      if(event.type==='user-timeout'&&data?.banType==='temporary'){
        const duration=positive(data.durationSeconds);
        if(duration&&duration<=2147483647)return frame('UserTimedout',{targetUser:user,moderator:mod,duration});
      }
    }
    return null;
  }
  if(event.origin!=='live'||event.platform!==platform||event.channelName!==room.channelName||
     event.channelId!==room.channelId||!Number.isSafeInteger(event.timestamp)||event.timestamp<0||
     event.timestamp>8640000000000000||event.message?.source)return null;
  const timeStamp=new Date(event.timestamp).toISOString();
  const source=platform==='twitch'?'Twitch':'Kick';
  const frame=(type:string,data:Record<string,unknown>):CompatibilityFrame=>({timeStamp,event:{source,type},data:{...data,isTest:false}});
  const broadcaster={id:room.channelId,login:room.channelName,type:'twitch'};
  const base={broadcaster,createdAt:timeStamp,isInSharedChat:false,isSharedChatHost:false,isFromSharedChatGuest:false};
  if(event.type==='message'){
    const m=event.message,u=m?.user,user=projectUser(u,platform);
    if(!m||!u||!user||!validText(event.id,256)||m.id!==event.id||m.platform!==platform||
       m.channelId!==room.channelId||m.channelName!==room.channelName||!validText(m.text,8192)||
       (event.user&&(event.user.id!==u.id||event.user.platform!==platform)))return null;
    const color=validText(u.color,32)?u.color:undefined;
    if(platform==='kick'){
      const sender=m.reply?.parentUserId&&m.reply.parentUsername?{
        id:m.reply.parentUserId,login:m.reply.parentUsername,name:m.reply.parentDisplayName,type:'kick'}:undefined;
      return frame('ChatMessage',{messageId:m.id,text:m.text,...compatibilityMessageParts(m,'kick'),user:{...user,color,isSubscribed:u.roles?.includes('subscriber')},
        isAnonymous:false,isReply:!!m.replyToMessageId,FirstMessage:m.traits?.firstMessage,
        reply:m.replyToMessageId?{messageId:m.replyToMessageId,content:m.reply?.parentMessageBody,sender}:null});
    }
    return frame('ChatMessage',{...base,user:{...user,color,subscribed:u.roles?.includes('subscriber')},
      messageId:m.id,text:m.text,...compatibilityMessageParts(m,'twitch'),anonymous:false,isReply:!!m.replyToMessageId,
      reply:m.replyToMessageId?{msgId:m.replyToMessageId,userId:m.reply?.parentUserId,userLogin:m.reply?.parentUsername}:null,
      meta:{isTest:false,firstMessage:m.traits?.firstMessage,isHighlighted:m.traits?.highlighted}});
  }
  if(platform==='kick'){
    // Public Kick notices lack stable delivery and actor identities. The
    // official receiver supplies those and the host arbiter maps its
    // broadcaster ID to the configured native room before publishing.
    const data=record(event.data);
    if(!validText(event.id,256)||data?.source!=='kick-webhook')return null;
    const user=projectUser(event.user,'kick');
    if(event.type==='follow')return user?frame('Follow',{user,timestamp:timeStamp}):null;
    const subscribedAt=iso(data.subscribedAt),expiresAt=iso(data.expiresAt);
    if(!subscribedAt||!expiresAt||Date.parse(expiresAt)<=Date.parse(subscribedAt))return null;
    if(event.type==='subscription'){
      const duration=data.durationMonths;
      if(!user||typeof duration!=='number'||!Number.isSafeInteger(duration)||duration<=0||duration>2147483647)return null;
      const type=data.subscriptionPhase==='start'?'Subscription':data.subscriptionPhase==='resub'?'Resubscription':null;
      return type?frame(type,{user:{...user,isSubscribed:true},duration,months:duration,subscribedAt,expiresAt}):null;
    }
    if(event.type==='gift-subscription'&&data.subscriptionPhase==='gift'){
      if(typeof data.anonymous!=='boolean'||(!data.anonymous&&!user)||!Array.isArray(data.recipients)||
         data.recipients.length<1||data.recipients.length>256||data.count!==data.recipients.length)return null;
      const recipients=data.recipients.map(value=>{
        const r=record(value);
        return validText(r?.id,128)&&validText(r?.username,128)?{id:r.id,login:r.username,name:r.username,type:'kick',isSubscribed:true}:null;
      });
      if(recipients.some(r=>!r)||new Set(recipients.map(r=>r?.id)).size!==recipients.length)return null;
      const fields={user:data.anonymous?null:user,isAnonymous:data.anonymous,giftCount:recipients.length,subscribedAt,expiresAt};
      return recipients.length===1?frame('GiftSubscription',{...fields,recipient:recipients[0]}):frame('MassGiftSubscription',{...fields,recipients});
    }
    return null;
  }
  if(platform!=='twitch')return null;
  const data=record(event.data)??{};
  if(event.type==='message-delete'){
    if(!validText(data.messageId,256))return null;
    const target=validText(data.targetUserId,128)&&validText(data.targetUsername,128)?
      {id:data.targetUserId,login:data.targetUsername,type:'twitch'}:null;
    // IRC CLEARMSG may have no verified target ID. Preserve the deleted message ID, not an invented actor.
    return frame('ChatMessageDeleted',{...base,messageId:data.messageId,targetUser:target});
  }
  if(!validText(event.id,256))return null;
  const targetUser=projectUser(event.user,'twitch');
  if(!targetUser)return null;
  // Alert payloads use only known evidence. EventSub delivery IDs are
  // not chat message IDs; counters and private reward input are omitted.
  const notice=typeof data.noticeType==='string'?data.noticeType:undefined;
  if(notice?.startsWith('shared_chat_')||data.anonymous===true)return null;
  const positive=(v:unknown):number|undefined=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647?v:undefined;
  const nonnegative=(v:unknown):number|undefined=>v===0?0:positive(v);
  const optional=(v:unknown,max=8192)=>validText(v,max)?v:undefined;
  const m=event.message;
  const messageId=m&&m.id===event.id&&m.platform==='twitch'&&m.channelName===room.channelName&&m.channelId===room.channelId&&m.user.id===targetUser.id?m.id:undefined;
  const text=optional(messageId?m?.text:undefined)??optional(data.quote)??optional(data.text);
  if(event.type==='cheer'){
    const bits=positive(data.bits);
    return bits?frame('Cheer',{...base,user:targetUser,messageId,text,bits,anonymous:false}):null;
  }
  if(event.type==='raid'){
    if(notice&&notice!=='raid')return null;
    const viewers=nonnegative(data.viewers??data.count);
    return viewers===undefined?null:frame('Raid',{createdAt:timeStamp,raider:targetUser,user:targetUser,viewers,isInSharedChat:false,isSharedChatHost:false,isFromSharedChatGuest:false});
  }
  if(event.type==='subscription'||event.type==='gift-subscription'){
    const tier=data.sub_tier??data.tier;
    if(typeof tier!=='string'||!['1000','2000','3000','Prime'].includes(tier))return null;
    const sub={...base,user:targetUser,messageId,subTier:tier,sub_tier:tier,isPrime:tier==='Prime'?true:undefined,is_prime:tier==='Prime'?true:undefined,
      durationMonths:positive(data.durationMonths),systemMessage:optional(data.systemMessage)};
    if(event.type==='gift-subscription'){
      // A community gift total is not an individual recipient. Only the
      // native individual notification (or explicit normalized recipient)
      // can supply that identity; never pass the nested raw object through.
      const detail=notice==='sub_gift'?record(record(data.event)?.sub_gift):undefined;
      if((notice&&notice!=='sub_gift')||detail?.community_gift_id||data.count!==undefined&&data.count!==1)return null;
      const id=optional(data.recipientUserId??detail?.recipient_user_id,128);
      const login=optional(data.recipientUsername??detail?.recipient_user_login,128);
      if(!id||!login)return null;
      return frame('GiftSub',{...sub,durationMonths:positive(data.durationMonths??detail?.duration_months),
        recipient:{id,login,name:optional(detail?.recipient_user_name,256)??login,type:'twitch'},fromCommunitySubGift:false});
    }
    const phase=data.subscriptionPhase??(notice==='sub'?'start':notice==='resub'?'resub':undefined);
    if(phase==='start'&&data.gift!==true)return frame('Sub',sub);
    if(phase==='resub'){
      const cumulativeMonths=positive(data.months);
      if(!cumulativeMonths)return null;
      return frame('ReSub',{...sub,cumulativeMonths,streakMonths:nonnegative(data.streakMonths),isGift:typeof data.gift==='boolean'?data.gift:undefined,text});
    }
    return null;
  }
  if(event.type==='reward-redemption'){
    const reward=record(data.reward),redemptionId=optional(data.redemptionId,256),rewardId=optional(reward?.id,256);
    const redeemedAt=iso(data.redeemedAt);
    if(!redemptionId||!rewardId||!redeemedAt||!reward||reward.kind!==undefined||reward.type!==undefined||data.bits!==undefined||
       (data.status!=='unfulfilled'&&data.status!=='fulfilled'))return null;
    return frame('RewardRedemption',{...base,user:targetUser,redemptionId,redeemedAt,status:data.status,
      reward:{id:rewardId,title:optional(reward.title,256),cost:nonnegative(reward.cost)}});
  }
  if(event.type==='follow'){
    const followedAt=iso(data.followedAt);
    return followedAt?frame('Follow',{...base,targetUser,followedAt}):null;
  }
  if(event.type==='user-ban'||event.type==='user-timeout'){
    const reason=validText(data.reason,2048)?data.reason:undefined;
    const moderator=validText(data.moderatorUserId,128)&&validText(data.moderatorUsername,128)?
      {id:data.moderatorUserId,login:data.moderatorUsername,type:'twitch'}:undefined;
    if(event.type==='user-ban')return frame('UserBanned',{...base,targetUser,reason,moderator});
    const start=iso(data.bannedAt),end=iso(data.endsAt);
    const duration=typeof data.durationSeconds==='number'?data.durationSeconds:
      start&&end?(Date.parse(end)-Date.parse(start))/1000:undefined;
    if(typeof duration!=='number'||!Number.isSafeInteger(duration)||duration<=0||duration>2147483647)return null;
    return frame('UserTimedOut',{...base,targetUser,reason,moderator,duration});
  }
  return null;
}

// Transform only an already-admitted modern projection. Do not infer role
// numbers, subscription tenure, deletion text or other absent provider facts.
function projectLegacyTwitch(frame:CompatibilityFrame,event:ChatEvent,room:CompatibilityRoom):CompatibilityFrame|null{
  if(frame.event.source!=='Twitch')return null;
  const d=frame.data;
  const user=record(d.user);
  let data:Record<string,unknown>;
  switch(frame.event.type){
    case 'ChatMessage':{
      if(!user||!event.message)return null;
      const m=event.message,meta=record(d.meta);
      const {emotes}=projectMessageEmotes(m,'twitch');
      data={message:{
        msgId:d.messageId,userId:user.id,username:user.login,displayName:user.name,
        channel:room.channelName,message:d.text,subscriber:user.subscribed,color:user.color,
        isHighlighted:meta?.isHighlighted,firstMessage:meta?.firstMessage,
        isAnonymous:false,isReply:d.isReply,isTest:false,emotes,
      }};
      break;
    }
    case 'ChatMessageDeleted':{
      const input=record(event.data);
      data={targetMessageId:d.messageId,userName:validText(input?.targetUsername,128)?input.targetUsername:undefined,isTest:false};
      break;
    }
    case 'Follow':{
      const actor=record(d.targetUser)??user;
      if(!actor)return null;
      data={user_id:actor.id,user_login:actor.login,user_name:actor.name,followed_at:d.followedAt};
      break;
    }
    default:return null;
  }
  return {...frame,data};
}

export async function createStreamerbotCompatibilityServer(options: CompatibilityOptions) {
  const room = {...options.room,platform:options.room.platform??'twitch',channelName:options.room.platform==='youtube'?options.room.channelName.trim():options.room.channelName.trim().toLowerCase()};
  if(room.platform!=='twitch'&&room.platform!=='kick'&&room.platform!=='youtube')throw Error('Unsupported compatibility platform');
  const schema=options.payloadSchema??'modern';
  if(schema!=='modern'&&schema!=='legacy-twitch'||schema==='legacy-twitch'&&room.platform!=='twitch')throw Error('Unsupported compatibility payload schema');
  const source=room.platform==='twitch'?'Twitch':room.platform==='kick'?'Kick':'YouTube';
  const supported:readonly string[]=schema==='legacy-twitch'?legacyTwitchEvents:room.platform==='twitch'?twitchEvents:room.platform==='kick'?kickEvents:youtubeEvents;
  const validRoom=room.platform==='youtube'
    ?validText(room.channelName,256)&&/^UC[A-Za-z0-9_-]{22}$/.test(room.channelId)&&typeof room.videoId==='string'&&/^[A-Za-z0-9_-]{11}$/.test(room.videoId)
    : (room.platform==='twitch'?/^[a-z0-9_]{1,25}$/:/^[a-z0-9_-]{1,100}$/).test(room.channelName)&&/^\d{1,32}$/.test(room.channelId)&&room.videoId===undefined;
  if (!validRoom ||
      !validText(options.password,4096) || !options.password.trim()) throw Error('Invalid compatibility configuration');
  if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)) throw Error('Invalid compatibility port');
  const origins = new Set(options.origins ?? []);
  if (origins.size > 16 || [...origins].some(origin=>{
    try { const url=new URL(origin);return !['https:','http:'].includes(url.protocol)||url.origin!==origin; }catch{return true;}
  })) throw Error('Invalid compatibility origins');
  const server=createServer((_req,res)=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
  server.maxConnections=64;
  server.requestTimeout=5000;
  server.headersTimeout=5000;
  const wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
  let port=0,closed=false;
  const info={instanceId:randomUUID(),name:'Chatbus Compatibility',version:schema==='legacy-twitch'?'1.0.6':'1.0.7',payloadSchema:schema,source:'websocketServer',
    os:process.platform,mode:'headless',implementation:'chatbus-read-only'};
  type Session={authenticated:boolean;subscriptions:Set<string>;timer:ReturnType<typeof setTimeout>;count:number;window:number};
  const sessions=new Map<WebSocket,Session>();
  const seen=new Set<string>();
  const send=(ws:WebSocket,packet:unknown)=>{
    if(ws.readyState!==WebSocket.OPEN)return;
    const body=JSON.stringify(packet);
    if(Buffer.byteLength(body)>65536||ws.bufferedAmount>131072){ws.terminate();return;}
    ws.send(body,err=>{if(err)ws.terminate();});
  };
  server.on('upgrade',(req,socket,head)=>{
    if(closed || req.socket.remoteAddress!=='127.0.0.1' || req.url!=='/' ||
       req.headers.host!=='127.0.0.1:'+port || (req.headers.origin!==undefined&&!origins.has(req.headers.origin)) ||
       sessions.size>=32){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
  });
  wss.on('connection',ws=>{
    const salt=randomBytes(32).toString('base64'),challenge=randomBytes(32).toString('base64');
    const expected=Buffer.from(sha(sha(options.password+salt)+challenge));
    const session:Session={authenticated:false,subscriptions:new Set(),timer:setTimeout(()=>ws.terminate(),10000),count:0,window:Date.now()};
    sessions.set(ws,session);
    ws.on('close',()=>{clearTimeout(session.timer);sessions.delete(ws);});
    ws.on('error',()=>ws.terminate());
    send(ws,{request:'Hello',timestamp:new Date().toISOString(),session:randomUUID(),info,authentication:{salt,challenge}});
    ws.on('message',(raw,binary)=>{
      const now=Date.now();
      if(now-session.window>=1000){session.window=now;session.count=0;}
      if(binary||++session.count>32){ws.terminate();return;}
      let req:Record<string,unknown>|undefined;
      try{req=record(JSON.parse(raw.toString()));}catch{ws.close(1007);return;}
      if(!req || !validText(req.request,64) || (req.id!==undefined&&!validText(req.id,256))){ws.close(1008);return;}
      const reply=(status:'ok'|'error',data:object={})=>send(ws,{id:req!.id,status,...data});
      if(req.request==='Authenticate'){
        const actual=typeof req.authentication==='string'?Buffer.from(req.authentication):Buffer.alloc(0);
        if(session.authenticated||actual.length!==expected.length||!timingSafeEqual(actual,expected)){
          reply('error',{error:'Authentication failed'});ws.close(1008);return;
        }
        session.authenticated=true;clearTimeout(session.timer);reply('ok');return;
      }
      if(!session.authenticated){reply('error',{error:'Authentication required'});return;}
      if(req.request==='GetInfo'){reply('ok',{info});return;}
      // Pascal case supports the official client library's case-sensitive lookup.
      if(req.request==='GetEvents'){reply('ok',{events:{[source]:[...supported]}});return;}
      if(req.request==='Subscribe'||req.request==='UnSubscribe'){
        const events=record(req.events);
        if(!events||Object.keys(events).length!==1||!Array.isArray(events[source])||!events[source].length||
            !events[source].every(v=>supported.some(type=>type===v))){
          reply('error',{error:'Unsupported event subscription'});return;
        }
        for(const type of events[source] as string[]){
          if(req.request==='Subscribe')session.subscriptions.add(type);else session.subscriptions.delete(type);
        }
        reply('ok',{events:req.request==='Subscribe'?{[source]:[...session.subscriptions]}:events[source]});return;
      }
      reply('error',{error:'Unsupported read-only compatibility request'});
    });
  });
  try {
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject);
      server.listen(options.port??8080,'127.0.0.1',()=>{server.off('error',reject);resolve();});
    });
  } catch(error) {wss.close();throw error;}
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Compatibility listener unavailable');
  port=address.port;
  let closing:Promise<void>|undefined;
  return {port,url:'ws://127.0.0.1:'+port+'/',
    publish(event:ChatEvent){
      if(closed)return;
      const frame=projectCompatibilityEvent(event,room);
      if(!frame)return;
      const key=frame.event.type+':'+(frame.event.type==='ChatMessageDeleted'?frame.data.messageId:frame.event.type==='RewardRedemption'?frame.data.redemptionId:event.id);
      if(seen.has(key))return;
      const output=schema==='legacy-twitch'?projectLegacyTwitch(frame,event,room):frame;
      if(!output)return;
      seen.add(key);if(seen.size>4096)seen.delete(seen.values().next().value!);
      for(const [ws,s] of sessions)if(s.authenticated&&s.subscriptions.has(frame.event.type))send(ws,output);
    },
    close:()=>closing??=new Promise<void>(resolve=>{
      closed=true;for(const ws of sessions.keys())ws.terminate();wss.close();
      server.close(()=>resolve());server.closeAllConnections();
    }),
  };
}
