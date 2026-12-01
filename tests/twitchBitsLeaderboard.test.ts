import {describe,it,expect,vi} from 'vitest';
import {fetchTwitchBitsLeaderboard,createTwitchBitsWatch} from '../src/platforms/twitch/bits-leaderboard';
import {toSocialSignal} from '../src/index';
const auth={userId:'1',clientId:'client',accessToken:'fixture',scopes:['bits:read']},channel={id:'1',login:'garden'};
const row={user_id:'2',user_login:'viewer',user_name:'Viewer',rank:1,score:250};
const response=()=>Response.json({data:[row],total:1,date_range:{started_at:'',ended_at:''}});
describe('authorized Bits leaderboard',()=>{
 it('uses the authenticated owner, no broadcaster_id or user_id query, no cheer measurement',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>response());
  const event=await fetchTwitchBitsLeaderboard(auth,channel,{fetcher,now:()=>1000});
  expect(fetcher).toHaveBeenCalledWith('https://api.twitch.tv/helix/bits/leaderboard?count=10&period=all',expect.objectContaining({credentials:'omit',redirect:'error',headers:expect.objectContaining({Authorization:'Bearer fixture'})}));
  const signal=toSocialSignal(event!);
  expect(signal).toMatchObject({event:{type:'bits-leaderboard'},source:{origin:'replay'},leaderboard:{period:'all',entries:[{rank:1,name:'Viewer',bits:250}]}});
  expect(signal.measurements).toBeUndefined();
  expect(JSON.stringify(signal)).not.toContain('fixture');
 });
 it('rejects missing permission, foreign channel, invalid dates, malformed ranks and oversized results',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>response());
  expect(await fetchTwitchBitsLeaderboard({...auth,scopes:[]},channel,{fetcher})).toBeNull();
  expect(await fetchTwitchBitsLeaderboard(auth,{...channel,id:'9'},{fetcher})).toBeNull();
  expect(await fetchTwitchBitsLeaderboard(auth,channel,{fetcher,period:'week'})).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  expect(await fetchTwitchBitsLeaderboard(auth,channel,{fetcher:async()=>Response.json({data:[{...row,rank:0}],total:1})})).toBeNull();
  expect(await fetchTwitchBitsLeaderboard(auth,channel,{fetcher:async()=>Response.json({data:[],total:0})})).toMatchObject({data:{entries:[]}});
 });
 it('supports explicit provider reporting dates, without guessing local time',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>response());
  await fetchTwitchBitsLeaderboard(auth,channel,{fetcher,period:'month',startedAt:'2026-11-01T08:00:00Z',count:25});
  const q=new URL(String(fetcher.mock.calls[0]![0])).searchParams;
  expect(Object.fromEntries(q)).toEqual({count:'25',period:'month',started_at:'2026-11-01T08:00:00Z'});
 });
 it('polls sequentially and cancels stale results on stop',async()=>{
  vi.useFakeTimers();
  try{
   const event=await fetchTwitchBitsLeaderboard(auth,channel,{fetcher:async()=>response()});
   let finish!:(value:typeof event)=>void;
   const read=vi.fn<(signal:AbortSignal)=>Promise<typeof event>>().mockResolvedValueOnce(event).mockImplementationOnce(()=>new Promise(r=>finish=r));
   const emit=vi.fn(),watch=createTwitchBitsWatch(read,emit);
   watch.start();watch.start();await vi.advanceTimersByTimeAsync(0);
   expect(emit).toHaveBeenCalledTimes(1);
   await vi.advanceTimersByTimeAsync(120000);expect(read).toHaveBeenCalledTimes(2);
   watch.stop();expect(read.mock.calls[1]![0].aborted).toBe(true);
   finish(event);await vi.advanceTimersByTimeAsync(600000);
   expect(emit).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
  }finally{vi.useRealTimers();}
 });
});
