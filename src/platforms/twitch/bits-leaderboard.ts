import type {ChatEvent} from '../../types/chat';
import type {TwitchAuth,TwitchResolvedChannel} from './types';
import type {TwitchCurrentChatStateOptions} from './current-chat-state';
export type BitsLeaderboardPeriod='day'|'week'|'month'|'year'|'all';
export interface BitsLeaderboardEntry {rank:number;name:string;bits:number}
export interface BitsLeaderboardEvidence {period:BitsLeaderboardPeriod;entries:BitsLeaderboardEntry[];startedAt?:string;endedAt?:string}
export interface BitsLeaderboardOptions extends TwitchCurrentChatStateOptions {period?:BitsLeaderboardPeriod;count?:number;startedAt?:string}
const periods=new Set(['day','week','month','year','all']);
const validDate=(s:unknown):s is string=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s));
const integer=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
/** Validate a public presentation projection, not raw identities or transactions. */
export function validateBitsLeaderboard(value:unknown):BitsLeaderboardEvidence|null{
 if(!value||typeof value!=='object')return null;
 const v=value as Partial<BitsLeaderboardEvidence>;
 if(!v.period||!periods.has(v.period)||!Array.isArray(v.entries)||v.entries.length>100)return null;
 const entries:BitsLeaderboardEntry[]=[];let previousRank=0;
 for(const e of v.entries){
  if(!e||!integer(e.rank)||e.rank<=previousRank||!integer(e.bits)||typeof e.name!=='string'||!e.name.trim()||e.name.length>64)return null;
  previousRank=e.rank;entries.push({rank:e.rank,name:e.name,bits:e.bits});
 }
 return {period:v.period,entries,...(validDate(v.startedAt)?{startedAt:v.startedAt}:{}),...(validDate(v.endedAt)?{endedAt:v.endedAt}:{})};
}
/** Helix infers the broadcaster from the token; never query another owner.
 * Non-lifetime periods require an explicit RFC3339 reporting date. */
export async function fetchTwitchBitsLeaderboard(auth:TwitchAuth,channel:TwitchResolvedChannel,options:BitsLeaderboardOptions={}):Promise<ChatEvent|null>{
 const period=options.period??'all',count=options.count??10;
 if(!auth.userId||auth.userId!==channel.id||!auth.clientId||!auth.accessToken||!auth.scopes?.includes('bits:read')||options.signal?.aborted||!periods.has(period)||!integer(count)||count<1||count>100||period!=='all'&&!validDate(options.startedAt))return null;
 const url=new URL('https://api.twitch.tv/helix/bits/leaderboard');
 url.searchParams.set('count',String(count));url.searchParams.set('period',period);
 if(period!=='all')url.searchParams.set('started_at',options.startedAt!);
 const controller=new AbortController(),abort=()=>controller.abort();
 options.signal?.addEventListener('abort',abort,{once:true});
 const timer=setTimeout(abort,5000);
 try{
  const r=await (options.fetcher??fetch)(url.href,{headers:{'Client-Id':auth.clientId,Authorization:'Bearer '+auth.accessToken},credentials:'omit',redirect:'error',signal:controller.signal});
  if(!r.ok||!r.body){await r.body?.cancel().catch(()=>{});return null;}
  const reader=r.body.getReader(),decoder=new TextDecoder();let bytes=0,body='';
  try{
   for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>128*1024)return null;body+=decoder.decode(value,{stream:true});}
   body+=decoder.decode();
  }finally{await reader.cancel().catch(()=>{});}
  if(controller.signal.aborted)return null;
  const p=JSON.parse(body);
  if(!Array.isArray(p?.data)||p.data.length>count||p.total!==p.data.length)return null;
  const evidence=validateBitsLeaderboard({period,entries:p.data.map((e:Record<string,unknown>)=>({rank:e?.rank,name:e?.user_name,bits:e?.score})),startedAt:p.date_range?.started_at,endedAt:p.date_range?.ended_at});
  return evidence?{type:'bits-leaderboard',platform:'twitch',channelId:channel.id,channelName:channel.login,timestamp:options.now?.()??Date.now(),origin:'replay',data:evidence}:null;
 }catch{return null;}finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
}
/** Owner connection owns one sequential reader, not one per widget. */
export function createTwitchBitsWatch(read:(signal:AbortSignal)=>Promise<ChatEvent|null>,emit:(event:ChatEvent)=>void){
 let controller:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined,failures=0;
 async function poll(owner:AbortController){
  try{
   const event=await read(owner.signal);
   if(controller!==owner||owner.signal.aborted)return;
   failures=event?0:Math.min(2,failures+1);
   if(event)emit(event);
  }catch{failures=Math.min(2,failures+1);}
  finally{if(controller===owner&&!owner.signal.aborted)timer=setTimeout(()=>{timer=undefined;void poll(owner);},120000*2**failures);}
 }
 return {start(){if(controller)return;controller=new AbortController();failures=0;void poll(controller);},stop(){const owner=controller;controller=undefined;owner?.abort();clearTimeout(timer);timer=undefined;}};
}
