import {describe,it,expect,vi} from 'vitest';
import {fetchTwitchSharedChatState,fetchTwitchPinnedMessage} from '../src/platforms/twitch/current-chat-state';
import {toSocialSignal} from '../src/index';
const auth={userId:'1',clientId:'client',accessToken:'fixture',scopes:['user:read:chat','moderator:read:chat_messages']};
const channel={id:'1',login:'garden'};
const now=Date.parse('2026-11-29T12:00:00Z');
const pin={message_id:'p1',broadcaster_id:'1',sender_user_id:'2',sender_user_login:'viewer',sender_user_name:'Viewer',pinned_by_user_login:'mod',message:{text:'Hello!',fragments:[]},ends_at:'2026-11-29T12:01:00Z'};
describe('official Twitch current chat state',()=>{
 it('hydrates shared chat with exact Helix participant fields and no new scope',async()=>{
  const fetcher=vi.fn(async()=>Response.json({data:[{session_id:'s',host_broadcaster_id:'1',participants:[{broadcaster_id:'1'},{broadcaster_id:'2'}]}]}));
  const result=await fetchTwitchSharedChatState({...auth,scopes:['user:read:chat']},channel,{fetcher,now:()=>now});
  expect(result).toMatchObject({ok:true,value:{type:'room-state',origin:'replay',data:{kind:'shared-chat-session',phase:'update',sessionId:'s',host:{id:'1'},participants:[{id:'1'},{id:'2'}]}}});
  expect(fetcher).toHaveBeenCalledWith('https://api.twitch.tv/helix/shared_chat/session?broadcaster_id=1',expect.objectContaining({headers:expect.objectContaining({'Client-Id':'client',Authorization:'Bearer fixture'}),redirect:'error',credentials:'omit'}));
 });
 it('distinguishes authoritative empty state from malformed or denied responses',async()=>{
  const call=(data:unknown,status=200)=>fetchTwitchSharedChatState(auth,channel,{fetcher:async()=>Response.json(data,{status})});
  expect(await call({data:[]})).toEqual({ok:true,value:null});
  expect(await call({data:[{session_id:'s',host_broadcaster_id:'9',participants:[{broadcaster_id:'9'}]}]})).toEqual({ok:false,value:null});
  expect(await call({},403)).toEqual({ok:false,value:null});
 });
 it('reads a pin with the authorized moderator ID, projects text and actual expiration',async()=>{
  const fetcher=vi.fn(async()=>Response.json({data:[pin]}));
  const result=await fetchTwitchPinnedMessage(auth,channel,{fetcher,now:()=>now});
  expect(result.ok).toBe(true);
  expect(fetcher).toHaveBeenCalledWith('https://api.twitch.tv/helix/chat/pins?broadcaster_id=1&moderator_id=1',expect.anything());
  expect(toSocialSignal(result.value!)).toMatchObject({source:{platform:'twitch',origin:'replay'},pin:{phase:'set',messageId:'p1',text:'Hello!',username:'viewer',pinnedBy:'mod',expiresAtMs:now+60000}});
 });
 it('does not request absent permission or fabricate unavailable pin contents',async()=>{
  const fetcher=vi.fn(async()=>Response.json({data:[pin]}));
  expect(await fetchTwitchPinnedMessage({...auth,scopes:[]},channel,{fetcher})).toEqual({ok:false,value:null});
  expect(fetcher).not.toHaveBeenCalled();
  const call=(row:unknown)=>fetchTwitchPinnedMessage(auth,channel,{fetcher:async()=>Response.json({data:[row]}),now:()=>now});
  expect(await call({...pin,broadcaster_id:'2'})).toEqual({ok:false,value:null});
  expect(await call({...pin,message:null})).toEqual({ok:false,value:null});
  expect(await call({...pin,ends_at:'2026-11-29T11:59:00Z'})).toEqual({ok:true,value:null});
  const indefinite=await call({...pin,ends_at:null});
  expect(toSocialSignal(indefinite.value!).pin?.expiresAtMs).toBeUndefined();
 });
});
