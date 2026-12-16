import {validateBitsLeaderboard,type BitsLeaderboardEvidence} from '../platforms/twitch/bits-leaderboard';
import { asRecordOrEmpty as record } from '../util/record';
import type { ChatEvent, ChatEventType, ChatPlatform, ChatUser, HypeTrainPhase } from '../types/chat';

/** JSON-only evidence handoff to social consumers. Stable on the wire as v1. */
export interface SocialSignalV1 {
  schemaVersion: 1;
  producer: 'chatbus';
  source: {
    platform: ChatPlatform;
    channelId?: string;
    channelName?: string;
    connectionId?: string;
    upstream?: string;
    origin?: 'live' | 'replay' | 'test';
  };
  event: {
    type: ChatEventType;
    id?: string;
    occurredAtMs: number;
    receivedAtMs: number;
    /** Provider-scoped subscription tier when the source supplies one.
     * Twitch's 1000/2000/3000 become 1/2/3 and Prime remains Prime; YouTube
     * keeps its member-level name. Not a cross-platform identity ranking. */
    tier?: string;
  };
  actor?: {
    platform: ChatPlatform;
    id?: string;
    username: string;
    displayName?: string;
  };
  message?: {
    id: string;
    text: string;
    parentMessageId?: string;
    threadMessageId?: string;
  };
  /** Optional typed, bounded provider evidence; not raw event payloads. */
  hypeTrain?: {id:string;phase:HypeTrainPhase;level:number;total:number;progress?:number;goal?:number;expiresAtMs?:number};
  engagement?: EngagementEvidence;
  leaderboard?:BitsLeaderboardEvidence;
  stream?:{live:boolean;id?:string;title?:string;startedAtMs?:number;endedAtMs?:number};
  pin?: {phase:'set'|'remove';messageId?:string;text?:string;username?:string;pinnedBy?:string;expiresAtMs?:number};
  subscription?:{phase:'start'|'resub'|'gift'|'end';gift?:boolean;anonymous?:boolean;months?:number;streakMonths?:number;durationMonths?:number;expiresAtMs?:number;quote?:string};
  cheer?:{anonymous?:boolean;quote?:string};
  reward?: {id?:string;title?:string;cost?:number;bitsCost?:number;paused?:boolean;outOfStock?:boolean;input?:string;kind?:'automatic'|'power-up'|'custom-power-up';type?:string;status?:string;redemptionId?:string;enabled?:boolean;redeemedAtMs?:number;description?:string};
  shoutout?:{direction:'sent'|'received';channelId:string;channelName:string;displayName?:string};
  adBreak?:{durationSeconds?:number;startedAtMs?:number;automatic?:boolean};
  charityDonation?:{campaignId?:string;name?:string};
  /** Provider-specific audience evidence, never inferred subscriptions or gifts. */
  tiktokAudience?:{kind:'like';count:number;totalLikes?:string}|{kind:'share';reportedShareCount?:number}|{kind:'join'};
  kickGift?:{amount:number;name?:string;type?:string;tier?:string;quote?:string;pinnedSeconds?:number};
  /** A source-provided correlation key, not proof of semantic equivalence. */
  upstreamBatchId?: string;
  /** Only explicitly recognized measurements; monetary amounts are NOT converted. */
  measurements?: {
    amount?: string;
    currency?: string;
    bits?: number;
    count?: number;
  };
}

export interface MoneyEvidence {value:number;decimalPlaces:number;currency:string}
export interface EngagementEvidence {
  kind:'poll'|'prediction'|'goal'|'charity';id:string;phase:'begin'|'progress'|'lock'|'end';
  title?:string;status?:string;expiresAtMs?:number;winnerId?:string;
  choices?:{id:string;title:string;votes?:number;users?:number;points?:number}[];
  goalType?:string;current?:number;target?:number;achieved?:boolean;
  currentMoney?:MoneyEvidence;targetMoney?:MoneyEvidence;
}
export interface SocialSignalOptions {
  /** Local wall-clock receipt time; upstream timestamps are not local receipt time. */
  receivedAtMs?: number;
  /** Identifies the actual transport instance when multiple feeds share a platform/channel. */
  connectionId?: string;
}

const safeId = (candidate: unknown): string | undefined =>
  typeof candidate === 'string' && candidate.trim() ? candidate : undefined;

const nonnegativeCount = (candidate: unknown): number | undefined =>
  typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0
    ? candidate : undefined;

