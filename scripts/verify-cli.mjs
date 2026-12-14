import {strict as assert} from 'node:assert';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
const cli=process.argv[2]??fileURLToPath(new URL('../dist/cli.mjs',import.meta.url));
const fixture=fileURLToPath(new URL('../tests/fixtures/cli/irc-preload.mjs',import.meta.url));
const env={...process.env,CHATBUS_ROBOT:'1',KICK_APP_ACCESS_TOKEN:''};
function run(args,input='',code=0){
 const r=spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8',timeout:5000,env});
 assert.equal(r.status,code,JSON.stringify({args,error:String(r.error??''),stdout:r.stdout,stderr:r.stderr}));
 assert.equal(r.stderr,'');return JSON.parse(r.stdout);
}
assert.equal(run([]).ok,true);
assert.equal(run(['--version','--json']).data.name,'chatbus');
assert.equal(run(['--bogus','--json'],'',2).error.code,'INVALID_ARGUMENT');
assert.deepEqual(run(['parse','hello']).data,[{type:'text',text:'hello'}]);
assert.equal(run(['kick','webhooks','remove','--broadcaster','1','--ids','fixture'],'',6).error.code,'CONFIRMATION_REQUIRED');
assert.equal(run(['kick','webhooks','remove','--broadcaster','1','--ids','fixture','--dry-run'],'',3).error.code,'AUTH_REQUIRED');
assert.equal(run(['signal'],'',2).error.code,'INVALID_ARGUMENT');
const normal=run(['normalize','twitch-irc','--channel','garden','--input','-'],'@id=1;tmi-sent-ts=123 :fox!fox@fox PRIVMSG #garden :hello');
assert.equal(normal.data.origin,'replay');
assert.equal(run(['signal','--input','-'],JSON.stringify(normal.data)).data.source.origin,'replay');
const stream=spawnSync(process.execPath,['--import',fixture,cli,'listen','twitch-irc','garden','--limit','2','--duration','2000'],{encoding:'utf8',env,timeout:5000});
assert.equal(stream.status,0,stream.stdout+stream.stderr);
const packets=stream.stdout.trim().split('\n').map(JSON.parse);
assert.equal(packets.at(-1).reason,'limit_reached');
assert.equal(packets.at(-1).count,2);
assert(packets.some(p=>p.event?.message?.text==='Hello fixture'&&p.event.origin==='live'));
// A real subprocess receives SIGTERM while the controlled transport is connected.
if(process.platform!=='win32'){
 const result=await new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,['--import',fixture,cli,'listen','twitch-irc','garden','--duration','10000'],{env});
  let out='',err='',signaled=false;
  const timer=setTimeout(()=>{p.kill('SIGKILL');reject(Error('interrupt smoke timeout'));},5000);
  p.stdout.on('data',b=>{
   out+=b;
   if(!signaled&&out.includes('"state":"connected"')){signaled=true;p.kill('SIGTERM');}
  });
  p.stderr.on('data',b=>err+=b);
  p.on('error',e=>{clearTimeout(timer);reject(e);});
  p.on('close',(code,signal)=>{clearTimeout(timer);resolve({code,signal,out,err,signaled});});
 });
 assert.equal(result.signaled,true);
 assert.equal(result.code,130,result.out+result.err);
 assert.equal(result.signal,null);
 const rows=result.out.trim().split('\n').map(JSON.parse);
 assert.equal(rows.filter(p=>p.type==='done').length,1);
 assert.equal(rows.at(-1).reason,'signal');
}
const server=createServer((req,res)=>{
 assert.equal(req.url,'/api/chatbus/status');
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({available:true,protocol:1,platforms:['twitch']}));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 const result=await new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,[cli,'doctor','--relay-url','http://127.0.0.1:'+server.address().port],{env});
  let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);
  const timer=setTimeout(()=>{p.kill();reject(Error('doctor timeout'));},5000);
  p.on('error',reject);p.on('close',code=>{clearTimeout(timer);if(code!==0)reject(Error(err+out));else resolve(JSON.parse(out));});
 });
 assert.equal(result.data.localRelay.available,true);
}finally{await new Promise(r=>server.close(r));}
console.log('Chatbus executable contract PASS (offline input, real loopback HTTP, controlled IRC transport)');
