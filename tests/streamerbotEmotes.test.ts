import {it,expect,vi} from 'vitest';
import {StreamerbotClient} from '@streamerbot/client';
import {createStreamerbotCompatibilityServer,projectCompatibilityEvent} from '../src/platforms/streamerbot/server';
import {parseMessageFragments} from '../src/messages/parse';
import type {ChatEvent} from '../src/types/chat';
import type {Emote} from '../src/types/emotes';
const room={channelName:'example',channelId:'42'};
const emote=(code:string,id:string,provider:Emote['provider'],url:string,zeroWidth=false):Emote=>({code,id,provider,url,zeroWidth});
const base=emote('Kappa','25','twitch','https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/3.0');
const hat=emote('Hat','abc','7tv','https://cdn.7tv.app/emote/abc/4x.webp',true);
const cat=emote('Cat','123','ffz','https://cdn.frankerfacez.com/emote/123/4');
const bad=emote('Bad','x','bttv','https://example.invalid/emote/x/3x');
function event(text:string,platform:'twitch'|'kick'|'youtube'='twitch',emotes:Record<string,Emote>={Kappa:base,Hat:hat,Cat:cat,Bad:bad}):ChatEvent{
 const user={platform,id:'123',username:'viewer'};
 const message={platform,...room,id:'one',user,text,timestamp:Date.now(),fragments:parseMessageFragments(text,{emotes})};
 return {...message,type:'message',origin:'live',message};
}
it('exports exact UTF-16 inclusive offsets and zero-width parts through the official SDK',async()=>{
 const server=await createStreamerbotCompatibilityServer({room,password:'fixture-only',port:0});
 const client=new StreamerbotClient({host:'127.0.0.1',port:server.port,password:'fixture-only',immediate:false,autoReconnect:false,logger:null});
 const received:any[]=[];
 try{
  client.on('Twitch.ChatMessage',p=>received.push(p));await client.connect();
  await vi.waitFor(()=>expect(client.authenticated).toBe(true));await client.subscribe({Twitch:['ChatMessage']});
  server.publish(event('😀 Kappa  Hat Cat Kappa Bad'));
  await vi.waitFor(()=>expect(received).toHaveLength(1));
  const data=received[0].data;
  expect(data.emotes).toMatchObject([
   {Name:'Kappa',Type:'twitch',StartIndex:3,EndIndex:7,ImageUrl:base.url},
   {Name:'Hat',Type:'7tv',StartIndex:10,EndIndex:12,ImageUrl:hat.url},
   {Name:'Cat',Type:'ffz',StartIndex:14,EndIndex:16,ImageUrl:cat.url},
   {Name:'Kappa',Type:'twitch',StartIndex:18,EndIndex:22,ImageUrl:base.url},
  ]);
  for(const e of data.emotes)expect(e).toMatchObject({name:e.Name,type:e.Type,startIndex:e.StartIndex,endIndex:e.EndIndex,imageUrl:e.ImageUrl});
  expect(data.parts.map((p:any)=>p.text).join('')).toBe(data.text);
  expect(data.parts.find((p:any)=>p.text==='Hat')).toMatchObject({type:'emote',source:'7tv',zeroWidth:true,imageUrl:hat.url});
  expect(JSON.stringify(data)).not.toContain('example.invalid');
 }finally{await client.disconnect();await server.close();}
});
it('uses Kick parts and YouTube lowercase offsets; refuses inconsistent fragments and hidden modifiers',()=>{
 const kick=emote('KEKW','123','kick','https://d2egosedh0nm8l.cloudfront.net/emotes/123/fullsize');
 const k=projectCompatibilityEvent(event('KEKW Cat','kick',{KEKW:kick,Cat:cat}),{...room,platform:'kick'})!.data;
 expect(k.parts).toMatchObject([{type:'emote',text:'KEKW',source:'kick',imageUrl:kick.url},{type:'text',text:' '},{type:'emote',text:'Cat',source:'ffz'}]);
 expect(k.emotes).toBeUndefined();
 const yt=emote(':hello:','yt','youtube','https://yt3.ggpht.com/abcdef=w24-h24-c-k-nd');
 const y=event(':hello: Cat','youtube',{':hello:':yt,Cat:cat});
 const channelId='UC1234567890123456789012',videoId='AbCdEfGhI12';
 y.channelId=channelId;y.message!.channelId=channelId;y.data={youtubeBroadcast:{channelId,videoId,liveChatId:'chat'}};
 const data=projectCompatibilityEvent(y,{platform:'youtube',channelName:'display',channelId,videoId})!.data;
 expect(data.emotes).toMatchObject([{name:':hello:',startIndex:0,endIndex:6,imageUrl:yt.url},{name:'Cat',startIndex:8,endIndex:10}]);
 const mismatched=event('Kappa');mismatched.message!.text='Cat';
 expect(projectCompatibilityEvent(mismatched,room)!.data).toMatchObject({emotes:[],parts:[{type:'text',text:'Cat'}]});
 const hidden={...hat,code:'Hide',modifier:'hidden' as const};
 const v=projectCompatibilityEvent(event('Kappa Hide','twitch',{Kappa:base,Hide:hidden}),room)!.data;
 expect(v.emotes).toMatchObject([{Name:'Kappa'}]);
 expect(JSON.stringify(v.parts)).not.toContain(hat.url);
});