const boundedText = (candidate: unknown, limit: number): string | undefined =>
  typeof candidate === 'string' && candidate.trim()
    ? candidate.trim().slice(0, limit) : undefined;

interface TextFieldSpec { key: string; max: number; as?: string }
/** Declaratively project present+non-empty bounded text fields from a source object. */
const pickText = (source: Record<string, unknown>, specs: readonly TextFieldSpec[]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const { key, max, as } of specs) {
    const value = boundedText(source[key], max);
    if (value) out[as ?? key] = value;
  }
  return out;
};
/** Declaratively project nonnegative integer fields from a source object. */
const pickCount = (source: Record<string, unknown>, specs: readonly { key: string; as?: string }[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const { key, as } of specs) {
    const value = nonnegativeCount(source[key]);
    if (value !== undefined) out[as ?? key] = value;
  }
  return out;
};
function moneyEvidence(value:unknown):MoneyEvidence|undefined {
  const row=record(value),amount=nonnegativeCount(row.value),decimalPlaces=nonnegativeCount(row.decimal_places),currency=typeof row.currency==='string'?row.currency:undefined;
  if(amount===undefined||decimalPlaces===undefined||decimalPlaces>9||!currency||!/^([A-Z]{3})$/.test(currency))return undefined;
  return {value:amount,decimalPlaces,currency};
}
/** Convert minor units using strings, not floating point rounding. */
export function formatMoneyEvidence(value:MoneyEvidence):string {
  const digits=String(value.value).padStart(value.decimalPlaces+1,'0');
  return value.decimalPlaces?digits.slice(0,-value.decimalPlaces)+'.'+digits.slice(-value.decimalPlaces):digits;
}
function engagementEvidence(kind:ChatEventType,data:Record<string,unknown>):EngagementEvidence|undefined {
  if(kind!=='poll'&&kind!=='prediction'&&kind!=='goal'&&kind!=='charity')return undefined;
  const id=boundedText(data.id,128),phase=data.phase;
  if(!id||(phase!=='begin'&&phase!=='progress'&&phase!=='end'&&!(kind==='prediction'&&phase==='lock')))return undefined;
  const result:EngagementEvidence={kind,id,phase};
  const title=boundedText(kind==='charity'?data.charity_name:kind==='goal'?data.description:data.title,160),status=boundedText(data.status,32);
  if(title)result.title=title;if(status)result.status=status;
  const end=kind==='prediction'?data.locks_at:data.ends_at;
  const expiry=typeof end==='string'?Date.parse(end):NaN;
  if(Number.isSafeInteger(expiry)&&expiry>=0)result.expiresAtMs=expiry;
  if(kind==='charity'){
    const currentMoney=moneyEvidence(data.current_amount),targetMoney=moneyEvidence(data.target_amount);
    if(currentMoney)result.currentMoney=currentMoney;if(targetMoney)result.targetMoney=targetMoney;
  }else if(kind==='goal'){
    const goalType=boundedText(data.type,48),current=nonnegativeCount(data.current_amount),target=nonnegativeCount(data.target_amount);
    if(goalType)result.goalType=goalType;if(current!==undefined)result.current=current;if(target!==undefined)result.target=target;
    if(typeof data.is_achieved==='boolean')result.achieved=data.is_achieved;
  }else{
    const rows=kind==='poll'?data.choices:data.outcomes;
    if(Array.isArray(rows))result.choices=rows.slice(0,10).flatMap(value=>{
      const row=record(value),id=boundedText(row.id,128),title=boundedText(row.title,100);
      if(!id||!title)return [];
      const votes=kind==='poll'?nonnegativeCount(row.votes):undefined,users=kind==='prediction'?nonnegativeCount(row.users):undefined,points=kind==='prediction'?nonnegativeCount(row.channel_points):undefined;
      return [{id,title,...(votes!==undefined?{votes}:{}),...(users!==undefined?{users}:{}),...(points!==undefined?{points}:{})}];
    });
    const winner=kind==='prediction'&&phase==='end'&&status==='resolved'?boundedText(data.winning_outcome_id,128):undefined;
    if(winner)result.winnerId=winner;
  }
  return result;
}
function hypeEvidence(data:Record<string,unknown>):SocialSignalV1['hypeTrain'] {
  const id=boundedText(data.id,128),phase=data.phase,level=nonnegativeCount(data.level),total=nonnegativeCount(data.total);
  if(!id||(phase!=='begin'&&phase!=='progress'&&phase!=='end')||level===undefined||level<1||total===undefined)return undefined;
  const progress=nonnegativeCount(data.progress),goal=nonnegativeCount(data.goal);
  const expiry=typeof data.expiresAt==='string'?Date.parse(data.expiresAt):NaN;
  return {id,phase,level,total,...(progress!==undefined?{progress}:{}),...(goal!==undefined&&goal>0?{goal}:{}),
    ...(Number.isSafeInteger(expiry)&&expiry>=0?{expiresAtMs:expiry}:{})};
}
const dateMs=(v:unknown):number|undefined=>{const n=typeof v==='string'?Date.parse(v):NaN;return Number.isSafeInteger(n)&&n>=0?n:undefined;};
function rewardEvidence(data:Record<string,unknown>):SocialSignalV1['reward'] {
  const reward=record(data.reward),id=boundedText(reward.id,128),title=boundedText(reward.title,100),
    cost=nonnegativeCount(reward.cost),input=boundedText(data.userInput,240);
  const type=boundedText(reward.type,64),kind=reward.kind;
  const bitsCost=kind==='custom-power-up'?nonnegativeCount(reward.bitsCost):undefined;
  const status=boundedText(data.status,32),redemptionId=boundedText(data.redemptionId,128);
  const redeemedAtMs=dateMs(data.redeemedAt),description=boundedText(reward.description,512);
  const evidence:NonNullable<SocialSignalV1['reward']>={...(bitsCost!==undefined?{bitsCost}:{}),...(kind==='custom-power-up'&&reward.paused===true?{paused:true}:{}),...(kind==='custom-power-up'&&reward.outOfStock===true?{outOfStock:true}:{}),...(redeemedAtMs!==undefined?{redeemedAtMs}:{}),...(description?{description}:{}),...(status?{status}:{}),...(redemptionId?{redemptionId}:{}),...(typeof reward.is_enabled==='boolean'?{enabled:reward.is_enabled}:{}),...(type?{type}:{}),...(kind==='automatic'||kind==='power-up'||kind==='custom-power-up'?{kind}:{}),...(id?{id}:{}),...(title?{title}:{}),...(cost!==undefined?{cost}:{}),...(input?{input}:{})};
  return Object.keys(evidence).length?evidence:undefined;
}

