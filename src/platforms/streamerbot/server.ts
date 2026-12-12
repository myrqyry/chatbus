import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { ChatEvent } from '../../types/chat';

export interface CompatibilityRoom { channelName: string; channelId: string }
export interface CompatibilityOptions {
  room: CompatibilityRoom;
  password: string;
  port?: number;
  /** Exact trusted browser origins only. Native clients need no Origin header. */
  origins?: readonly string[];
}
const supported = ['ChatMessage'] as const;
const sha = (value: string) => createHash('sha256').update(value).digest('base64');
const record = (value: unknown): Record<string,unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : undefined;
const validText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');

/** A projection of normalized evidence, never raw provider frames. Unknown
 * fields are omitted instead of fabricating roles, emotes or account state. */
export function projectCompatibilityEvent(event: ChatEvent, room: CompatibilityRoom) {
  if (event.origin !== 'live' || event.platform !== 'twitch' ||
      event.channelName !== room.channelName || event.channelId !== room.channelId ||
      event.type !== 'message' || !validText(event.id,256) ||
      !Number.isSafeInteger(event.timestamp) || event.timestamp < 0 || event.timestamp > 8640000000000000) return null;
  const m = event.message, u = m?.user;
  if (!m || m.id !== event.id || m.platform !== event.platform ||
      m.channelId !== room.channelId || m.channelName !== room.channelName ||
      m.source || !u || u.platform !== 'twitch' || !validText(u.id,128) ||
      !validText(u.username,128) || !validText(m.text,8192) ||
      (event.user && event.user.id !== u.id)) return null;
  const createdAt = new Date(event.timestamp).toISOString();
  return {timeStamp:createdAt,event:{source:'Twitch',type:'ChatMessage'},data:{
    broadcaster:{id:room.channelId,login:room.channelName,type:'twitch'},
    user:{id:u.id,login:u.username,name:validText(u.displayName,256)?u.displayName:u.username,type:'twitch',
      color:validText(u.color,32)?u.color:undefined,subscribed:u.roles?.includes('subscriber')},
    messageId:m.id,text:m.text,createdAt,isTest:false,anonymous:false,
    isInSharedChat:false,isSharedChatHost:false,isFromSharedChatGuest:false,
    isReply:!!m.replyToMessageId,
    reply:m.replyToMessageId?{msgId:m.replyToMessageId,userId:m.reply?.parentUserId,userLogin:m.reply?.parentUsername}:null,
    meta:{isTest:false,firstMessage:m.traits?.firstMessage,isHighlighted:m.traits?.highlighted},
  }};
}

