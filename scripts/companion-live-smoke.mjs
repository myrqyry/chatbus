// Developer smoke only: no manual service startup or persistent state.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {WebSocket} from 'ws';
import {createManagedCompanion} from '../dist/companion-launcher.mjs';
const channel=process.env.CHATBUS_SMOKE_KICK??'gaules';
assert.match(channel,/^[a-z0-9_-]{1,100}$/);
const manager=createManagedCompanion({entry:resolve('dist/companion.mjs')});
const sockets=[];
try{
 assert.equal(manager.running(),false);
 const [a,b]=await Promise.all([manager.acquire(),manager.acquire()]);
 assert.equal(a.origin,b.origin);assert.equal(a.token,b.token);
 function connect(lease){
  const ws=new WebSocket(lease.origin.replace('http:','ws:')+'/api/chatbus/live',{headers:{Origin:lease.origin,Authorization:'Bearer '+lease.token}});
  sockets.push(ws);
  const seen=new Set();
  ws.on('error',()=>{});
  ws.on('message',raw=>{
   const packet=JSON.parse(String(raw));
   if(packet.type==='ready')ws.send(JSON.stringify({type:'connect',protocol:1,platform:'kick',target:channel}));
   if(packet.type==='state')console.log('source state:',packet.state);
   if(packet.type==='event'&&packet.event.type==='message'&&packet.event.message?.id)seen.add(packet.event.message.id);
  });
  return {ws,seen};
 }
 const x=connect(a),y=connect(b);
 async function until(check,ms=35000){
  const end=Date.now()+ms;
  while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,200));}
  throw Error('Live chat timeout (channel may be inactive)');
 }
 await until(()=>[...x.seen].some(id=>y.seen.has(id)));
 const previous=new Set(y.seen);
 x.ws.terminate();await a.release();
 assert.equal(manager.running(),true);
 await until(()=>[...y.seen].some(id=>!previous.has(id)));
 y.ws.terminate();await b.release();
 assert.equal(manager.running(),false);
 console.log('PASS: built child starts on demand, real Kick chat shared across native clients, surviving source, final release stops process');
}finally{for(const ws of sockets)ws.terminate();await manager.close();}
