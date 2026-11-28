import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {attachChatbusRelayServer} from '../relay/server';
import {createNodeChatBus} from '../platforms/youtube/innertube';
import {createCompanionRoomPool,resolveCompanionRoom,type StartRoom} from './rooms';
const startProvider:StartRoom=async(room,signal,cb)=>{
 const bus=createNodeChatBus({onEvent:cb.onEvent,onError:cb.onError,onConnectionStateChange:s=>cb.onStateChange(s.state)});
 try{
  const handle=await bus.connect({...room.spec,options:{...room.spec.options,signal}} as typeof room.spec);
  return {close(){handle.close();bus.close();}};
 }catch(error){bus.close();throw error;}
};
export async function createCompanionHost(options:{start?:StartRoom}={}){
 const token=randomBytes(32).toString('hex'),expected=Buffer.from('Bearer '+token);
 const pool=createCompanionRoomPool(options.start??startProvider);
 const server=createServer((_req,res)=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
 server.requestTimeout=5000;server.headersTimeout=5000;server.maxConnections=256;
 let origin='';
 const relay=attachChatbusRelayServer({server,
  authorizeUpgrade(req){
   const actual=Buffer.from(req.headers.authorization??'');
   return req.socket.remoteAddress==='127.0.0.1'&&req.headers.host===new URL(origin).host&&req.headers.origin===origin&&actual.length===expected.length&&timingSafeEqual(actual,expected);
  },
  resolveConnection:request=>resolveCompanionRoom(request).spec,
  connect:async(spec,callbacks)=>{
   const target=spec.platform==='youtube'&&spec.transport==='innertube'?spec.options.liveId:spec.platform==='youtube'?undefined:spec.options.channel;
   if(!target)throw Error('Invalid companion room');
   return pool.subscribe(resolveCompanionRoom({platform:spec.platform,target}),callbacks);
  },
 });
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});}
 catch(error){relay.close();pool.close();throw error;}
 const address=server.address();if(!address||typeof address==='string')throw Error('Companion listener unavailable');
 origin='http://127.0.0.1:'+address.port;
 let closing:Promise<void>|undefined;
 return {origin,token,close:()=>closing??=new Promise<void>(resolve=>{
  relay.close();pool.close();server.close(()=>resolve());server.closeAllConnections();
 })};
}
