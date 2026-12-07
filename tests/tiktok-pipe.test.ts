import {expect,it} from 'vitest';
import {createTikTokPipe} from '../src/companion/tiktok-pipe';
import type {ChatEvent} from '../src/types/chat';
it('projects only normalized live packets on the private pipe and closes the driver once',()=>{
 const packets:unknown[]=[];let closed=0;
 let receive!:(event:ChatEvent)=>void;
 const owner=createTikTokPipe('creator',p=>packets.push(p),options=>{
  receive=options.onEvent;options.onStateChange?.('connected');
  return {channel:'creator',close(){closed++;}};
 });
 receive({type:'system',platform:'tiktok',channelName:'creator',origin:'live',timestamp:1,id:'like',data:{kind:'tiktok-like',count:20},raw:{private:'not on pipe'}});
 expect(packets).toEqual([{type:'state',state:'connected'},{type:'event',event:{type:'system',platform:'tiktok',channelName:'creator',origin:'live',timestamp:1,id:'like',data:{kind:'tiktok-like',count:20}}}]);
 owner.close();owner.close();
 receive({type:'follow',platform:'tiktok',channelName:'creator',origin:'live',timestamp:2});
 expect(closed).toBe(1);expect(packets).toHaveLength(2);
});
