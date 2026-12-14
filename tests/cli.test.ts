import {describe,it,expect,vi} from 'vitest';
import {runCli, type CliIO} from '../src/cli/main';
import {createTestMessageEvent} from '../src/testing/events';
import {PassThrough} from 'node:stream';
async function run(args:string[],data='',extras:Partial<CliIO>={}) {
 const out:string[]=[],err:string[]=[];
 const stdin=new PassThrough();stdin.end(data);
 const code=await runCli(args,{env:{},isTTY:false,stdin,stdout:s=>out.push(s),stderr:s=>err.push(s),...extras});
 const text=out.join('');
 return {code,text,err:err.join(''),body:text?JSON.parse(text):null};
}
describe('CLI contract',()=>{
 it('discovers commands and parses flags on either side',async()=>{
  expect((await run([])).body.data.commands).toBeDefined();
  expect((await run(['--json','parse','hello world'])).body.data).toEqual([{type:'text',text:'hello world'}]);
  expect((await run(['--format','json','schema','kick','history'])).body.ok).toBe(true);
 });
 it('rejects invalid options and projection paths before side effects',async()=>{
  for(const args of [['--bogus','--json'],['parse','hi','--limit','1'],['parse','hi','--format','ndjson'],['parse','hi','--fields','__proto__.polluted'],['parse','hi','--pretty','--format','ndjson'],['parse','hi','--json','--format','human']]){
   expect((await run(args)).code).toBe(2);
  }
  expect(({} as Record<string,unknown>).polluted).toBeUndefined();
 });
 it('never assumes piped input; validates replay and preserves provenance',async()=>{
  expect((await run(['signal'])).code).toBe(2);
  const event=createTestMessageEvent({text:'hello'});
  const replay=await run(['signal','--input','-','--received-at','123'],JSON.stringify(event));
  expect(replay.body.data.source.origin).toBe('test');
  expect((await run(['signal','--input','-'],'null')).code).toBe(2);
  const result=await run(['normalize','twitch-irc','--channel','garden','--input','-'],'@id=1;tmi-sent-ts=123 :fox!fox@fox PRIVMSG #garden :hello');
  expect(result.body.data.origin).toBe('replay');
 });
 it('requires confirmation in human and robot mode, and previews actual inventory without writing',async()=>{
  const calls:string[]=[];
  const fetcher=vi.fn(async(_url:unknown,init?:RequestInit)=>{
   calls.push(init?.method??'GET');
   return Response.json({data:[{id:'owned',event:'channel.followed',version:1,method:'webhook',broadcaster_user_id:1},{id:'foreign',event:'channel.followed',version:1,method:'webhook',broadcaster_user_id:2}]});
  }) as typeof fetch;
  const extras={env:{KICK_APP_ACCESS_TOKEN:'fixture'},fetcher};
  expect((await run(['kick','webhooks','remove','--broadcaster','1','--ids','owned'], '',extras)).code).toBe(6);
  expect((await run(['kick','webhooks','remove','--broadcaster','1','--ids','owned','--format','human'], '',extras)).code).toBe(6);
  const r=await run(['kick','webhooks','remove','--broadcaster','1','--ids','owned,foreign','--dry-run'],'',extras);
  expect(r.body.data).toMatchObject({plannedRemove:['owned'],notOwned:['foreign']});
  const c=await run(['kick','webhooks','reconcile','--broadcaster','1','--events','channel.followed,chat.message.sent','--dry-run'],'',extras);
  expect(c.body.data).toMatchObject({plannedCreate:['chat.message.sent']});
  expect(calls).toEqual(['GET','GET']);
 });
});

describe('bounded listener',()=>{
 it('closes a handle which arrives after the deadline, with a single terminal packet',async()=>{
  const output:string[]=[],close=vi.fn();
  const code=await runCli(['listen','kick','garden','--duration','100'],{
   env:{},isTTY:false,stdin:new PassThrough(),stdout:s=>output.push(s),stderr:()=>{},
   connect:async(_p,_t,c)=>{
    await new Promise(r=>setTimeout(r,150));
    expect(c.signal.aborted).toBe(true);
    c.onEvent(createTestMessageEvent());
    return {close};
   }
  });
  expect(code).toBe(0);
  expect(close).toHaveBeenCalledOnce();
  expect(output.map(s=>JSON.parse(s))).toEqual([{type:'done',reason:'duration_elapsed',count:0}]);
 });
 it('retains packet types while projecting events, stops at the exact limit',async()=>{
  const output:string[]=[],close=vi.fn();
  const code=await runCli(['listen','twitch-irc','garden','--limit','1','--fields','message.text'],{
   env:{},isTTY:false,stdin:new PassThrough(),stdout:s=>output.push(s),stderr:()=>{},
   connect:async(_p,_t,c)=>{
    c.onStateChange('connected');
    c.onEvent(createTestMessageEvent({text:'first'}));
    c.onEvent(createTestMessageEvent({text:'second'}));
    return {close};
   }
  });
  const packets=output.map(s=>JSON.parse(s));
  expect(code).toBe(0);expect(close).toHaveBeenCalledOnce();
  expect(packets.map(p=>p.type)).toEqual(['state','event','done']);
  expect(packets[1].event).toEqual({message:{text:'first'}});
  expect(packets[2]).toMatchObject({count:1,reason:'limit_reached'});
 });
});

it('normalizes bounded multi-frame inputs and retains nested NDJSON envelopes',async()=>{
 const frame=(id:string,text:string)=>'@id='+id+';tmi-sent-ts=123 :fox!fox@fox PRIVMSG #garden :'+text;
 const r=await run(['normalize','twitch-irc','--channel','garden','--input','-','--limit','1','--offset','1'],frame('1','one')+'\n'+frame('2','two'));
 expect(r.body.data).toHaveLength(1);
 expect(r.body.data[0].message.text).toBe('two');
 expect(r.body.meta).toMatchObject({total:2,returned:1,offset:1});
 const out:string[]=[];const stdin=new PassThrough();
 stdin.end(JSON.stringify(createTestMessageEvent({text:'a'}))+'\n'+JSON.stringify(createTestMessageEvent({text:'b'})));
 expect(await runCli(['signal','--input','-','--format','ndjson','--fields','message.text'],{env:{},isTTY:false,stdin,stdout:s=>out.push(s),stderr:()=>{}})).toBe(0);
 expect(out.map(s=>JSON.parse(s))).toEqual([{ok:true,data:{message:{text:'a'}}},{ok:true,data:{message:{text:'b'}}}]);
});

it('describes argument types and protects named secrets in offline evidence',async()=>{
 const schema=await run(['schema','listen']);
 expect(schema.body.data.command.arguments).toEqual(['platform','target']);
 expect(schema.body.data.command.options.duration).toMatchObject({type:'string',min:100,max:3600000});
 const e=createTestMessageEvent({raw:{access_token:'fixture-private',other:'kept'}});
 const r=await run(['timeline','--input','-'],JSON.stringify([e]));
 expect(r.text).not.toContain('fixture-private');
 expect(r.body.data[0].event.raw).toEqual({other:'kept'});
});
