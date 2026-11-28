// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {createCompanionRoomPool,resolveCompanionRoom} from '../src/companion/rooms';
import {createCompanionHost} from '../src/companion/host';
import {WebSocket} from 'ws';
import type {ChatEvent} from '../src/types/chat';
const event:ChatEvent={type:'message',platform:'kick',timestamp:1,id:'m1'};
const callbacks=()=>({onEvent:vi.fn(),onStateChange:vi.fn(),onError:vi.fn()});
describe('companion ownership',()=>{
 it('normalizes public targets while preserving case-sensitive YouTube video IDs',()=>{
  expect(resolveCompanionRoom({platform:'kick',target:'Garden'}).key).toBe('kick:garden');
  expect(resolveCompanionRoom({platform:'youtube',target:'jfKfPfyJRdk'}).key).toBe('youtube:jfKfPfyJRdk');
  expect(resolveCompanionRoom({platform:'tiktok',target:'@Example'}).key).toBe('tiktok:example');
  expect(()=>resolveCompanionRoom({platform:'youtube',target:'https://evil.example'})).toThrow();
 });
 it('shares a single provider handle across clients and closes on final release',async()=>{
  const closed=vi.fn(),start=vi.fn(async(_room,_signal,cb)=>{cb.onStateChange('connected');cb.onEvent(event);return {close:closed};});
  const pool=createCompanionRoomPool(start),a=callbacks(),b=callbacks();
  const room=resolveCompanionRoom({platform:'kick',target:'Garden'});
  const one=pool.subscribe(room,a),two=pool.subscribe(room,b);
  await vi.waitFor(()=>expect(a.onEvent).toHaveBeenCalledWith(event));
  expect(start).toHaveBeenCalledOnce();expect(b.onEvent).toHaveBeenCalledWith(event);
  const late=callbacks(),three=pool.subscribe(room,late);
  expect(late.onStateChange).toHaveBeenCalledWith('connected');expect(late.onEvent).not.toHaveBeenCalled();
  one.close();two.close();expect(closed).not.toHaveBeenCalled();three.close();expect(closed).toHaveBeenCalledOnce();pool.close();
 });
 it('aborts pending provider setup and closes a late handle',async()=>{
  let finish!:(v:{close:()=>void})=>void;let signal!:AbortSignal;
  const close=vi.fn(),pool=createCompanionRoomPool((_room,s)=>{signal=s;return new Promise(r=>{finish=r;});});
  const h=pool.subscribe(resolveCompanionRoom({platform:'kick',target:'garden'}),callbacks());
  await vi.waitFor(()=>expect(finish).toBeDefined());h.close();expect(signal.aborted).toBe(true);
  finish({close});await vi.waitFor(()=>expect(close).toHaveBeenCalledOnce());pool.close();
 });
 it('rejects unauthenticated upgrades and shares authenticated clients over actual sockets',async()=>{
  const start=vi.fn(async(_room,_signal,cb)=>{cb.onStateChange('connected');return {close:vi.fn()};});
  const host=await createCompanionHost({start});
  const url=host.origin.replace('http:','ws:')+'/api/chatbus/live';
  const open=(token:string,origin=host.origin)=>new WebSocket(url,{headers:{Origin:origin,Authorization:'Bearer '+token}});
  const rejected=(ws:WebSocket)=>new Promise<number>((resolve,reject)=>{ws.once('unexpected-response',(_req,res)=>{res.resume();resolve(res.statusCode!);});ws.once('error',reject);});
  try{
   expect(await rejected(open('wrong'))).toBe(403);
   expect(await rejected(open(host.token,'https://evil.example'))).toBe(403);
   expect(start).not.toHaveBeenCalled();
   const a=open(host.token),b=open(host.token);
   const connected=(ws:WebSocket)=>new Promise<void>((resolve,reject)=>{ws.on('message',raw=>{const p=JSON.parse(String(raw));if(p.type==='ready')ws.send(JSON.stringify({type:'connect',platform:'kick',target:'Garden'}));if(p.state==='connected')resolve();});ws.once('error',reject);});
   await Promise.all([connected(a),connected(b)]);expect(start).toHaveBeenCalledOnce();
   a.terminate();b.terminate();
  }finally{await host.close();}
 });
});
