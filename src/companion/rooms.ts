import type {ChatBusConnectionSpec} from '../bus';
import type {RelayConnectRequest} from '../relay/protocol';
import type {ChatConnectionState,ChatEvent} from '../types/chat';
import {normalizeTikTokChannel} from '../platforms/tiktok';
import {matchesStreamerbotRoom,type CompanionStreamerbotConfig} from './streamerbot-config';
export type CompanionRoom =
 | {kind:'native';key:string;spec:ChatBusConnectionSpec}
 | {kind:'streamerbot';key:string;platform:'twitch'|'kick'|'youtube';target:string};
export interface RoomCallbacks {
 onEvent(event:ChatEvent):void;
 onStateChange(state:ChatConnectionState):void;
 onError(error:Error):void;
}
type Handle={close():void};
export type StartRoom=(room:CompanionRoom,signal:AbortSignal,callbacks:RoomCallbacks)=>Promise<Handle>;
export function resolveCompanionRoom(request:RelayConnectRequest, streamerbot?:CompanionStreamerbotConfig):CompanionRoom{
 const platform=request.platform;
 const raw=request.target.trim();
 if((platform==='twitch'||platform==='kick'||platform==='youtube')&&matchesStreamerbotRoom(streamerbot,platform,raw)){
  const target=platform==='youtube'?raw:raw.toLowerCase();
  return {kind:'streamerbot',platform,target,key:'streamerbot:'+platform+':'+target};
 }
 if(platform==='youtube'){
  if(!/^[a-zA-Z0-9_-]{11}$/.test(raw))throw Error('Expected a YouTube video ID');
  return {kind:'native',key:'youtube:'+raw,spec:{platform,transport:'innertube',options:{liveId:raw}}};
 }
 if(platform==='tiktok'){
  const channel=normalizeTikTokChannel(raw);
  return {kind:'native',key:platform+':'+channel,spec:{platform,options:{channel}}};
 }
 const channel=raw.toLowerCase();
 if(platform==='kick'&&/^[a-z0-9_-]{1,100}$/.test(channel))return {kind:'native',key:platform+':'+channel,spec:{platform,options:{channel,emitInitialHistory:false,retryInitialLookup:true}}};
 if(platform==='twitch'){
  if(!streamerbot||((streamerbot.platform??'twitch')!=='twitch'))throw Error('Use the browser-native Twitch transport');
  throw Error('Twitch room is not enabled on this companion');
 }
 throw Error('Invalid companion target');
}
type Session={controller:AbortController;clients:Set<RoomCallbacks>;state:ChatConnectionState;handle?:Handle};
export function createCompanionRoomPool(start:StartRoom){
 const rooms=new Map<string,Session>();let closed=false;
 const remove=(key:string,s:Session)=>{
  if(rooms.get(key)!==s)return;
  rooms.delete(key);s.clients.clear();s.controller.abort();s.handle?.close();
 };
 return {
  subscribe(room:CompanionRoom,callbacks:RoomCallbacks):Handle{
   if(closed)throw Error('Companion is closed');
   let session=rooms.get(room.key);
   if(!session){
    if(rooms.size>=32)throw Error('Companion room limit reached');
    const s:Session={controller:new AbortController(),clients:new Set(),state:'connecting'};
    session=s;rooms.set(room.key,s);
    const current=()=>rooms.get(room.key)===s;
    const fan=(fn:(client:RoomCallbacks)=>void)=>{
     if(!current())return;
     for(const client of [...s.clients])try{fn(client);}catch{/* One consumer cannot interrupt others. */}
    };
    void Promise.resolve().then(()=>{
     if(!current())return;
     return start(room,s.controller.signal,{
      onEvent:event=>fan(c=>c.onEvent(event)),
      onStateChange:state=>{s.state=state;fan(c=>c.onStateChange(state));},
      onError:error=>fan(c=>c.onError(error)),
     });
    }).then(handle=>{
     if(!handle)return;
     if(current())s.handle=handle;else handle.close();
    }).catch(()=>{
     if(!current())return;
     s.state='error';fan(c=>c.onStateChange('error'));fan(c=>c.onError(Error('Provider connection failed')));
     remove(room.key,s);
    });
   }
   const s=session;
   if(s.clients.size>=128)throw Error('Companion room subscriber limit reached');
   s.clients.add(callbacks);
   try{callbacks.onStateChange(s.state);}catch{/* Consumer may have closed. */}
   let released=false;
   return {close(){if(released)return;released=true;s.clients.delete(callbacks);if(!s.clients.size)remove(room.key,s);}};
  },
  close(){if(closed)return;closed=true;for(const [key,s] of rooms)remove(key,s);},
 };
}
