import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {COMPANION_STREAMERBOT_ENV,validateCompanionStreamerbotConfig,type CompanionStreamerbotConfig} from './streamerbot-config';
export type {CompanionStreamerbotConfig} from './streamerbot-config';
interface Endpoint {origin:string;token:string}
export interface CompanionLease extends Endpoint {
 /** Resolves if this child exits, including after a crash; reacquire to restart. */
 exited:Promise<void>;
 release():Promise<void>;
}
type Run={child:ChildProcessWithoutNullStreams;ready:Promise<Endpoint>;exited:Promise<void>;users:number;endpoint?:Endpoint;stopping?:Promise<void>};
export function createManagedCompanion(options:{entry:string;nodeExecutable?:string;startupMs?:number;streamerbot?:CompanionStreamerbotConfig}){
 if(!isAbsolute(options.entry))throw Error('Companion entry must be an absolute installed path');
 const startupMs=options.startupMs??10000;
 if(!Number.isFinite(startupMs)||startupMs<1||startupMs>60000)throw Error('Invalid startup deadline');
 const streamerbot=options.streamerbot===undefined?undefined:validateCompanionStreamerbotConfig(options.streamerbot);
 let current:Run|undefined,closed=false;
 function stop(run:Run):Promise<void>{
  if(run.stopping)return run.stopping;
  run.stopping=(async()=>{
   run.child.stdin.end();
   const kill=setTimeout(()=>run.child.kill('SIGKILL'),4000);kill.unref();
   try{await run.exited;}finally{clearTimeout(kill);}
  })();
  return run.stopping;
 }
 function start():Run{
  const env={...process.env};
  delete env[COMPANION_STREAMERBOT_ENV];
  if(streamerbot)env[COMPANION_STREAMERBOT_ENV]=JSON.stringify(streamerbot);
  const child=spawn(options.nodeExecutable??process.execPath,[options.entry],{stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false,env});
  let accept!:(value:Endpoint)=>void,reject!:(error:Error)=>void,exit!:()=>void;
  const ready=new Promise<Endpoint>((resolve,rejectReady)=>{accept=resolve;reject=rejectReady;});
  const exited=new Promise<void>(resolve=>{exit=resolve;});
  const run:Run={child,ready,exited,users:0};current=run;
  let line='',settled=false;
  const finishError=()=>{
   if(settled)return;settled=true;line='';clearTimeout(timer);reject(Error('Chatbus companion did not become ready'));
  };
  const timer=setTimeout(()=>{finishError();void stop(run);},startupMs);
  child.stdin.on('error',()=>{});
  child.stderr.resume(); // Drain without printing provider output or credentials.
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',(chunk:string)=>{
   if(settled)return;
   line+=chunk;
   if(line.length>4096){finishError();void stop(run);return;}
   const end=line.indexOf('\n');if(end<0)return;
   try{
    const data=JSON.parse(line.slice(0,end));line='';
    if(data.type!=='ready'||data.protocol!==1||typeof data.origin!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(data.origin)||Number(new URL(data.origin).port)>65535||typeof data.token!=='string'||! /^[a-f0-9]{64}$/.test(data.token))throw Error('Invalid readiness');
    settled=true;clearTimeout(timer);run.endpoint={origin:data.origin,token:data.token};accept(run.endpoint);
   }catch{finishError();void stop(run);}
  });
  let didExit=false;
  const markExited=()=>{
   if(didExit)return;didExit=true;finishError();run.endpoint=undefined;
   if(current===run)current=undefined;
   exit();
  };
  child.on('error',()=>{finishError();if(child.pid===undefined)markExited();});
  child.once('close',markExited);
  return run;
 }
 return {
  running:()=>!!current?.endpoint&&!current.stopping,
  async acquire():Promise<CompanionLease>{
   while(current?.stopping)await current.stopping;
   if(closed)throw Error('Companion manager closed');
   const run=current??start();run.users++;
   let endpoint:Endpoint;
   try{endpoint=await run.ready;if(closed||current!==run||run.stopping)throw Error('Companion stopped during startup');}
   catch(error){run.users--;await stop(run);throw error;}
   let released=false;
   return {...endpoint,exited:run.exited,async release(){
    if(released)return;released=true;run.users--;
    if(run.users===0)await stop(run);
   }};
  },
  async close(){closed=true;if(current)await stop(current);},
 };
}
