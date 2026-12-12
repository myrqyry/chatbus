import { describe, it, expect, vi } from 'vitest';
import { StreamerbotClient } from '@streamerbot/client';
import { WebSocket } from 'ws';
import { createHash } from 'node:crypto';
import { createStreamerbotCompatibilityServer } from '../src/platforms/streamerbot/server';
import type { ChatEvent } from '../src/types/chat';

const room = { channelName:'example', channelId:'42' };
const password = 'fixture-password';
const user = { platform:'twitch' as const, id:'123', username:'alice', displayName:'Alice', roles:['subscriber'] };
const message = { platform:'twitch' as const, channelName:'example', channelId:'42', id:'m1', user, text:'hello', timestamp:Date.now(), fragments:[] };
const event:ChatEvent = {...message,type:'message',origin:'live',message,raw:{secret:'never-forward'}};

describe('read-only compatibility server',()=>{
 it('works with the official SDK, scopes live events, and refuses action requests',async()=>{
  const server=await createStreamerbotCompatibilityServer({room,password,port:0});
  const received:unknown[]=[];
  const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password,immediate:false,autoReconnect:false,logger:null});
  client.on('Twitch.ChatMessage',payload=>received.push(payload));
  try{
   await client.connect();
   await vi.waitFor(()=>expect(client.authenticated).toBe(true));
   const subscription=await client.subscribe({Twitch:['ChatMessage']});
   expect(subscription.status).toBe('ok');
   expect((await client.getInfo()).info.name).toBe('Chatbus Compatibility');
   await expect(client.request({request:'DoAction',action:{id:'anything'}})).rejects.toThrow();
   await expect(client.request({request:'SendMessage',message:'hello'})).rejects.toThrow();
   server.publish({...event,origin:'replay'});
   server.publish({...event,origin:undefined});
   server.publish({...event,channelId:'99'});
   server.publish(event);
   server.publish(event);
   await vi.waitFor(()=>expect(received).toHaveLength(1));
   expect(received[0]).toMatchObject({event:{source:'Twitch',type:'ChatMessage'},data:{messageId:'m1',text:'hello',user:{id:'123',login:'alice'},broadcaster:{id:'42',login:'example'},isTest:false}});
   expect(JSON.stringify(received)).not.toContain('never-forward');
   await client.request({request:'UnSubscribe',events:{Twitch:['ChatMessage']}});
   server.publish({...event,id:'m2',message:{...message,id:'m2'}});
   await new Promise(r=>setTimeout(r,60));
   expect(received).toHaveLength(1);
  }finally{await client.disconnect();await server.close();}
 });
 it('requires auth, rejects unapproved browser origins, and isolates subscriptions',async()=>{
  const server=await createStreamerbotCompatibilityServer({room,password,port:0});
  const clients:WebSocket[]=[];
  const hash=(s:string)=>createHash('sha256').update(s).digest('base64');
  try{
   const rejected=new WebSocket(server.url,{origin:'https://unapproved.invalid'});
   clients.push(rejected);
   await new Promise<void>(r=>{rejected.once('error',()=>r());});
   const open=async()=>{
    const ws=new WebSocket(server.url);clients.push(ws);
    const packets:any[]=[];ws.on('message',raw=>packets.push(JSON.parse(String(raw))));
    await vi.waitFor(()=>expect(packets[0]?.request).toBe('Hello'));
    const send=(request:object)=>ws.send(JSON.stringify(request));
    const auth=packets[0].authentication;
    return {ws,packets,send,authenticate:()=>send({request:'Authenticate',id:'auth',authentication:hash(hash(password+auth.salt)+auth.challenge)})};
   };
   const a=await open(),b=await open();
   a.send({request:'GetEvents',id:'unauth'});
   await vi.waitFor(()=>expect(a.packets.find(p=>p.id==='unauth')?.status).toBe('error'));
   a.authenticate();b.authenticate();
   await vi.waitFor(()=>expect([a,b].every(c=>c.packets.find(p=>p.id==='auth')?.status==='ok')).toBe(true));
   a.send({request:'Subscribe',id:'sub',events:{Twitch:['ChatMessage']}});
   await vi.waitFor(()=>expect(a.packets.find(p=>p.id==='sub')?.status).toBe('ok'));
   server.publish(event);
   await vi.waitFor(()=>expect(a.packets.filter(p=>p.event)).toHaveLength(1));
   expect(b.packets.filter(p=>p.event)).toHaveLength(0);
  }finally{clients.forEach(ws=>ws.terminate());await server.close();}
 });
});
