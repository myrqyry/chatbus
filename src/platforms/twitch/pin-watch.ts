import type {ChatEvent} from '../../types/chat';
import type {TwitchResolvedChannel} from './types';
type Read=(signal:AbortSignal)=>Promise<{ok:boolean;value:ChatEvent|null}>;
/** One observer per authorized connection. Never overlaps requests or
 * turns an unavailable response into an authoritative unpin. */
export function createTwitchPinWatch(channel:TwitchResolvedChannel,read:Read,emit:(event:ChatEvent)=>void){
 let controller:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 let currentId:string|undefined,failures=0;
 const deletedIds=new Set<string>();
 const remove=()=>{
  const id=currentId;currentId=undefined;
  if(id)emit({type:'message-unpin',platform:'twitch',channelId:channel.id,channelName:channel.login,timestamp:Date.now(),origin:'replay',data:{messageId:id}});
 };
 async function poll(owner:AbortController){
  try{
   const result=await read(owner.signal);
   if(controller!==owner||owner.signal.aborted)return;
   failures=result.ok?0:Math.min(2,failures+1);
   if(result.ok){
    if(!result.value){remove();deletedIds.clear();}
    else{
     const id=(result.value.data as {messageId?:string})?.messageId;
     if(id&&!deletedIds.has(id)){currentId=id;emit(result.value);}
    }
   }
  }catch{failures=Math.min(2,failures+1);}
  finally{
   if(controller===owner&&!owner.signal.aborted)timer=setTimeout(()=>{timer=undefined;void poll(owner);},30000*2**failures);
  }
 }
 return {
  start(){if(controller)return;controller=new AbortController();failures=0;void poll(controller);},
  deleted(id:string){deletedIds.add(id);while(deletedIds.size>256)deletedIds.delete(deletedIds.values().next().value!);if(currentId===id)remove();},
  stop(clear=false){const owner=controller;controller=undefined;owner?.abort();clearTimeout(timer);timer=undefined;deletedIds.clear();if(clear)remove();else currentId=undefined;}
 };
}
