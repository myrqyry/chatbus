import {parseArgs} from 'node:util';
import {open,lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createRequire} from 'node:module';
import {parseMessageFragments} from '../messages/parse';
import {isChatEvent} from '../testing/events';
import {ChatTimeline} from '../timeline';
import {toSocialSignal} from '../social/signal';
import {fetchChannelEmotesDetailed} from '../emotes/loader';
import {fetchGlobalSevenTv,fetchKickChannelSevenTv} from '../emotes/sevenTv';
import {mergeCandidates} from '../emotes/registry';
import {planTwitchCapabilities,TWITCH_CAPABILITY_REGISTRY,type TwitchCapabilityId} from '../platforms/twitch/capabilities';
import {parseTwitchIrcLine,normalizeTwitchIrcFrame,connectTwitchIrcChat} from '../platforms/twitch/irc';
import {parseTwitchEventSubFrame} from '../platforms/twitch/protocol';
import {normalizeTwitchEventSubNotification} from '../platforms/twitch/normalize';
import {resolveKickChannel} from '../platforms/kick/channel';
import {fetchKickRecentMessages} from '../platforms/kick/history';
import {parseKickPusherFrame} from '../platforms/kick/protocol';
import {normalizeKickEvent} from '../platforms/kick/normalize';
import {connectKickChat} from '../platforms/kick/connect';
import {KICK_OFFICIAL_EVENTS,type KickOfficialEventType} from '../platforms/kick/official-events';
import {reconcileKickWebhookSubscriptions,removeKickWebhookSubscriptions} from '../platforms/kick/subscriptions';
import {normalizeYouTubeLiveChatMessage} from '../platforms/youtube/normalize';
import {connectYouTubeInnertubeChat} from '../platforms/youtube/innertube';
import {normalizeStreamlabsPayload} from '../platforms/streamlabs/normalize';
import {normalizeStreamerbotEvent} from '../platforms/streamerbot/normalize';
import {normalizeTikTokChannel,normalizeTikTokEvent,connectTikTokChat} from '../platforms/tiktok/index';
import {getLocalChatbusRelayStatus} from '../relay/status';
import type {ChatEvent,ChatPlatform,NativeEmoteSpan} from '../types/chat';
import type {EmoteSet} from '../types/emotes';
import type {Readable} from 'node:stream';

