import type {ChatEvent} from '../../types/chat';
import type {TwitchAuth,TwitchResolvedChannel} from './types';

type Row=Record<string,unknown>;
type Result={ok:true;value:ChatEvent|null}|{ok:false;value:null};
export interface TwitchCurrentChatStateOptions {
 signal?:AbortSignal;
 now?:()=>number;
 fetcher?:typeof fetch;
}
const invalid=():Result=>({ok:false,value:null});
const empty=():Result=>({ok:true,value:null});
const row=(value:unknown):Row|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:null;
const bounded=(value:unknown,max:number)=>typeof value==='string'&&value.trim()&&value.length<=max?value:undefined;
const base=(channel:TwitchResolvedChannel,at:number)=>({platform:'twitch' as const,channelId:channel.id,channelName:channel.login,timestamp:at,origin:'replay' as const});
async function read(path:string,auth:TwitchAuth,channel:TwitchResolvedChannel,options:TwitchCurrentChatStateOptions,moderator=false):Promise<unknown[]|null>{
 if(options.signal?.aborted||!auth.userId||!auth.clientId||!auth.accessToken||!channel.id)return null;
 const url=new URL('https://api.twitch.tv/helix/'+path);
 url.searchParams.set('broadcaster_id',channel.id);
 if(moderator)url.searchParams.set('moderator_id',auth.userId);
 const controller=new AbortController();
 const abort=()=>controller.abort();
 options.signal?.addEventListener('abort',abort,{once:true});
 const timer=setTimeout(abort,5000);
 try{
  const response=await (options.fetcher??fetch)(url.toString(),{
   headers:{'Client-Id':auth.clientId,Authorization:'Bearer '+auth.accessToken},
   credentials:'omit',redirect:'error',signal:controller.signal,
  });
  if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});return null;}
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,body='';
  try{
   for(;;){
    const {done,value}=await reader.read();if(done)break;
    bytes+=value.byteLength;if(bytes>128*1024)return null;
    body+=decoder.decode(value,{stream:true});
   }
   body+=decoder.decode();
  }finally{await reader.cancel().catch(()=>{});}
  if(controller.signal.aborted)return null;
  const data=row(JSON.parse(body))?.data;
  return Array.isArray(data)&&data.length<=1?data:null;
 }catch{return null;}
 finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
}
/** Read the active collaboration, not historical session events. User token
 * required by Helix; no extra scopes. An empty successful response is distinct
 * from a denied, unavailable, mismatched or malformed response. */
export async function fetchTwitchSharedChatState(auth:TwitchAuth,channel:TwitchResolvedChannel,options:TwitchCurrentChatStateOptions={}):Promise<Result>{
 const at=options.now?.()??Date.now();
 const data=await read('shared_chat/session',auth,channel,options);
 if(!data)return invalid();if(!data.length)return empty();
 const current=row(data[0]),sessionId=bounded(current?.session_id,128),hostId=bounded(current?.host_broadcaster_id,64);
 if(!sessionId||!hostId||!Array.isArray(current?.participants)||current.participants.length>100)return invalid();
 const participants:{id:string}[]=[];
 for(const item of current.participants){
  const id=bounded(row(item)?.broadcaster_id,64);if(!id)return invalid();
  if(!participants.some(p=>p.id===id))participants.push({id});
 }
 if(!participants.some(p=>p.id===channel.id)&&hostId!==channel.id)return invalid();
 return {ok:true,value:{...base(channel,at),type:'room-state',data:{kind:'shared-chat-session',phase:'update',sessionId,host:{id:hostId},participants}}};
}
/** A single read-only observation. Caller owns polling/reconciliation and must
 * not treat a failed or content-unavailable read as an authoritative unpin. */
export async function fetchTwitchPinnedMessage(auth:TwitchAuth,channel:TwitchResolvedChannel,options:TwitchCurrentChatStateOptions={}):Promise<Result>{
 if(!auth.scopes?.some(scope=>scope==='moderator:read:chat_messages'||scope==='moderator:manage:chat_messages'))return invalid();
 const at=options.now?.()??Date.now();
 const data=await read('chat/pins',auth,channel,options,true);
 if(!data)return invalid();if(!data.length)return empty();
 const current=row(data[0]);
 if(current?.broadcaster_id!==channel.id)return invalid();
 const messageId=bounded(current.message_id,128),text=bounded(row(current.message)?.text,500),username=bounded(current.sender_user_login,64);
 if(!messageId||!text||!username||!bounded(current.sender_user_id,64))return invalid();
 const expiry=current.ends_at===null?undefined:typeof current.ends_at==='string'?Date.parse(current.ends_at):NaN;
 if(expiry!==undefined&&!Number.isFinite(expiry))return invalid();
 if(expiry!==undefined&&expiry<=at)return empty();
 const pinnedBy=bounded(current.pinned_by_user_login,64);
 return {ok:true,value:{...base(channel,at),type:'message-pin',data:{messageId,text,username,...(pinnedBy?{pinnedBy}:{}),...(expiry!==undefined?{expiresAtMs:expiry}:{})}}};
}
