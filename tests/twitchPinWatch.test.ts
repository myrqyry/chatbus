import {describe,it,expect,vi,afterEach} from 'vitest';
import {createTwitchPinWatch} from '../src/platforms/twitch/pin-watch';
import type {ChatEvent} from '../src/types/chat';
const pin=(id='p'):ChatEvent=>({type:'message-pin',platform:'twitch',channelId:'1',channelName:'garden',timestamp:Date.now(),origin:'replay',data:{messageId:id,text:'Hello',username:'viewer'}});
const base={id:'1',login:'garden'};
afterEach(()=>vi.useRealTimers());
describe('Twitch pin watcher',()=>{
 it('refreshes current pins with bounded sequential polling, distinguishes failure and empty, stops cleanly',async()=>{
  vi.useFakeTimers();vi.setSystemTime(1000);
  const emit=vi.fn(),read=vi.fn().mockImplementationOnce(async()=>({ok:true,value:pin()})).mockResolvedValueOnce({ok:false,value:null}).mockResolvedValueOnce({ok:true,value:null});
  const w=createTwitchPinWatch(base,read,emit);
  w.start();w.start();await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(1);expect(emit.mock.calls[0]![0].type).toBe('message-pin');
  await vi.advanceTimersByTimeAsync(30000);expect(read).toHaveBeenCalledTimes(2);expect(emit).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60000);expect(read).toHaveBeenCalledTimes(3);expect(emit.mock.calls[1]![0]).toMatchObject({type:'message-unpin',origin:'replay'});
  w.stop();await vi.advanceTimersByTimeAsync(180000);expect(read).toHaveBeenCalledTimes(3);expect(vi.getTimerCount()).toBe(0);
 });
 it('ignores stale responses on delete and after disposal',async()=>{
  vi.useFakeTimers();
  let release!:(v:{ok:true,value:ChatEvent})=>void;
  const read=vi.fn().mockImplementationOnce(async()=>({ok:true,value:pin()})).mockImplementationOnce(()=>new Promise(r=>release=r)).mockImplementationOnce(async()=>({ok:true,value:pin('new')}));
  const emit=vi.fn(),w=createTwitchPinWatch(base,read,emit);
  w.start();await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(30000);
  w.deleted('p');release({ok:true,value:pin()});await vi.advanceTimersByTimeAsync(0);
  expect(emit.mock.calls.map(x=>x[0].type)).toEqual(['message-pin','message-unpin']);
  await vi.advanceTimersByTimeAsync(30000);expect(emit.mock.calls.at(-1)?.[0].data.messageId).toBe('new');
  w.stop();expect(vi.getTimerCount()).toBe(0);
 });
 it('aborts an active read and emits no stale result after stop',async()=>{
  vi.useFakeTimers();let release!:(v:{ok:true,value:ChatEvent})=>void;
  const read=vi.fn((_signal:AbortSignal)=>new Promise<{ok:true;value:ChatEvent}>(r=>release=r));
  const emit=vi.fn(),w=createTwitchPinWatch(base,read,emit);
  w.start();w.stop();expect(read.mock.calls[0]![0].aborted).toBe(true);
  release({ok:true,value:pin()});await vi.advanceTimersByTimeAsync(100000);
  expect(emit).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
 });
});