export interface CliIO {
 env:NodeJS.ProcessEnv;isTTY:boolean;stdin:Readable;
 stdout:(s:string)=>void;stderr:(s:string)=>void;fetcher?:typeof fetch;
 // An owned connection seam for deterministic lifecycle tests, not CLI input.
 connect?:typeof connect;
 isBackpressured?:()=>boolean;
}
type Mode='human'|'json'|'ndjson';
class CliError extends Error {
 constructor(readonly code:string,message:string,readonly exit:number=2,readonly retryable=false){super(message);}
}
function bad(message:string):never {throw new CliError('INVALID_ARGUMENT',message);}
function invalid():never {throw new CliError('INVALID_INPUT','Input is malformed or unsupported.');}
const commands=[
 ['emotes',1,'Fetch emote catalog','platform bypass-cache providers limit offset'],
 ['parse',1,'Parse text fragments','emotes-file native-spans'],
 ['normalize',1,'Normalize raw platform frames','input channel channel-id platform video-id kind received-at limit offset'],
 ['timeline',0,'Reduce validated chat events','input limit offset include-deleted platform channel-id'],
 ['signal',0,'Project social evidence','input connection-id received-at limit offset'],
 ['twitch plan',0,'Plan Twitch capability grants','broadcaster user capabilities scopes'],
 ['kick resolve',1,'Resolve Kick channel',''],
 ['kick history',1,'Read recent Kick messages','limit offset'],
 ['kick webhooks reconcile',0,'Reconcile host-owned webhooks','broadcaster events dry-run yes force'],
 ['kick webhooks remove',0,'Remove explicit host-owned subscriptions','broadcaster ids dry-run yes force'],
 ['listen',2,'Bounded live read-only stream','limit duration signal'],
 ['doctor',0,'Check runtime and loopback relay','relay-url'],
 ['schema',-1,'Describe commands',''],
] as const;
const globalFlags='json format pretty fields no-color verbose help version'.split(' ');
const bools=new Set('json pretty no-color verbose help version bypass-cache providers include-deleted dry-run yes force signal'.split(' '));
const allFlags=[...new Set([...globalFlags,...commands.flatMap(c=>c[3].split(' ').filter(Boolean))])];
const options=Object.fromEntries(allFlags.map(k=>[k,{type:bools.has(k)?'boolean' as const:'string' as const,...(k==='help'?{short:'h'}:k==='version'?{short:'V'}:{})}]));
const quick='chatbus — livestream chat, emotes, normalization, and replay CLI\nUsage: chatbus <command> [subcommand] [flags]\n'+commands.map(c=>'  '+c[0].padEnd(25)+c[2]).join('\n')+'\nRun chatbus schema <command> for arguments and flags.';
const version='0.1.0';
const operandsByCommand:Record<string,string[]>={
 emotes:['channel'],parse:['text'],normalize:['platform'],'kick resolve':['channel'],
 'kick history':['channel'],listen:['platform','target'],schema:['command?']
};
const requiredByCommand:Record<string,string[]>={
 normalize:['input'],timeline:['input'],signal:['input'],'twitch plan':['broadcaster','user','capabilities'],
 'kick webhooks reconcile':['broadcaster','events'],'kick webhooks remove':['broadcaster','ids']
};
const enumByFlag:Record<string,string[]>={
 format:['human','json','ndjson'],platform:['twitch','kick','youtube','tiktok','custom'],
 kind:['chat','gift','follow','streamEnd','like','share','member']
};
function describeCommand(c:typeof commands[number]){
 const flags=[...globalFlags,...c[3].split(' ').filter(Boolean)];
 const commandOptions=Object.fromEntries(flags.map(k=>{
  const bounds=k==='duration'?{min:100,max:3600000,default:30000}:
    k==='limit'?{min:1,max:c[0]==='listen'?100000:c[0]==='kick history'?50:10000,default:c[0]==='listen'?100000:c[0]==='kick history'?20:50}:
    k==='offset'?{min:0,max:c[0]==='kick history'?50:100000,default:0}:{};
  const choices=k==='platform'&&c[0]==='emotes'?['twitch','kick']:enumByFlag[k];
  return [k,{...options[k],...(requiredByCommand[c[0]]?.includes(k)?{required:true}:{}),...(choices?{enum:choices}:{}),...bounds}];
 }));
 return {name:c[0],operands:c[1],arguments:operandsByCommand[c[0]]??[],summary:c[2],flags,options:commandOptions,
   streaming:['listen','normalize','signal'].includes(c[0]),mutating:c[0].startsWith('kick webhooks '),
   ...(c[0]==='normalize'?{platforms:['twitch-eventsub','twitch-irc','kick','youtube','streamlabs','streamerbot','tiktok']}:
      c[0]==='listen'?{platforms:['twitch-irc','kick','youtube-innertube','tiktok']}:{}),
   ...(c[0].startsWith('kick webhooks ')?{confirmation:'--yes or --dry-run'}:{})};
}

