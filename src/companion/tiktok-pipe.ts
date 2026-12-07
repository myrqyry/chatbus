// Host-independent, private stdio transport for a native read-only channel.
import {connectTikTokChat,normalizeTikTokChannel} from '../platforms/tiktok';
import type {RelayServerPacket} from '../relay/protocol';
export function createTikTokPipe(room:string,write:(packet:RelayServerPacket)=>void,connect=connectTikTokChat){
 const channel=normalizeTikTokChannel(room);let closed=false;
 const handle=connect({channel,onEvent:event=>{
  if(closed||event.platform!=='tiktok'||event.channelName!==channel||event.origin!=='live')return;
  const {raw:_,message,...rest}=event;
  if(message){const {raw:__,...clean}=message;write({type:'event',event:{...rest,message:clean}});}
  else write({type:'event',event:rest});
 },onStateChange:state=>{if(!closed)write({type:'state',state});},
 onError:error=>{if(!closed)write({type:'error',message:error.message.slice(0,200)});}});
 return {close(){if(closed)return;closed=true;handle.close();}};
}