/** Known subscription tier only; never inferred from names, badges or prices. */
function subscriptionTier(event: ChatEvent): string | undefined {
  if (!['subscription','gift-subscription','subscription-received','subscription-end'].includes(event.type)) return undefined;
  if (!event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return undefined;
  const data = event.data as Record<string, unknown>;
  const nested = data.event && typeof data.event === 'object' && !Array.isArray(data.event)
    ? data.event as Record<string, unknown> : {};
  const raw = boundedText(nested.sub_tier ?? data.sub_tier, 40);
  if (raw) {
    const numeric = Number(raw);
    return Number.isInteger(numeric) && numeric > 0 && numeric % 1000 === 0 && numeric <= 3000
      ? String(numeric / 1000) : raw;
  }
  // YouTube membership notices spread newSponsorDetails or memberMilestoneChatDetails.
  return boundedText(data.memberLevelName, 80);
}

const fromUser = (user: ChatUser | undefined): SocialSignalV1['actor'] =>
  user && user.username.trim() ? {
    platform: user.platform,
    ...(safeId(user.id) ? { id: user.id } : {}),
    username: user.username,
    ...(safeId(user.displayName) ? { displayName: user.displayName } : {}),
  } : undefined;

/**
 * Pure evidence projection: no identity linking, sentiment/intent inference,
 * currency conversion, DOM dependency, or fabricated event IDs.
 *
 * Raw platform payload stays available on the original ChatEvent, but is
 * intentionally not serialized onto the cross-runtime social sensor bus.
 */
export function toSocialSignal(
  event: ChatEvent,
  options: SocialSignalOptions = {},
): SocialSignalV1 {
  const receivedAtMs = options.receivedAtMs ?? Date.now();
  if (!Number.isSafeInteger(receivedAtMs) || receivedAtMs < 0) {
    throw new RangeError('receivedAtMs must be a nonnegative integer');
  }
  if (!Number.isSafeInteger(event.timestamp) || event.timestamp < 0) {
    throw new RangeError('ChatEvent timestamp must be a nonnegative millisecond integer');
  }
  const data = event.data && typeof event.data === 'object' && !Array.isArray(event.data)
    ? event.data as Record<string, unknown> : {};
  const measurements: NonNullable<SocialSignalV1['measurements']> = {};
  const charityDonation=event.type==='donation'&&data.charityDonation===true;
  const money=charityDonation?moneyEvidence(data.money):undefined;
  if(money){measurements.amount=formatMoneyEvidence(money);measurements.currency=money.currency;}
  if (!charityDonation&&typeof data.amount === 'string') measurements.amount = data.amount;
  if (!charityDonation&&typeof data.currency === 'string') measurements.currency = data.currency;
  const bits = nonnegativeCount(data.bits);
  const count = nonnegativeCount(data.count);
  if (bits !== undefined) measurements.bits = bits;
  if (count !== undefined) measurements.count = count;

  let tiktokAudience:SocialSignalV1['tiktokAudience'];
  if(event.platform==='tiktok'&&event.type==='system'&&data.source==='tiktok-live'){
    if(data.kind==='tiktok-like'&&count!==undefined&&count>0){
      const totalLikes=typeof data.totalLikes==='string'&&/^\d{1,20}$/.test(data.totalLikes)?data.totalLikes:undefined;
      tiktokAudience={kind:'like',count,...(totalLikes!==undefined?{totalLikes}:{})};
    }else if(data.kind==='tiktok-share'){
      const reportedShareCount=nonnegativeCount(data.reportedShareCount);
      tiktokAudience={kind:'share',...(reportedShareCount!==undefined&&reportedShareCount>0?{reportedShareCount}:{})};
    }else if(data.kind==='tiktok-join')tiktokAudience={kind:'join'};
  }

  const id = safeId(event.id) ?? safeId(event.message?.id);
  const tier = subscriptionTier(event);
  const upstream = safeId(data.source);
  const upstreamBatchId = safeId(data.streamlabsEventId);
  const actor = fromUser(event.user ?? event.message?.user);
  const message = event.message;
  const hypeTrain=event.type==='hype-train'?hypeEvidence(data):undefined;
  const engagement=engagementEvidence(event.type,data);
  const shoutoutText = pickText(data, [
    { key: 'otherId', max: 128 },
    { key: 'otherName', max: 64 },
  ]);
  const direction=data.direction;
  const shoutout:SocialSignalV1['shoutout']=event.type==='shoutout'&&shoutoutText.otherId&&shoutoutText.otherName&&(direction==='received'||direction==='sent')
    ?{direction,channelId:shoutoutText.otherId,channelName:shoutoutText.otherName,...pickText(data,[{key:'displayName',max:64}])}:undefined;
  const durationSeconds=nonnegativeCount(data.durationSeconds),startedAtMs=typeof data.startedAt==='string'?Date.parse(data.startedAt):NaN;
  const adBreak:SocialSignalV1['adBreak']=event.type==='ad-break'?{
    ...(durationSeconds!==undefined&&durationSeconds>0?{durationSeconds}:{}),
    ...(Number.isSafeInteger(startedAtMs)&&startedAtMs>=0?{startedAtMs}:{}),
    ...(typeof data.automatic==='boolean'?{automatic:data.automatic}:{}),
  }:undefined;
  const reward=['reward-redemption','reward-update','reward-catalog'].includes(event.type)?rewardEvidence(data):undefined;
  const phase=data.subscriptionPhase,months=nonnegativeCount(data.months),streakMonths=nonnegativeCount(data.streakMonths),durationMonths=nonnegativeCount(data.durationMonths),quote=boundedText(data.quote,240);
  const expiresAtMs=dateMs(data.expiresAt);
  const subscription:SocialSignalV1['subscription']=['subscription','gift-subscription','subscription-received','subscription-end'].includes(event.type)&&(phase==='start'||phase==='resub'||phase==='gift'||phase==='end')?{
    phase,...(typeof data.gift==='boolean'?{gift:data.gift}:{}),...(typeof data.anonymous==='boolean'?{anonymous:data.anonymous}:{}),
    ...(months!==undefined?{months}:{}),...(streakMonths!==undefined?{streakMonths}:{}),...(durationMonths!==undefined?{durationMonths}:{}),...(expiresAtMs!==undefined?{expiresAtMs}:{}),...(quote?{quote}:{}),
  }:undefined;
  const gift=record(data.kickGift),giftAmount=nonnegativeCount(gift.amount);
  const kickGift:SocialSignalV1['kickGift']=event.platform==='kick'&&event.type==='donation'&&giftAmount!==undefined&&giftAmount>0?{
    amount:giftAmount,
    ...pickText(gift, [
      { key: 'name', max: 100 }, { key: 'type', max: 64 },
      { key: 'tier', max: 64 }, { key: 'quote', max: 240 },
    ]),
    ...pickCount(gift, [{ key: 'pinnedSeconds' }]),
  }:undefined;
  const streamText = pickText(data, [
    { key: 'streamId', max: 128, as: 'id' },
    { key: 'title', max: 200 },
  ]);
  const streamStartedMs = dateMs(data.startedAt);
  const streamEndedMs = dateMs(data.endedAt);
  const stream:SocialSignalV1['stream']=event.type==='stream-online'||event.type==='stream-offline'?{
    live:event.type==='stream-online',...streamText,
    ...(streamStartedMs!==undefined?{startedAtMs:streamStartedMs}:{}),
    ...(streamEndedMs!==undefined?{endedAtMs:streamEndedMs}:{}),
  }:undefined;
  const pinFields = pickText(data, [
    { key: 'messageId', max: 128 }, { key: 'text', max: 500 }, { key: 'username', max: 64 },
  ]);
  const pinId = pinFields.messageId;
  const pin:SocialSignalV1['pin']=event.platform==='kick'||event.platform==='twitch'?
    event.type==='message-pin'&&pinFields.messageId&&pinFields.text&&pinFields.username
      ?{phase:'set',messageId:pinFields.messageId,text:pinFields.text,username:pinFields.username,
        ...pickText(data,[{key:'pinnedBy',max:64}]),
        ...pickCount(data,[{key:'expiresAtMs'}])}
      :event.type==='message-unpin'||event.type==='message-delete'&&pinId
        ?{phase:'remove',...(pinId?{messageId:pinId}:{})}:undefined:undefined;
  const cheer:SocialSignalV1['cheer']=event.type==='cheer'&&(typeof data.anonymous==='boolean'||quote)?{...(typeof data.anonymous==='boolean'?{anonymous:data.anonymous}:{}),...(quote?{quote}:{})}:undefined;
  return {
    schemaVersion: 1,
    producer: 'chatbus',
    source: {
      platform: event.platform,
      ...(safeId(event.channelId ?? message?.channelId) ? {
        channelId: event.channelId ?? message?.channelId,
      } : {}),
      ...(safeId(event.channelName ?? message?.channelName) ? {
        channelName: event.channelName ?? message?.channelName,
      } : {}),
      ...(safeId(options.connectionId) ? { connectionId: options.connectionId } : {}),
      ...(upstream ? { upstream } : {}),
      ...(event.origin ? { origin: event.origin } : {}),
    },
    event: {
      type: event.type,
      ...(id ? { id } : {}),
      occurredAtMs: event.timestamp,
      receivedAtMs,
      ...(tier ? { tier } : {}),
    },
    ...(actor ? { actor } : {}),
    ...(message ? { message: {
      id: message.id,
      text: message.text,
      ...(safeId(message.replyToMessageId ?? message.reply?.parentMessageId) ? {
        parentMessageId: message.replyToMessageId ?? message.reply?.parentMessageId,
      } : {}),
      ...(safeId(message.reply?.threadMessageId) ? {
        threadMessageId: message.reply?.threadMessageId,
      } : {}),
    } } : {}),
    ...(charityDonation?{charityDonation:{campaignId:boundedText(data.campaignId,128),name:boundedText(data.charityName,100)}}:{}),
    ...(kickGift?{kickGift}:{}),
    ...(tiktokAudience?{tiktokAudience}:{}),
    ...(subscription?{subscription}:{}),...(cheer?{cheer}:{}),
    ...(shoutout?{shoutout}:{}),
    ...(adBreak?{adBreak}:{}),
    ...(engagement?{engagement}:{}),
    ...(event.type==='bits-leaderboard'&&event.platform==='twitch'&&event.origin==='replay'?{leaderboard:validateBitsLeaderboard(event.data)??undefined}:{}),
    ...(pin?{pin}:{}),
    ...(stream?{stream}:{}),
    ...(hypeTrain?{hypeTrain}:{}),
    ...(reward?{reward}:{}),
    ...(upstreamBatchId ? { upstreamBatchId } : {}),
    ...(Object.keys(measurements).length ? { measurements } : {}),
  };
}
