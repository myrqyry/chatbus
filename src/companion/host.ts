import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {attachResolvedChatbusRelayServer} from '../relay/server';
import {createNodeChatBus} from '../platforms/youtube/innertube';
import {createCompanionRoomPool,resolveCompanionRoom,type StartRoom} from './rooms';
import {connectStreamerbot} from '../platforms/streamerbot';
import {matchesStreamerbotRoom,validateCompanionStreamerbotConfig,type CompanionStreamerbotConfig} from './streamerbot-config';
const startProvider=(streamerbot?:CompanionStreamerbotConfig):StartRoom=>async(room,signal,cb)=>{
 if(room.kind==='streamerbot'){
  if(!streamerbot||!matchesStreamerbotRoom(streamerbot,room.platform,room.target))throw Error('Streamer.bot room not configured');
  // Legacy consumers may interpret missing origin as live. Do not relay
  // unlabelled or unauthenticated evidence onto a mixed-use event bus.
  return connectStreamerbot({...streamerbot,signal,
   onEvent:event=>{if(event.origin==='live')cb.onEvent(event);},
   onStateChange:cb.onStateChange,onError:cb.onError});
 }
 const bus=createNodeChatBus({onEvent:cb.onEvent,onError:cb.onError,onConnectionStateChange:s=>cb.onStateChange(s.state)});
 try{
  const handle=await bus.connect({...room.spec,options:{...room.spec.options,signal}} as typeof room.spec);
  return {close(){handle.close();bus.close();}};
 }catch(error){bus.close();throw error;}
};
export async function createCompanionHost(options:{start?:StartRoom;streamerbot?:CompanionStreamerbotConfig}={}){
 const streamerbot=options.streamerbot===undefined?undefined:validateCompanionStreamerbotConfig(options.streamerbot);
 const token=randomBytes(32).toString('hex'),expected=Buffer.from('Bearer '+token);
 const pool=createCompanionRoomPool(options.start??startProvider(streamerbot));
 const server=createServer((_req,res)=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
 server.requestTimeout=5000;server.headersTimeout=5000;server.maxConnections=256;
 let origin='';
 const relay=attachResolvedChatbusRelayServer({server,
  authorizeUpgrade(req){
   const actual=Buffer.from(req.headers.authorization??'');
   return req.socket.remoteAddress==='127.0.0.1'&&req.headers.host===new URL(origin).host&&req.headers.origin===origin&&actual.length===expected.length&&timingSafeEqual(actual,expected);
  },
  resolveConnection:request=>resolveCompanionRoom(request,streamerbot),
  connect:async(room,callbacks)=>pool.subscribe(room,callbacks),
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