export async function createStreamerbotCompatibilityServer(options: CompatibilityOptions) {
  const room = {...options.room,channelName:options.room.channelName.trim().toLowerCase()};
  if (!/^[a-z0-9_]{1,25}$/.test(room.channelName) || !/^\d{1,32}$/.test(room.channelId) ||
      !validText(options.password,4096) || !options.password.trim()) throw Error('Invalid compatibility configuration');
  if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)) throw Error('Invalid compatibility port');
  const origins = new Set(options.origins ?? []);
  if (origins.size > 16 || [...origins].some(origin=>{
    try { const url=new URL(origin);return !['https:','http:'].includes(url.protocol)||url.origin!==origin; }catch{return true;}
  })) throw Error('Invalid compatibility origins');
  const server=createServer((_req,res)=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
  server.maxConnections=64;
  server.requestTimeout=5000;
  server.headersTimeout=5000;
  const wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
  let port=0,closed=false;
  const info={instanceId:randomUUID(),name:'Chatbus Compatibility',version:'1.0.7',source:'websocketServer',
    os:process.platform,mode:'headless',implementation:'chatbus-read-only'};
  type Session={authenticated:boolean;subscriptions:Set<string>;timer:ReturnType<typeof setTimeout>;count:number;window:number};
  const sessions=new Map<WebSocket,Session>();
  const seen=new Set<string>();
  const send=(ws:WebSocket,packet:unknown)=>{
    if(ws.readyState!==WebSocket.OPEN)return;
    const body=JSON.stringify(packet);
    if(Buffer.byteLength(body)>65536||ws.bufferedAmount>131072){ws.terminate();return;}
    ws.send(body,err=>{if(err)ws.terminate();});
  };
  server.on('upgrade',(req,socket,head)=>{
    if(closed || req.socket.remoteAddress!=='127.0.0.1' || req.url!=='/' ||
       req.headers.host!=='127.0.0.1:'+port || (req.headers.origin!==undefined&&!origins.has(req.headers.origin)) ||
       sessions.size>=32){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
  });
  wss.on('connection',ws=>{
    const salt=randomBytes(32).toString('base64'),challenge=randomBytes(32).toString('base64');
    const expected=Buffer.from(sha(sha(options.password+salt)+challenge));
    const session:Session={authenticated:false,subscriptions:new Set(),timer:setTimeout(()=>ws.terminate(),10000),count:0,window:Date.now()};
    sessions.set(ws,session);
    ws.on('close',()=>{clearTimeout(session.timer);sessions.delete(ws);});
    ws.on('error',()=>ws.terminate());
    send(ws,{request:'Hello',timestamp:new Date().toISOString(),session:randomUUID(),info,authentication:{salt,challenge}});
    ws.on('message',(raw,binary)=>{
      const now=Date.now();
      if(now-session.window>=1000){session.window=now;session.count=0;}
      if(binary||++session.count>32){ws.terminate();return;}
      let req:Record<string,unknown>|undefined;
      try{req=record(JSON.parse(raw.toString()));}catch{ws.close(1007);return;}
      if(!req || !validText(req.request,64) || (req.id!==undefined&&!validText(req.id,256))){ws.close(1008);return;}
      const reply=(status:'ok'|'error',data:object={})=>send(ws,{id:req!.id,status,...data});
      if(req.request==='Authenticate'){
        const actual=typeof req.authentication==='string'?Buffer.from(req.authentication):Buffer.alloc(0);
        if(session.authenticated||actual.length!==expected.length||!timingSafeEqual(actual,expected)){
          reply('error',{error:'Authentication failed'});ws.close(1008);return;
        }
        session.authenticated=true;clearTimeout(session.timer);reply('ok');return;
      }
      if(!session.authenticated){reply('error',{error:'Authentication required'});return;}
      if(req.request==='GetInfo'){reply('ok',{info});return;}
      // Pascal case supports the official client library's case-sensitive lookup.
      if(req.request==='GetEvents'){reply('ok',{events:{Twitch:[...supported]}});return;}
      if(req.request==='Subscribe'||req.request==='UnSubscribe'){
        const events=record(req.events);
        if(!events||Object.keys(events).length!==1||!Array.isArray(events.Twitch)||!events.Twitch.length||
            !events.Twitch.every(v=>supported.some(type=>type===v))){
          reply('error',{error:'Unsupported event subscription'});return;
        }
        for(const type of events.Twitch as string[]){
          if(req.request==='Subscribe')session.subscriptions.add(type);else session.subscriptions.delete(type);
        }
        reply('ok',{events:req.request==='Subscribe'?{Twitch:[...session.subscriptions]}:events.Twitch});return;
      }
      reply('error',{error:'Unsupported read-only compatibility request'});
    });
  });
  try {
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject);
      server.listen(options.port??8080,'127.0.0.1',()=>{server.off('error',reject);resolve();});
    });
  } catch(error) {wss.close();throw error;}
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Compatibility listener unavailable');
  port=address.port;
  let closing:Promise<void>|undefined;
  return {port,url:'ws://127.0.0.1:'+port+'/',
    publish(event:ChatEvent){
      if(closed)return;
      const frame=projectCompatibilityEvent(event,room);
      if(!frame||seen.has(frame.data.messageId))return;
      seen.add(frame.data.messageId);if(seen.size>4096)seen.delete(seen.values().next().value!);
      for(const [ws,s] of sessions)if(s.authenticated&&s.subscriptions.has('ChatMessage'))send(ws,frame);
    },
    close:()=>closing??=new Promise<void>(resolve=>{
      closed=true;for(const ws of sessions.keys())ws.terminate();wss.close();
      server.close(()=>resolve());server.closeAllConnections();
    }),
  };
}
