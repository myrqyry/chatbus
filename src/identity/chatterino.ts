import type {Badge,BadgeImage,EnrichmentResult} from '../types/identity';

const CATALOG='https://api.chatterino.com/badges';
const MAX_BYTES=512*1024;
const MAX_ROWS=64;
const MAX_MEMBERS=50_000;
const validId=(id:unknown):id is string=>typeof id==='string'&&/^[1-9][0-9]{0,19}$/.test(id);
function imageUrl(value:unknown):string|undefined{
 if(typeof value!=='string'||value.length>2048)return;
 try{const u=new URL(value);if(u.protocol==='https:'&&!u.username&&!u.password)return u.href;}catch{}
}
type Catalog=Map<string,Badge[]>;
function indexCatalog(input:unknown):Catalog{
 if(!input||typeof input!=='object'||!('badges' in input)||!Array.isArray(input.badges)||input.badges.length>MAX_ROWS)throw Error('Invalid Chatterino catalog');
 const index:Catalog=new Map();
 let members=0;
 for(const row of input.badges){
  if(!row||typeof row!=='object'||!Array.isArray(row.users)||typeof row.tooltip!=='string'||!row.tooltip.trim()||row.tooltip.length>160)continue;
  members+=row.users.length;
  if(members>MAX_MEMBERS)throw Error('Chatterino membership limit exceeded');
  const images:BadgeImage[]=[];
  for(const scale of [1,2,3]){
   const url=imageUrl(row['image'+scale]);if(url)images.push({url,scale});
  }
  if(!images.length)continue;
  // Catalog has no badge ID. Its image identity is stable across reorderings.
  const id=images[0]!.url;
  const badge:Badge={id,provider:'chatterino',scope:'user',title:row.tooltip,images};
  for(const user of row.users){
   if(!validId(user))continue;
   const list=index.get(user)??[];
   if(!list.some(b=>b.id===id))list.push(badge);
   index.set(user,list);
  }
 }
 return index;
}
async function fetchCatalog(fetcher:typeof fetch):Promise<Catalog>{
 const r=await fetcher(CATALOG,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok||!r.body||Number(r.headers.get('content-length'))>MAX_BYTES){
  await r.body?.cancel().catch(()=>{});throw Error('Chatterino catalog unavailable');
 }
 const reader=r.body.getReader(),decoder=new TextDecoder();
 let bytes=0,body='';
 try{
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   bytes+=value.byteLength;if(bytes>MAX_BYTES)throw Error('Chatterino catalog too large');
   body+=decoder.decode(value,{stream:true});
  }
  body+=decoder.decode();
 }finally{await reader.cancel().catch(()=>{});}
 return indexCatalog(JSON.parse(body));
}
/** Channel-independent catalog. One bounded request per runtime, not per user;
 * index only exact public Twitch IDs. No persistent store or artwork bundling. */
export function createChatterinoBadgeLoader(fetcher:typeof fetch=(input,init)=>fetch(input,init),now=Date.now){
 let cached:EnrichmentResult<Catalog>|undefined,expires=0,pending:Promise<EnrichmentResult<Catalog>>|undefined;
 function catalog(){
  if(pending)return pending;
  if(cached&&now()<expires)return Promise.resolve(cached);
  pending=fetchCatalog(fetcher).then(value=>({value,ok:true}),()=>({value:null,ok:false,error:'Chatterino badge catalog unavailable'})).then(result=>{
   cached=result;expires=now()+(result.ok?15*60_000:60_000);return result;
  }).finally(()=>{pending=undefined;});
  return pending;
 }
 return async (twitchUserId:string):Promise<EnrichmentResult<Badge[]>>=>{
  if(!validId(twitchUserId))return {ok:true,value:[]};
  const result=await catalog();
  if(!result.ok)return {ok:false,value:null,error:result.error};
  // Do not let consuming applications mutate the shared catalog.
  return {ok:true,value:(result.value?.get(twitchUserId)??[]).map(b=>({...b,images:b.images.map(i=>({...i}))}))};
 };
}
export const fetchChatterinoBadgesForUserDetailed=createChatterinoBadgeLoader();
