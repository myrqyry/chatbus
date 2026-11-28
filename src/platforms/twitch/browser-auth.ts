import {connectTwitchChat} from './connect';
import {validateTwitchUserAccessToken} from './auth';
import {HttpError} from '../../network/fetch';
import type {TwitchAuth,TwitchConnectOptions} from './types';

const HOUR=3600000;
const RETRY=60000;
export type BrowserTwitchAuthorizationLoss='invalid'|'expired'|'changed'|'unavailable';
export interface BrowserTwitchBroadcasterOptions extends Pick<TwitchConnectOptions,'channel'|'accessToken'|'signal'|'onEvent'|'onStateChange'|'onError'|'onSubscriptionStateChange'|'getEmotes'|'getUserEmotes'>{
 clientId:string;
 onAuthorizationLost?:(reason:BrowserTwitchAuthorizationLoss)=>void;
}
/** Explicit caller-owned OAuth token, for the authorized broadcaster only.
 * No storage, login UI, secret, refresh or implicit scope escalation. The
 * caller must broker one session across consumers and obtain authorization. */
export function connectBrowserTwitchBroadcaster(options:BrowserTwitchBroadcasterOptions){
 const channel=options.channel.trim().replace(/^#/,'').toLowerCase();
 const controller=new AbortController();
 let closed=false,handle:Awaited<ReturnType<typeof connectTwitchChat>>|undefined;
 let validationTimer:ReturnType<typeof setTimeout>|undefined,expiryTimer:ReturnType<typeof setTimeout>|undefined;
 let deadline=0;
 const stop=()=>{
  if(closed)return false;
  closed=true;clearTimeout(validationTimer);clearTimeout(expiryTimer);
  options.signal?.removeEventListener('abort',close);controller.abort();handle?.close();handle=undefined;
  return true;
 };
 const close=()=>{if(stop())options.onStateChange?.('disconnected');};
 const lose=(reason:BrowserTwitchAuthorizationLoss)=>{
  if(!stop())return;
  options.onStateChange?.('error');
  options.onError?.(new Error(reason==='unavailable'?'Twitch browser authorization could not be checked. Retry when available.':'Twitch browser authorization '+reason+'. Reauthorize before reconnecting.'));
  options.onAuthorizationLost?.(reason);
 };
 const matches=(auth:TwitchAuth)=>auth.clientId===options.clientId&&auth.login?.toLowerCase()===channel&&!!auth.userId&&auth.scopes?.includes('user:read:chat');
 const validExpiry=(auth:TwitchAuth)=>typeof auth.expiresIn==='number'&&Number.isSafeInteger(auth.expiresIn)&&auth.expiresIn>0&&auth.expiresIn<=Number.MAX_SAFE_INTEGER/1000;
 // Do not trust errors from the provider to be free of credentials.
 const report=()=>{if(!closed)options.onError?.(new Error('Twitch EventSub operation failed'));};
 const scheduleExpiry=(auth:TwitchAuth,at:number)=>{
  deadline=at+auth.expiresIn!*1000;
  clearTimeout(expiryTimer);
  const check=()=>{if(closed)return;const left=deadline-Date.now();if(left<=0)lose('expired');else expiryTimer=setTimeout(check,Math.min(left,HOUR));};
  check();
 };
 const scheduleValidation=(initial:TwitchAuth,delay=HOUR)=>{
  clearTimeout(validationTimer);
  if(closed)return;
  validationTimer=setTimeout(async()=>{
   const at=Date.now();
   if(at>=deadline){lose('expired');return;}
   try{
    const auth=await validateTwitchUserAccessToken(options.accessToken,controller.signal);
    if(closed)return;
    if(!matches(auth)||auth.userId!==initial.userId||initial.scopes?.some(scope=>!auth.scopes?.includes(scope))){lose('changed');return;}
    if(!validExpiry(auth)){lose('expired');return;}
    scheduleExpiry(auth,at);scheduleValidation(initial);
   }catch(error){
    if(closed)return;
    if(error instanceof HttpError&&error.status===401){lose('invalid');return;}
    report();scheduleValidation(initial,RETRY);
   }
  },Math.min(delay,Math.max(0,deadline-Date.now())));
 };
 const start=async()=>{
  try{
   if(!/^[a-z0-9_]{1,25}$/.test(channel)||!options.clientId.trim()||!options.accessToken.trim()){lose('invalid');return;}
   const at=Date.now();
   const auth=await validateTwitchUserAccessToken(options.accessToken,controller.signal);
   if(closed)return;
   if(!matches(auth)){lose('changed');return;}
   if(!validExpiry(auth)){lose('expired');return;}
   scheduleExpiry(auth,at);
   if(closed)return;
   const connection=await connectTwitchChat({channel,clientId:auth.clientId,userId:auth.userId,broadcasterUserId:auth.userId,accessToken:options.accessToken,
    broadcasterEvents:true,hydrateBroadcasterState:true,requireBroadcasterOwner:true,
    signal:controller.signal,getEmotes:options.getEmotes,getUserEmotes:options.getUserEmotes,
    onEvent:event=>{if(!closed)options.onEvent(event);},
    onStateChange:state=>{if(!closed)options.onStateChange?.(state);},
    onSubscriptionStateChange:change=>{if(!closed)options.onSubscriptionStateChange?.(change);},
    onError:report});
   if(closed){connection.close();return;}
   handle=connection;
   // Recheck the connector's independently validated identity and grants.
   if(!matches(connection.auth)||auth.scopes?.some(scope=>!connection.auth.scopes?.includes(scope))){lose('changed');return;}
   if(!validExpiry(connection.auth)){lose('expired');return;}
   scheduleValidation(auth);
  }catch(error){
   if(!closed)lose(error instanceof HttpError&&error.status===401?'invalid':'unavailable');
  }
 };
 if(options.signal?.aborted){close();return {close};}
 options.signal?.addEventListener('abort',close,{once:true});
 options.onStateChange?.('connecting');
 void start();
 return {close};
}
