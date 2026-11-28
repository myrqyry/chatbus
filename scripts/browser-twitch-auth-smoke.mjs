// Actual browser bundle, native cross-origin HTTP and fixture EventSub socket.
// No real credentials; no application server is required in production.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_ENTRY??resolve('../neural-field-notes/node_modules/playwright/index.mjs')).href);
const token='synthetic-fixture-not-a-real-token',client='fixture-public-client';
const requests=[],errors=[],posts=[];
const app=createServer(async(req,res)=>{
 if(req.url==='/chatbus.mjs'){res.setHeader('Content-Type','text/javascript');res.end(await readFile('dist-browser/chatbus.mjs'));return;}
 res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Browser EventSub test</title>');
});
await new Promise(r=>app.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+app.address().port;
const api=createServer(async(req,res)=>{
 res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Access-Control-Allow-Headers','authorization,client-id,content-type');
 res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
 res.setHeader('Content-Type','application/json');
 if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
 const url=new URL(req.url,'http://localhost'),path=url.pathname;
 requests.push({path,auth:req.headers.authorization===('OAuth '+token)||req.headers.authorization===('Bearer '+token),origin:req.headers.origin,leak:url.search.includes(token)});
 if(path==='/oauth2/validate'){res.end(JSON.stringify({client_id:client,user_id:'10',login:'garden',scopes:['user:read:chat','channel:read:polls'],expires_in:7200}));return;}
 if(path==='/helix/eventsub/subscriptions'&&req.method==='POST'){
  let data='';for await(const chunk of req)data+=chunk;
  const body=JSON.parse(data);posts.push(body);
  res.writeHead(202);res.end(JSON.stringify({data:[{...body,id:'sub-'+body.type,status:'enabled'}]}));return;
 }
 if(path==='/helix/polls'){res.end(JSON.stringify({data:[{id:'p1',status:'ACTIVE',title:'Choose',choices:[{id:'a',title:'Left',votes:4}],started_at:new Date().toISOString(),duration:120}]}));return;}
 res.end(JSON.stringify({data:[],pagination:{}}));
});
await new Promise(r=>api.listen(0,'127.0.0.1',r));
const apiOrigin='http://127.0.0.1:'+api.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.BROWSER_BIN??'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 const page=await browser.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 let sockets=0;
 await page.routeWebSocket(/wss:\/\/eventsub\.wss\.twitch\.tv\/ws/,ws=>{
  sockets++;
  ws.send(JSON.stringify({metadata:{message_id:'welcome',message_type:'session_welcome',message_timestamp:new Date().toISOString()},payload:{session:{id:'fixture-session',keepalive_timeout_seconds:30}}}));
 });
 await page.goto(origin);
 await page.evaluate(async({token,client,apiOrigin})=>{
  const native=fetch.bind(window);
  window.fetch=(input,init)=>native(String(input).replace(/^https:\/\/(id|api)\.twitch\.tv/,apiOrigin),init);
  const mod=await import('/chatbus.mjs');
  window.states=[];window.signals=[];
  window.connection=mod.connectBrowserTwitchBroadcaster({channel:'garden',clientId:client,accessToken:token,onEvent:event=>window.signals.push(mod.toSocialSignal(event)),onStateChange:state=>window.states.push(state)});
 },{token,client,apiOrigin});
 await page.waitForFunction(()=>window.states.includes('connected')&&window.signals.some(s=>s.event.type==='poll'&&s.source.origin==='replay'));
 assert.equal(sockets,1);assert.ok(posts.some(p=>p.type==='channel.poll.begin'));
 assert.ok(posts.every(p=>p.condition.broadcaster_user_id==='10'&&p.transport.session_id==='fixture-session'));
 assert.ok(!posts.some(p=>p.type==='channel.channel_points_custom_reward_redemption.add'));
 assert.ok(requests.every(r=>r.auth&&r.origin===origin&&!r.leak));
 const state=await page.evaluate(()=>({signals:window.signals,local:localStorage.length,session:sessionStorage.length,handle:Object.keys(window.connection)}));
 assert.ok(!JSON.stringify(state).includes(token));assert.equal(state.local,0);assert.equal(state.session,0);assert.deepEqual(state.handle,['close']);
 await page.evaluate(()=>window.connection.close());
 assert.deepEqual(errors,[]);
 console.log('PASS: built browser ESM, native CORS requests, owner-scoped subscriptions, current poll hydration, no credential persistence or URL leakage');
}finally{await browser?.close();app.close();api.close();}
