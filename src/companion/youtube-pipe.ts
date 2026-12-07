import {connectYouTubeInnertubeChat,type YouTubeInnertubeOptions} from '../platforms/youtube/innertube';
import type {RelayServerPacket} from '../relay/protocol';
export function parseYouTubeRoom(input:string):{room:string;target:Pick<YouTubeInnertubeOptions,'handle'|'channelId'|'liveId'>}|null{
 let room=input.trim();
 if(room.includes('://')){
  try{
   const u=new URL(room);
   if(u.protocol!=='https:'||u.username||u.password||u.port)return null;
   if(u.hostname==='youtu.be')room=/^\/([a-zA-Z0-9_-]{11})\/?$/.exec(u.pathname)?.[1]??'';
   else if(['youtube.com','www.youtube.com','m.youtube.com'].includes(u.hostname)){
    if(u.pathname==='/watch')room=u.searchParams.getAll('v').length===1?u.searchParams.get('v')!:'';
    else room=/^\/(?:live\/|channel\/)?([a-zA-Z0-9_-]+)\/?$/.exec(u.pathname)?.[1]??/^\/(@[a-zA-Z0-9._-]{3,30})(?:\/live)?\/?$/.exec(u.pathname)?.[1]??'';
   }else return null;
  }catch{return null;}
 }
 if(/^@[a-zA-Z0-9._-]{3,30}$/.test(room)){room=room.toLowerCase();return {room,target:{handle:room}};}
 if(/^UC[a-zA-Z0-9_-]{22}$/.test(room))return {room,target:{channelId:room}};
 if(/^[a-zA-Z0-9_-]{11}$/.test(room))return {room,target:{liveId:room}};
 return null;
}
// Explicit public read-only transport. Keep the native owner's room identity
// even if a handle resolves to a different provider video identifier.
export function createYouTubePipe(input:string,write:(packet:RelayServerPacket)=>void,connect=connectYouTubeInnertubeChat){
 const parsed=parseYouTubeRoom(input);if(!parsed)throw Error('Invalid YouTube room');
 const {room,target}=parsed,controller=new AbortController();
 let closed=false,connection:Awaited<ReturnType<typeof connect>>|undefined;
 const close=()=>{if(closed)return;closed=true;controller.abort();connection?.close();};
 // Strip raw SDK metadata recursively without modifying the original event.
 const clean=(value:unknown):unknown=>JSON.parse(JSON.stringify(value,(key,v)=>key==='raw'?undefined:v));
 void connect({...target,signal:controller.signal,minPollMs:1000,onEvent:event=>{
  if(closed||event.platform!=='youtube'||event.origin!=='live')return;
  write({type:'event',event:clean({...event,channelName:room,...(event.message?{message:{...event.message,channelName:room}}:{})}) as typeof event});
 },onStateChange:state=>{if(!closed)write({type:'state',state});},
 // The reader owns its bounded transient retry loop. Do not terminate it
 // on each transient error or expose raw URLs/provider responses.
 onError:()=>{}}).then(handle=>{if(closed)handle.close();else connection=handle;},()=>{
  if(!closed){write({type:'error',message:'YouTube public live chat unavailable; check the video or channel is live.'});close();}
 });
 return {close};
}
