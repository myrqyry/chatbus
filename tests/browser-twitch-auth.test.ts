import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {connectBrowserTwitchBroadcaster} from '../src/browser';
class Socket{
 static instances:Socket[]=[];
 onopen:unknown=null;onmessage:((e:{data:string})=>void)|null=null;onerror:unknown=null;onclose:unknown=null;
 closed=0;
 constructor(readonly url:string){Socket.instances.push(this);}
 close(){this.closed++;}
 emit(message:unknown){this.onmessage?.({data:JSON.stringify(message)});}
}
const identity={client_id:'public-client',user_id:'10',login:'garden',scopes:['user:read:chat','channel:read:polls'],expires_in:7200};
let validated:typeof identity|number,requests:{url:string;init?:RequestInit}[];
const handles:{close():void}[]=[];
beforeEach(()=>{
 vi.useFakeTimers();Socket.instances=[];validated={...identity};requests=[];
 vi.stubGlobal('WebSocket',Socket);
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=String(input);requests.push({url,init});
  if(url==='https://id.twitch.tv/oauth2/validate')return typeof validated==='number'?new Response('{}',{status:validated}):Response.json(validated);
  if(url.includes('/helix/users?'))return Response.json({data:[{id:'10',login:'garden'}]});
  if(url.endsWith('/helix/eventsub/subscriptions')&&init?.method==='POST'){
   const row=JSON.parse(String(init.body));return Response.json({data:[{...row,id:'sub-'+row.type,status:'enabled'}]},{status:202});
  }
  if(url.includes('/helix/polls'))return Response.json({data:[]});
  return Response.json({data:[],pagination:{}});
 }));
});
afterEach(()=>{handles.splice(0).forEach(h=>h.close());vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});
const start=(channel='garden')=>{
 const onEvent=vi.fn(),onError=vi.fn(),onStateChange=vi.fn(),onAuthorizationLost=vi.fn();
 const h=connectBrowserTwitchBroadcaster({channel,clientId:'public-client',accessToken:'synthetic-token',onEvent,onError,onStateChange,onAuthorizationLost});
 handles.push(h);return {h,onEvent,onError,onStateChange,onAuthorizationLost};
};
describe('browser authenticated broadcaster lifecycle',()=>{
 it('uses only the explicitly authorized owner and never returns the token',async()=>{
  const {h}=start('other');await vi.advanceTimersByTimeAsync(0);
  expect(Socket.instances).toHaveLength(0);expect(h).not.toHaveProperty('auth');
  const a=start('Garden');await vi.advanceTimersByTimeAsync(0);
  expect(Socket.instances).toHaveLength(1);
  Socket.instances[0]!.emit({metadata:{message_id:'welcome',message_type:'session_welcome',message_timestamp:new Date().toISOString()},payload:{session:{id:'s1',keepalive_timeout_seconds:7200}}});
  await vi.advanceTimersByTimeAsync(0);
  const posts=requests.filter(r=>r.init?.method==='POST').map(r=>JSON.parse(String(r.init?.body)));
  expect(posts.some(p=>p.type==='channel.poll.begin')).toBe(true);
  expect(posts.some(p=>p.type==='channel.channel_points_custom_reward_redemption.add')).toBe(false);
  expect(posts.every(p=>p.condition.broadcaster_user_id==='10')).toBe(true);
  expect(a.onStateChange).toHaveBeenCalledWith('connected');
 });
 it('revalidates within an hour and terminates on revoked authorization',async()=>{
  const a=start();await vi.advanceTimersByTimeAsync(0);
  validated=401;
  await vi.advanceTimersByTimeAsync(3600000);
  expect(requests.filter(r=>r.url.includes('/validate')).length).toBeGreaterThan(1);
  expect(a.onAuthorizationLost).toHaveBeenCalledOnce();expect(a.onStateChange).toHaveBeenLastCalledWith('error');
  expect(Socket.instances[0]?.closed).toBeGreaterThan(0);
  const before=requests.length;await vi.advanceTimersByTimeAsync(3600000);expect(requests).toHaveLength(before);
 });
 it('does not treat transient validation outage as revocation, but closes after a grant changes',async()=>{
  const a=start();await vi.advanceTimersByTimeAsync(0);
  Socket.instances[0]!.emit({metadata:{message_id:'welcome',message_type:'session_welcome',message_timestamp:new Date().toISOString()},payload:{session:{id:'s1',keepalive_timeout_seconds:7200}}});
  await vi.advanceTimersByTimeAsync(0);
  validated=503;
  await vi.advanceTimersByTimeAsync(3600100);
  expect(a.onAuthorizationLost).not.toHaveBeenCalled();
  expect(Socket.instances[0]?.closed).toBe(0);
  validated={...identity,scopes:['user:read:chat']};
  await vi.advanceTimersByTimeAsync(60000);
  expect(a.onAuthorizationLost).toHaveBeenCalledWith('changed');
  expect(Socket.instances[0]?.closed).toBeGreaterThan(0);
 });
 it('stops at expiry without requiring another request, and aborts startup on close',async()=>{
  validated={...identity,expires_in:2};const a=start();await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(2000);
  expect(a.onAuthorizationLost).toHaveBeenCalledOnce();expect(Socket.instances[0]?.closed).toBeGreaterThan(0);
  const b=start();b.h.close();await vi.advanceTimersByTimeAsync(0);expect(Socket.instances).toHaveLength(1);
 });
 it('rejects unexpected client identity and insufficient scope before socket startup',async()=>{
  validated={...identity,client_id:'wrong'};const a=start();await vi.advanceTimersByTimeAsync(0);
  expect(a.onAuthorizationLost).toHaveBeenCalledOnce();
  validated={...identity,scopes:[]};const b=start();await vi.advanceTimersByTimeAsync(0);
  expect(b.onAuthorizationLost).toHaveBeenCalledOnce();expect(Socket.instances).toHaveLength(0);
 });
});