function modeBeforeParse(argv:readonly string[],io:CliIO):Mode {
 let mode:Mode|undefined,pretty=false;
 for(let i=0;i<argv.length;i++){
  const v=argv[i]!;
  if(v==='--')break;
  if(v==='--json')mode='json';
  else if(v==='--pretty')pretty=true;
  else if(v==='--format'||v.startsWith('--format=')){
   const next=v==='--format'?argv[i+1]:v.slice(9);
   if(next==='json'||next==='human'||next==='ndjson'){mode=next;if(v==='--format')i++;}
  }else if(v.startsWith('--')&&!v.includes('=')&&options[v.slice(2)]?.type==='string'&&argv[i+1]&&!argv[i+1]!.startsWith('--'))i++;
 }
 return mode??(pretty||io.env.CHATBUS_ROBOT==='1'||['1','true'].includes(io.env.CI??'')||!io.isTTY?'json':'human');
}
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function json(s:string):unknown {try{return JSON.parse(s);}catch{return invalid();}}
function paths(raw:unknown):string[]{
 if(raw===undefined)return [];
 const result=String(raw).split(',').map(s=>s.trim());
 if(result.length>64||new Set(result).size!==result.length||result.some(p=>!p||p.length>256||p.split('.').some(k=>!k||['__proto__','prototype','constructor'].includes(k))))bad('Invalid field projection.');
 if(result.some(p=>result.some(q=>p!==q&&q.startsWith(p+'.'))))bad('Overlapping field paths.');
 return result;
}
function project(v:unknown,fields:string[]):unknown {
 if(!fields.length)return v;
 if(Array.isArray(v))return v.map(row=>project(row,fields));
 const out:Record<string,unknown>=Object.create(null);
 for(const path of fields){
  let cur:unknown=v;
  for(const key of path.split('.')){
   if(!cur||typeof cur!=='object'||!Object.hasOwn(cur,key))bad('Unknown field path.');
   cur=(cur as Record<string,unknown>)[key];
  }
  const segments=path.split('.');let dest=out;
  for(const key of segments.slice(0,-1)){
   if(!Object.hasOwn(dest,key))dest[key]=Object.create(null);
   dest=dest[key] as Record<string,unknown>;
  }
  dest[segments.at(-1)!]=cur;
 }
 return out;
}
// Credentials are not data intended for an agent. Preserve other raw event fields.
function redact(key:string,value:unknown):unknown {
 if(/^(?:authorization|access[_-]?token|refresh[_-]?token|app[_-]?access[_-]?token|client[_-]?secret|api[_-]?key|password|token|cookie|set-cookie|secret)$/i.test(key))return undefined;
 return value;
}
function encode(value:unknown,pretty=false):string {return JSON.stringify(value,redact,pretty?2:undefined);}
function errorFor(e:unknown):CliError {
 if(e instanceof CliError)return e;
 const status=record(e)?e.status:undefined;
 if(status===401||status===403)return new CliError('AUTH_REQUIRED','Upstream authorization rejected.',3);
 if(status===404)return new CliError('RESOURCE_NOT_FOUND','Upstream resource not found.',4);
 if(status===408||status===429||(typeof status==='number'&&status>=500)||e instanceof TypeError||e instanceof DOMException)return new CliError('NETWORK_ERROR','Upstream request failed or timed out.',5,true);
 return new CliError('RUNTIME_ERROR','Operation failed.',1);
}
async function input(path:string,io:CliIO):Promise<string>{
 const cap=10*1024*1024;
 let file:Awaited<ReturnType<typeof open>>|undefined;
 try{
  if(path!=='-'){
   try{const st=await lstat(path);if(!st.isFile()||st.size>cap)return invalid();file=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')throw new CliError('RESOURCE_NOT_FOUND','Input file not found.',4);return invalid();}
   const stat=await file.stat();if(!stat.isFile()||stat.size>cap)return invalid();
  }
  const stream=file?file.createReadStream({autoClose:false}):io.stdin;
  let size=0;const chunks:Buffer[]=[];
  for await(const c of stream){const b=Buffer.isBuffer(c)?c:Buffer.from(c);size+=b.length;if(size>cap)return invalid();chunks.push(b);}
  return Buffer.concat(chunks,size).toString('utf8');
 }finally{await file?.close();}
}
function events(raw:string):ChatEvent[]{
 let v:unknown;
 try{v=JSON.parse(raw);}catch{v=raw.trim().split(/\r?\n/).filter(Boolean).map(json);}
 const rows=Array.isArray(v)?v:[v];
 if(rows.length>10000||!rows.every(isChatEvent)||rows.some(e=>!Number.isSafeInteger(e.timestamp)||e.timestamp<0))return invalid();
 return rows;
}
function replay(e:ChatEvent):ChatEvent{return {...e,origin:'replay'};}
type Callbacks={signal:AbortSignal;onEvent:(e:ChatEvent)=>void;onStateChange:(s:string)=>void;onError:(e:Error)=>void};
async function connect(platform:string,target:string,c:Callbacks):Promise<{close():void}>{
 if(platform==='twitch-irc')return connectTwitchIrcChat({channel:target,...c});
 if(platform==='kick')return connectKickChat({channel:target,emitInitialHistory:false,...c});
 if(platform==='youtube-innertube')return connectYouTubeInnertubeChat({...(target.startsWith('@')?{handle:target}:target.startsWith('UC')?{channelId:target}:{liveId:target}),...c});
 return connectTikTokChat({channel:target,...c});
}
async function listen(platform:string,target:string,limit:number,duration:number,asSignal:boolean,fields:string[],io:CliIO):Promise<number>{
 const controller=new AbortController();let handle:{close():void}|undefined,count=0,done=false,connected=false,exit=0,reason='duration_elapsed';
 const send=(packet:unknown)=>io.stdout(encode(packet)+'\n');
 let finish!:()=>void;
 const ended=new Promise<void>(resolve=>{finish=resolve;});
 const stop=(r:string,c=0)=>{if(done)return;done=true;reason=r;exit=c;controller.abort();try{handle?.close();}catch{}finish();};
 const onSig=()=>stop('signal',130);
 const timer=setTimeout(()=>stop('duration_elapsed'),duration);
 process.once('SIGINT',onSig);process.once('SIGTERM',onSig);
 const onError=()=>{if(!done)send({type:'error',error:{code:'NETWORK_ERROR',message:'Live transport reported a failure.',retryable:true}});};
 const startup=Promise.resolve().then(()=>(io.connect??connect)(platform,target,{
  signal:controller.signal,
  onEvent:e=>{if(done)return;if(io.isBackpressured?.()){send({type:'error',error:{code:'OUTPUT_BACKPRESSURE',message:'Output consumer is too slow.',retryable:false}});stop('error',1);return;}try{const packet=asSignal?{type:'signal',signal:project(toSocialSignal(e),fields)}:{type:'event',event:project(e,fields)};send(packet);count++;if(count>=limit)stop('limit_reached');}catch{send({type:'error',error:{code:'INVALID_ARGUMENT',message:'Event projection failed.',retryable:false}});stop('error',2);}},
  onStateChange:s=>{if(done)return;send({type:'state',state:s,platform,target,ts:Date.now()});if(s==='connected')connected=true;else if(s==='error'){onError();stop('error',5);}else if(s==='disconnected'){if(!connected){onError();stop('error',5);}else stop('disconnected');}},
  onError,
 })).then(h=>{handle=h;if(done)h.close();}).catch(()=>{if(!done){onError();stop('error',5);}});
 try{await ended;
  // Abort pending setup first; allow the late handle a bounded teardown window.
  let grace:ReturnType<typeof setTimeout>|undefined;
  await Promise.race([startup,new Promise<void>(r=>{grace=setTimeout(r,250);})]);clearTimeout(grace);
  send({type:'done',reason,count});return exit;
 }finally{clearTimeout(timer);process.off('SIGINT',onSig);process.off('SIGTERM',onSig);}
}
export async function runCli(argv:readonly string[],io:CliIO):Promise<number>{
 let mode=modeBeforeParse(argv,io),pretty=false;
 const write=(v:unknown)=>io.stdout(encode(v,pretty&&mode!=='ndjson')+'\n');
 try{
  // Built-in strict parsing also recognizes --name=value and --.
  const p=parseArgs({args:[...argv],options,strict:true,allowPositionals:true,tokens:true});
  const v=p.values as Record<string,string|boolean|undefined>,pos=p.positionals;
  const seen=new Set<string>();for(const t of p.tokens)if(t.kind==='option'){if(seen.has(t.name))bad('Repeated option.');seen.add(t.name);}
  const get=(k:string,fallback='')=>typeof v[k]==='string'?v[k] as string:fallback;
  const has=(k:string)=>v[k]===true;
  const need=(k:string)=>{const s=get(k);if(!s.trim())bad('Missing --'+k+'.');return s;};
  const int=(k:string,def:number,min:number,max:number)=>{if(v[k]===undefined)return def;const s=get(k);const n=Number(s);if(!/^\d+$/.test(s)||!Number.isSafeInteger(n)||n<min||n>max)bad('Invalid --'+k+'.');return n;};
  const csv=(k:string)=>{const rows=need(k).split(',').map(s=>s.trim());if(rows.some(s=>!s)||rows.length>100)bad('Invalid --'+k+'.');return [...new Set(rows)];};
  if(v.format!==undefined&&!['human','json','ndjson'].includes(get('format')))bad('Invalid output format.');
  if(has('json')&&v.format!==undefined&&v.format!=='json')bad('Conflicting output modes.');
  if(has('pretty')&&v.format!==undefined&&v.format!=='json')bad('Pretty output requires JSON.');
  pretty=has('pretty');
  const fields=paths(v.fields);
  const success=(data:unknown,meta?:unknown)=>{const value=project(data,fields);if(mode==='ndjson'){for(const row of Array.isArray(value)?value:[value])write({ok:true,data:row});}else if(mode==='human'){io.stdout(encode(value,true)+'\n');}else write({ok:true,data:value,...(meta?{meta}:{})});return 0;};
  const page=(rows:unknown[],max=10000,def=50)=>{
   const offset=int('offset',0,0,100000),limit=int('limit',def,1,max),slice=rows.slice(offset,offset+limit);
   return {slice,meta:{total:rows.length,returned:slice.length,offset,truncated:offset+slice.length<rows.length}};
  };
  const list=(rows:unknown[],max=10000,def=50)=>{const p=page(rows,max,def);return success(p.slice,p.meta);};
  const schema=commands.map(describeCommand);
  const command=[...commands].sort((a,b)=>b[0].length-a[0].length).find(c=>c[0].split(' ').every((t,i)=>pos[i]===t));
  if(!pos.length){
   if(Object.keys(v).some(k=>!globalFlags.includes(k)))bad('Command required.');
   if(mode==='ndjson')bad('NDJSON requires a streaming command.');
   if(mode==='human'){io.stdout((has('version')?'chatbus '+version:quick)+'\n');return 0;}
   return success({name:'chatbus',version,...(has('version')?{}:{commands:has('help')?schema:schema.map(({name,summary})=>({name,summary}))})});
  }
  if(!command)bad('Unknown command.');
  const name=command[0],operands=pos.slice(name.split(' ').length);
  const allowed=new Set([...globalFlags,...command[3].split(' ').filter(Boolean)]);
  if(Object.keys(v).some(k=>!allowed.has(k)))bad('Option not supported by this command.');
  if(mode==='ndjson'&&!['normalize','signal','listen'].includes(name))bad('NDJSON is not supported by this command.');
  if(name==='listen'&&has('pretty'))bad('Pretty output is not supported for live streams.');
  if(has('help'))return success(schema.find(c=>c.name===name));
  if(has('version'))return success({name:'chatbus',version});
  if(command[1]>=0&&operands.length!==command[1])bad('Incorrect operand count.');
  if(operands.some(s=>!s.trim()))bad('Empty operand.');
  if(v.limit!==undefined)int('limit',50,1,name==='kick history'?50:name==='listen'?100000:10000);
  if(v.offset!==undefined)int('offset',0,0,name==='kick history'?50:100000);
  if(has('verbose'))io.stderr('[chatbus] '+name+'\n');
  const read=()=>input(need('input'),io),target=operands[0]??'';
  const deadline=()=>AbortSignal.timeout(30000);
  switch(name){
   case 'schema':{const q=operands.join(' ');const found=schema.find(c=>c.name===q);if(q&&!found)throw new CliError('RESOURCE_NOT_FOUND','Unknown schema command.',4);return success(q?{command:found}:{name:'chatbus',version,commands:schema,exitCodes:{success:0,runtime:1,usage:2,auth:3,notFound:4,network:5,confirmation:6,interrupted:130}});}
   case 'parse':{
    let emotes:EmoteSet|undefined,nativeEmotes:NativeEmoteSpan[]|undefined;
    if(v['emotes-file']!==undefined){const x=json(await input(need('emotes-file'),io));if(!record(x)||Object.values(x).some(e=>!record(e)||typeof e.code!=='string'||typeof e.id!=='string'||typeof e.url!=='string'||typeof e.zeroWidth!=='boolean'||typeof e.provider!=='string'))return invalid();emotes=x as EmoteSet;}
    if(v['native-spans']!==undefined){const x=json(get('native-spans'));if(!Array.isArray(x)||x.some(e=>!record(e)||typeof e.id!=='string'||!Number.isSafeInteger(e.start)||!Number.isSafeInteger(e.end)||Number(e.start)<0||Number(e.end)<Number(e.start)||Number(e.end)>=target.length))return invalid();nativeEmotes=x as NativeEmoteSpan[];}
    return success(parseMessageFragments(target,{emotes,nativeEmotes}));
   }
   case 'normalize':{
    if(!['twitch-irc','twitch-eventsub','kick','youtube','streamlabs','streamerbot','tiktok'].includes(target))bad('Unsupported normalization platform.');
    const channel=get('channel'),channelId=get('channel-id'),receivedAt=int('received-at',0,0,Number.MAX_SAFE_INTEGER);
    if(target==='twitch-irc'&&!channel)bad('--channel is required.');
    if(v.kind!==undefined&&target!=='tiktok')bad('--kind is only for TikTok.');
    if((v.platform!==undefined||v['video-id']!==undefined)&&target!=='streamerbot')bad('Platform and video-id context are only for Streamer.bot.');
    if(target==='streamerbot'&&(!['twitch','kick','youtube'].includes(get('platform','twitch'))||!channel||!channelId))bad('Require channel, channel-id and supported platform.');
    const kind=get('kind');
    if(target==='tiktok'&&(!['chat','gift','follow','streamEnd','like','share','member'].includes(kind)||!channel))bad('Require TikTok channel and supported --kind.');
    const raw=await read(),context={channelName:channel||undefined,channelId:channelId||undefined,now:()=>receivedAt};
    // IRC is newline-framed; other inputs accept one JSON object, array,
    // or NDJSON. Streamlabs owns its batch envelope semantics.
    let frames:unknown[];
    let batch=false;
    if(target==='twitch-irc'){frames=raw.split(/\r?\n/).filter(line=>line.trim());batch=frames.length!==1;}
    else{
     let value:unknown;try{value=JSON.parse(raw);}catch{value=raw.trim().split(/\r?\n/).filter(Boolean).map(json);}
     batch=Array.isArray(value);
     frames=target==='streamlabs'?[value]:Array.isArray(value)?value:[value];
    }
    if(!frames.length||frames.length>10000)return invalid();
    const results:ChatEvent[]=[];
    try{
     for(const frame of frames){
      let result:ChatEvent|null|ChatEvent[];
      if(target==='twitch-irc'){const f=parseTwitchIrcLine(String(frame));result=f?normalizeTwitchIrcFrame(f,{channel,now:()=>receivedAt}):null;}
      else if(target==='twitch-eventsub'){const f=parseTwitchEventSubFrame(JSON.stringify(frame));result=f?normalizeTwitchEventSubNotification(f,context):null;}
      else if(target==='kick'){const f=parseKickPusherFrame(JSON.stringify(frame));result=f?normalizeKickEvent(f,context):null;}
      else if(target==='youtube'){result=normalizeYouTubeLiveChatMessage(frame as Parameters<typeof normalizeYouTubeLiveChatMessage>[0],context);}
      else if(target==='streamlabs'){const r=normalizeStreamlabsPayload(frame,{channelName:channel||undefined,timestamp:receivedAt});if(r.unknown.some(x=>x.reason==='invalid-envelope'||x.reason==='invalid-message'))return invalid();result=r.events;batch=true;}
      else if(target==='streamerbot'){result=normalizeStreamerbotEvent(frame,{platform:get('platform','twitch') as 'twitch'|'kick'|'youtube',channelName:channel,channelId,videoId:get('video-id')||undefined});}
      else{result=normalizeTikTokEvent(kind as Parameters<typeof normalizeTikTokEvent>[0],frame,{channel:normalizeTikTokChannel(channel),roomId:channelId||undefined,receivedAt});}
      if(result)results.push(...(Array.isArray(result)?result:[result]).map(replay));
      if(results.length>10000)return invalid();
     }
    }catch(e){if(e instanceof CliError)throw e;return invalid();}
    if(!results.length&&target!=='streamlabs')return invalid();
    if(batch||v.limit!==undefined||v.offset!==undefined)return list(results);
    return success(results[0]);
   }
   case 'timeline':{
    const rows=events(await read());const platform=get('platform');if(platform&&!['twitch','kick','youtube','tiktok','custom'].includes(platform))bad('Unsupported platform.');
    const t=new ChatTimeline({limit:Math.max(1,rows.length)});t.applyMany(rows.map(e=>e.origin?e:replay(e)));
    return list(t.snapshot({includeDeleted:has('include-deleted'),platform:platform as ChatPlatform||undefined,channelId:get('channel-id')||undefined}));
   }
   case 'signal':{
    const raw=await read(),rows=events(raw);
    const mapped=rows.map(e=>toSocialSignal(e.origin?e:replay(e),{connectionId:get('connection-id')||undefined,receivedAtMs:int('received-at',e.timestamp,0,Number.MAX_SAFE_INTEGER)}));
    if(mapped.length===1&&!raw.trimStart().startsWith('[')&&v.limit===undefined&&v.offset===undefined)return success(mapped[0]);
    return list(mapped);
   }
   case 'twitch plan':{const caps=csv('capabilities');if(caps.some(c=>!Object.hasOwn(TWITCH_CAPABILITY_REGISTRY,c)))bad('Unsupported capability.');return success(planTwitchCapabilities(caps as TwitchCapabilityId[],{broadcasterUserId:need('broadcaster'),userId:need('user'),scopes:get('scopes').split(',').filter(Boolean)}));}
   case 'emotes':{
    const platform=get('platform','twitch');if(!['twitch','kick'].includes(platform))bad('Unsupported emote platform.');int('limit',50,1,10000);int('offset',0,0,100000);
    let rows:unknown[],complete:boolean,providers:unknown[];
    if(platform==='kick'){const c=await resolveKickChannel(target,{signal:deadline()});const r=await Promise.all([fetchGlobalSevenTv(),...(c.userId?[fetchKickChannelSevenTv(c.userId)]:[])]);rows=Object.values(mergeCandidates(r.flatMap(x=>x.candidates)));providers=r.map(x=>x.status);complete=Boolean(c.userId)&&r.every(x=>x.status.ok);}
    else{const r=await fetchChannelEmotesDetailed(target,{bypassCache:has('bypass-cache'),signal:deadline()});rows=Object.values(r.emotes);complete=r.complete;providers=r.providers;}
    const p=page(rows);if(has('providers')){const data={emotes:project(p.slice,fields),complete,providers:providers.map(x=>record(x)?{provider:x.provider,scope:x.scope,ok:x.ok,count:x.count}:x)};if(mode==='human')io.stdout(encode(data,true)+'\n');else write({ok:true,data,meta:p.meta});return 0;}
    return success(p.slice,{...p.meta,complete});
   }
   case 'kick resolve':{const c=await resolveKickChannel(target,{signal:deadline()});return success({channelName:c.channelName,channelId:c.channelId,chatroomId:c.chatroomId,userId:c.userId});}
   case 'kick history':{const limit=int('limit',20,1,50),offset=int('offset',0,0,50);const c=await resolveKickChannel(target,{signal:deadline()});const rows=await fetchKickRecentMessages(c,{limit:50,signal:deadline()});const end=Math.max(0,rows.length-offset),slice=rows.slice(Math.max(0,end-limit),end);return success(slice,{total:rows.length,returned:slice.length,offset,truncated:end>slice.length});}
   case 'kick webhooks reconcile':case 'kick webhooks remove':{
    const dry=has('dry-run');if(!dry&&!has('yes')&&!has('force'))throw new CliError('CONFIRMATION_REQUIRED','Use --dry-run or --yes.',6);
    const broadcasterId=need('broadcaster');if(!/^[1-9]\d*$/.test(broadcasterId)||!Number.isSafeInteger(Number(broadcasterId)))bad('Invalid broadcaster ID.');
    const token=io.env.KICK_APP_ACCESS_TOKEN?.trim();if(!token)throw new CliError('AUTH_REQUIRED','KICK_APP_ACCESS_TOKEN is required.',3);
    const common={appAccessToken:token,broadcasterId,fetcher:io.fetcher,signal:deadline(),dryRun:dry};
    if(name.endsWith('reconcile')){const e=csv('events');if(e.some(x=>!KICK_OFFICIAL_EVENTS.includes(x as KickOfficialEventType)))bad('Unknown Kick event.');const r=await reconcileKickWebhookSubscriptions({...common,events:e as KickOfficialEventType[]});return success(dry?{dryRun:true,plannedCreate:r.missing,alreadyActive:r.active}:r);}
    const ids=csv('ids');if(ids.some(x=>!/^[-A-Za-z0-9_]{1,128}$/.test(x)))bad('Invalid subscription ID.');const r=await removeKickWebhookSubscriptions({...common,ids});return success(dry?{dryRun:true,plannedRemove:r.remaining,notOwned:r.notOwned}:r);
   }
   case 'doctor':{
    let url:URL;try{url=new URL(get('relay-url','http://127.0.0.1:3000'));}catch{return bad('Invalid relay URL.');}
    if(url.protocol!=='http:'||!['127.0.0.1','[::1]','localhost'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)bad('Relay URL must be a loopback HTTP origin.');
    const req=createRequire(import.meta.url);const dependencies=Object.fromEntries(['ws','youtube-chat-next','tiktok-live-connector'].map(k=>{try{return [k,Boolean(req.resolve(k))];}catch{return [k,false];}}));
    const localRelay=await getLocalChatbusRelayStatus((p,init)=>(io.fetcher??fetch)(new URL(String(p),url),{...init,redirect:'error'}));
    return success({nodeVersion:process.version,dependencies,localRelay});
   }
   case 'listen':{
    if(!['twitch-irc','kick','youtube-innertube','tiktok'].includes(target))bad('Unsupported listen platform.');
    const t=operands[1]!;
    if(target==='twitch-irc'&&!/^#?[A-Za-z0-9_]{1,25}$/.test(t))bad('Invalid Twitch channel.');
    if(target==='kick'&&!/^[A-Za-z0-9_-]{1,40}$/.test(t))bad('Invalid Kick channel.');
    if(target==='youtube-innertube'&&!/^(@[A-Za-z0-9_.-]{1,100}|UC[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{11})$/.test(t))bad('Invalid YouTube target.');
    if(target==='tiktok'){try{normalizeTikTokChannel(t);}catch{return bad('Invalid TikTok target.');}}
    return listen(target,t,int('limit',100000,1,100000),int('duration',30000,100,3600000),has('signal'),fields,io);
   }
  }
  return bad('Unsupported command.');
 }catch(e){
  const err=e instanceof Error&&('code'in e)&&String(e.code).startsWith('ERR_PARSE_ARGS')?new CliError('INVALID_ARGUMENT','Invalid command flags.'):errorFor(e);
  if(mode==='human')io.stderr('Error ['+err.code+']: '+err.message+'\n');
  else write({ok:false,error:{code:err.code,message:err.message,retryable:err.retryable}});
  return err.exit;
 }
}
