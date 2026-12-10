import type { ChatEvent } from '../../types/chat';
import { resolveTwitchChannel, resolveTwitchEventSubAuth } from './auth';
import { fetchTwitchBroadcasterState } from './broadcaster-state';
import {createTwitchBitsWatch,fetchTwitchBitsLeaderboard} from './bits-leaderboard';
import { createTwitchPinWatch } from './pin-watch';
import { fetchTwitchPinnedMessage, fetchTwitchSharedChatState } from './current-chat-state';
import { fetchTwitchCheermotes } from './cheermotes';
import { normalizeTwitchHypeTrainEvent } from './hypeTrain';
import { normalizeTwitchEventSubNotification } from './normalize';
import { listEnabledTwitchEventSubSubscriptions } from './reconcile';
import { createTwitchEventSubSocket } from './socket';
import {
  DEFAULT_TWITCH_CHAT_SUBSCRIPTIONS,
  TWITCH_FOLLOW_SUBSCRIPTIONS,TWITCH_REWARD_SUBSCRIPTIONS,TWITCH_HYPE_TRAIN_SUBSCRIPTIONS,
  TWITCH_STATE_SUBSCRIPTIONS,TWITCH_SHARED_CHAT_SUBSCRIPTIONS,TWITCH_ENGAGEMENT_SUBSCRIPTIONS,TWITCH_CHARITY_SUBSCRIPTIONS,TWITCH_POWER_SUBSCRIPTIONS,TWITCH_BROADCAST_NOTICE_SUBSCRIPTIONS,TWITCH_LIFECYCLE_SUBSCRIPTIONS,
  createTwitchEventSubSubscription,
  subscribeTwitchChat,
  twitchSubscriptionMissingScopeRequirements,
} from './subscriptions';
import type {
  TwitchChatConnection,
  TwitchConnectOptions,
  TwitchEventSubEnvelope,
  TwitchEventSubSubscription,
  TwitchSubscriptionStateChange,
} from './types';

const DEDUPE_TTL_MS = 10 * 60 * 1000;
const DEDUPE_MAX = 2_000;

const createMessageDeduper = () => {
  const seen = new Map<string, number>();
  return (id: string): boolean => {
    const now = Date.now();
    for (const [key, timestamp] of seen) {
      if (now - timestamp <= DEDUPE_TTL_MS) break;
      seen.delete(key);
    }
    if (seen.has(id)) return false;
    seen.set(id, now);
    while (seen.size > DEDUPE_MAX) {
      const oldest = seen.keys().next().value as string | undefined;
      if (!oldest) break;
      seen.delete(oldest);
    }
    return true;
  };
};

const subscriptionKey = (subscription: TwitchEventSubSubscription): string =>
  subscription.id ?? `${subscription.type}:${subscription.version ?? ''}`;

export async function connectTwitchChat(options: TwitchConnectOptions): Promise<TwitchChatConnection> {
  const channelName = options.channel.trim().replace(/^#/u, '');
  if (!channelName) throw new Error('Twitch channel name must not be empty');
  if (options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');

  const requestedSubscriptions = options.subscriptions ?? DEFAULT_TWITCH_CHAT_SUBSCRIPTIONS;
  const auth = await resolveTwitchEventSubAuth(options.accessToken, {
    clientId: options.clientId,
    userId: options.userId,
    signal: options.signal,
  });
  if (options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  if(options.requireBroadcasterOwner && (auth.login?.toLowerCase()!==channelName.toLowerCase() || (options.broadcasterUserId!==undefined && options.broadcasterUserId!==auth.userId))) throw new Error('Twitch authorization does not match the broadcaster');
  const missingScopeRequirements = twitchSubscriptionMissingScopeRequirements(
    requestedSubscriptions,
    auth.scopes ?? [],
  );
  if (missingScopeRequirements.length > 0) {
    const descriptions = missingScopeRequirements.map((group) => group.join(' or '));
    throw new Error(`Twitch user access token is missing required scope${descriptions.length === 1 ? '' : ' groups'}: ${descriptions.join(', ')}`);
  }

  const channel = options.broadcasterUserId
    ? { id: options.broadcasterUserId, login: channelName.toLowerCase() }
    : await resolveTwitchChannel(channelName, auth, options.signal);
  if (options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
  if (options.requireBroadcasterOwner && (channel.id !== auth.userId || channel.login.toLowerCase() !== channelName.toLowerCase())) throw new Error('Twitch authorization does not match the broadcaster');

  const acceptMessage = createMessageDeduper();
  const acceptNativeMessage = createMessageDeduper();
  const subscriptionState = new Map<string, TwitchEventSubSubscription>();
  const activeSubscriptionTypes=new Set<string>();
  const refreshActiveTypes=()=>{activeSubscriptionTypes.clear();for(const s of subscriptionState.values())if(s.status==='enabled')activeSubscriptionTypes.add(s.type);};
  let hydrationSeen:Set<string>|undefined;
  const hydrationKey=(event:ChatEvent)=>{
    const data=event.data as {id?:string;kind?:string;reward?:{id?:string}}|undefined;
    if(event.type==='room-state')return event.type+':'+(data?.kind??'');
    return event.type==='goal'?event.type+':'+(data?.id??''):event.type==='reward-catalog'?event.type+':'+(data?.reward?.id??''):event.type;
  };
  let loadedCheermotes = options.cheermotes ?? options.getCheermotes?.() ?? {};

  const currentSubscriptions = (): TwitchEventSubSubscription[] => [...subscriptionState.values()];
  const currentCheermotes = () => options.getCheermotes?.() ?? loadedCheermotes;
  const reportSubscriptionState = (
    reason: TwitchSubscriptionStateChange['reason'],
    subscription?: TwitchEventSubSubscription,
  ) => {
    refreshActiveTypes();
    options.onSubscriptionStateChange?.({
      reason,
      subscriptions: currentSubscriptions(),
      ...(subscription ? { subscription } : {}),
    });
  };


  const auditIntervalMs = options.subscriptionReconcileIntervalMs ?? 5 * 60_000;
  if (!Number.isFinite(auditIntervalMs) || auditIntervalMs < 0 ||
      (auditIntervalMs > 0 && auditIntervalMs < 1_000)) {
    throw new RangeError('Twitch subscription reconciliation interval must be 0 or at least 1000ms');
  }
  const optionalTypes = options.broadcasterEvents && auth.userId === channel.id
    ? [...TWITCH_FOLLOW_SUBSCRIPTIONS,...TWITCH_REWARD_SUBSCRIPTIONS,...TWITCH_HYPE_TRAIN_SUBSCRIPTIONS,
       ...TWITCH_STATE_SUBSCRIPTIONS,...TWITCH_SHARED_CHAT_SUBSCRIPTIONS,...TWITCH_ENGAGEMENT_SUBSCRIPTIONS,...TWITCH_CHARITY_SUBSCRIPTIONS,...TWITCH_POWER_SUBSCRIPTIONS,...TWITCH_BROADCAST_NOTICE_SUBSCRIPTIONS,...TWITCH_LIFECYCLE_SUBSCRIPTIONS]
       .filter(type=>!requestedSubscriptions.includes(type)&&!twitchSubscriptionMissingScopeRequirements([type],auth.scopes??[]).length)
    : [];
  const requestedTypes = [...new Set([...requestedSubscriptions,...optionalTypes])];
  const requestController = new AbortController();
  const onAbortRequest = () => requestController.abort();
  options.signal?.addEventListener('abort', onAbortRequest, { once: true });
  const pinWatch=options.broadcasterEvents&&options.hydrateBroadcasterState&&auth.userId===channel.id&&auth.scopes?.some(s=>s==='moderator:read:chat_messages'||s==='moderator:manage:chat_messages')
    ?createTwitchPinWatch(channel,signal=>fetchTwitchPinnedMessage(auth,channel,{signal}),options.onEvent):undefined;
  const bitsWatch=options.broadcasterEvents&&options.hydrateBroadcasterState&&auth.userId===channel.id&&auth.scopes?.includes('bits:read')
    ?createTwitchBitsWatch(signal=>fetchTwitchBitsLeaderboard(auth,channel,{signal}),options.onEvent):undefined;
  let stopped = false;
  let sessionId: string | undefined;
  let socketConnected = false;
  let auditTimer: ReturnType<typeof setInterval> | undefined;
  let auditing = false;

  const replaceTracked = (type: string, entry?: TwitchEventSubSubscription): boolean => {
    const existing = currentSubscriptions().find((record) => record.type === type);
    if (existing && (!entry || existing.id !== entry.id)) {
      for (const [key, value] of subscriptionState) {
        if (value.type === type) subscriptionState.delete(key);
      }
    }
    if (entry && (!existing || existing.id !== entry.id)) {
      subscriptionState.set(subscriptionKey(entry), entry);
      return true;
    }
    return Boolean(existing && !entry);
  };

  const reconcile = async () => {
    if (stopped || auditing || !socketConnected || !sessionId) return;
    auditing = true;
    const auditedSession = sessionId;
    const isCurrent = () => !stopped && socketConnected && sessionId === auditedSession &&
      !requestController.signal.aborted;
    try {
      const all = await listEnabledTwitchEventSubSubscriptions(auth, requestController.signal);
      if (!isCurrent()) return;
      // The Twitch GET endpoint lists all enabled subscriptions for the token,
      // not just the current WebSocket. Never use another session as proof.
      const active = all.filter((record) =>
        record.status === 'enabled' &&
        record.transport?.session_id === auditedSession &&
        record.condition?.broadcaster_user_id === channel.id);
      const missing = requestedTypes.filter((type) => !active.some((record) => record.type === type));
      let changed = false;
      for (const type of requestedTypes) {
        const actual = active.find((record) => record.type === type);
        changed = replaceTracked(type, actual) || changed;
      }
      if (missing.length > 0) {
        reportSubscriptionState('degraded');
      } else if (changed) {
        reportSubscriptionState('repaired');
      }

      let repaired = false;
      for (const type of missing) {
        if (!isCurrent()) return;
        try {
          const created = await createTwitchEventSubSubscription(
            type, auditedSession, channel.id, auth, requestController.signal,
          );
          if (!isCurrent()) return;
          if (!created || created.type !== type || (created.status && created.status !== 'enabled')) {
            throw new Error(`Twitch EventSub repair did not confirm an enabled ${type} subscription`);
          }
          replaceTracked(type, created);
          repaired = true;
        } catch (error) {
          if (!isCurrent()) return;
          options.onError?.(error instanceof Error ? error : new Error('Twitch EventSub repair failed'));
        }
      }
      if (repaired && isCurrent()) reportSubscriptionState('repaired');
    } catch (error) {
      if (isCurrent()) {
        options.onError?.(error instanceof Error ? error : new Error('Twitch subscription inspection failed'));
      }
    } finally {
      auditing = false;
    }
  };

  const startAudit = () => {
    if (auditIntervalMs > 0 && auditTimer === undefined && !stopped) {
      auditTimer = setInterval(() => { void reconcile(); }, auditIntervalMs);
    }
  };

  const stopAudit = () => {
    pinWatch?.stop();bitsWatch?.stop();
    stopped = true;
    socketConnected = false;
    requestController.abort();
    options.signal?.removeEventListener('abort', onAbortRequest);
    if (auditTimer !== undefined) {
      clearInterval(auditTimer);
      auditTimer = undefined;
    }
  };

  if (!options.cheermotes && !options.getCheermotes && options.loadCheermotes !== false) {
    void fetchTwitchCheermotes(auth, channel.id, requestController.signal)
      .then((cheermotes) => {
        if (stopped || requestController.signal.aborted) return;
        loadedCheermotes = cheermotes;
        options.onCheermotesLoaded?.(cheermotes);
      })
      .catch((error) => {
        if (stopped || requestController.signal.aborted) return;
        options.onError?.(error instanceof Error ? error : new Error('Twitch Cheermote enrichment failed'));
      });
  }

  const handleNotification = (envelope: TwitchEventSubEnvelope) => {
    if (!acceptMessage(envelope.metadata.message_id)) return;
    const context = {
      emotes: options.getEmotes?.() ?? options.emotes,
      getUserEmotes: options.getUserEmotes,
      cheermotes: currentCheermotes(),
      activeSubscriptions:activeSubscriptionTypes,
    };
    const event = normalizeTwitchEventSubNotification(envelope, context)
      ?? normalizeTwitchHypeTrainEvent(envelope, context);
    // Envelope IDs only suppress retries of the same EventSub delivery. A
    // notice and channel.chat.message can carry different envelope IDs for
    // the very same native message. Suppress those before notifying consumers.
    if (event?.message?.id && !acceptNativeMessage(
      `${event.platform}:${event.channelId ?? channel.id}:${event.message.id}`,
    )) return;
    // This connector receives from authenticated live EventSub. Pure
    // normalizers remain replay-safe and do not invent live provenance.
    if(event?.type==='message-delete'&&event.channelId===channel.id){const id=(event.data as {messageId?:string})?.messageId;if(id)pinWatch?.deleted(id);}
    if (event){hydrationSeen?.add(hydrationKey(event));options.onEvent({ ...event, origin: 'live' });}
  };

  const handleRevocation = (envelope: TwitchEventSubEnvelope) => {
    if (!acceptMessage(envelope.metadata.message_id)) return;
    const subscription = envelope.payload.subscription;
    if (subscription) {
      if (subscription.id) {
        subscriptionState.delete(subscription.id);
      } else {
        for (const [key, existing] of subscriptionState) {
          if (existing.type === subscription.type) subscriptionState.delete(key);
        }
      }
      reportSubscriptionState('revoked', subscription);
    }

    const event: ChatEvent = {
      id: envelope.metadata.message_id,
      type: 'system',
      platform: 'twitch',
      channelId: channel.id,
      channelName: channel.login,
      timestamp: Date.now(),
      origin: 'live',
      data: {
        kind: 'eventsub-revocation',
        subscriptionId: subscription?.id,
        subscriptionType: subscription?.type,
        version: subscription?.version,
        status: subscription?.status,
      },
      raw: envelope,
    };
    options.onEvent(event);
  };

  const socket = createTwitchEventSubSocket({
    ...options.socket,
    onStateChange: (state) => {
      socketConnected = state === 'connected';
      options.onStateChange?.(state);
      if(!stopped){if(socketConnected){pinWatch?.start();bitsWatch?.start();}else{pinWatch?.stop(true);bitsWatch?.stop();}}
    },
    onError: options.onError,
    onNotification: handleNotification,
    onRevocation: handleRevocation,
    onWelcome: async (session, { isServerReconnect }) => {
      sessionId = session.id;
      if (isServerReconnect) return;
      subscriptionState.clear();activeSubscriptionTypes.clear();
      const seen=new Set<string>();hydrationSeen=seen;
      if(options.broadcasterEvents&&options.hydrateBroadcasterState&&auth.userId===channel.id){
        options.onEvent({type:'broadcast-state-reset',platform:'twitch',channelId:channel.id,channelName:channel.login,timestamp:Date.now(),origin:'replay'});
      }
      const subscriptions = await subscribeTwitchChat(session.id, channel.id, auth, {
        subscriptions: requestedSubscriptions,
        signal: requestController.signal,
      });
      if (stopped || requestController.signal.aborted) return;
      // A WebSocket with zero active subscriptions is not a healthy chat
      // connection; Twitch will close it shortly after welcome. Reconnect
      // instead of telling consumers it is fully subscribed.
      if (subscriptions.length === 0) {
        throw new Error('Twitch EventSub welcome created no active subscriptions');
      }
      for (const subscription of subscriptions) {
        subscriptionState.set(subscriptionKey(subscription), subscription);
      }
      refreshActiveTypes();
      // Establish the required chat subscriptions first. Denial of optional
      // broadcaster events must not tear down a healthy chat connection.
      const optional = await Promise.allSettled(optionalTypes.map(async type=>{
        const result=await createTwitchEventSubSubscription(type,session.id,channel.id,auth,requestController.signal);
        if(!stopped&&!requestController.signal.aborted&&sessionId===session.id&&result?.type===type&&result.status==='enabled'){
          subscriptionState.set(subscriptionKey(result),result);activeSubscriptionTypes.add(type);
        }
        return result;
      }));
      if(stopped||requestController.signal.aborted||sessionId!==session.id)return;
      let degraded=false;
      for(let i=0;i<optional.length;i++){
        const result=optional[i]!;
        if(result.status==='fulfilled'&&result.value?.type===optionalTypes[i]&&result.value.status==='enabled'){
          subscriptionState.set(subscriptionKey(result.value),result.value);
        }else degraded=true;
      }
      reportSubscriptionState(degraded?'degraded':'subscribed');
      startAudit();
      if(options.broadcasterEvents&&options.hydrateBroadcasterState&&auth.userId===channel.id){
        const current=()=>!stopped&&!requestController.signal.aborted&&sessionId===session.id;
        const hydrate=fetchTwitchBroadcasterState(auth,channel,{signal:requestController.signal,
          onUnavailable:kind=>{if(current())options.onError?.(new Error('Twitch '+kind+' startup state unavailable'));},
        }).then(events=>{
          if(!current())return;
          // A live snapshot/terminal received during startup is newer evidence.
          for(const event of events)if(!seen.has(hydrationKey(event)))options.onEvent(event);
        });
        // Request only after the Shared Chat lifecycle subscription is active.
        // A live begin/update/end supersedes any outstanding HTTP observation.
        const shared=TWITCH_SHARED_CHAT_SUBSCRIPTIONS.every(type=>activeSubscriptionTypes.has(type))
          ?fetchTwitchSharedChatState(auth,channel,{signal:requestController.signal}).then(result=>{
            if(!current())return;
            if(!result.ok){options.onError?.(new Error('Twitch Shared Chat startup state unavailable'));return;}
            if(result.value&&!seen.has(hydrationKey(result.value)))options.onEvent(result.value);
          }):Promise.resolve();
        void Promise.allSettled([hydrate,shared]).then(()=>{
          if(hydrationSeen===seen)hydrationSeen=undefined;
        });
      }else if(hydrationSeen===seen)hydrationSeen=undefined;
    },
  });

  const abort = () => {
    stopAudit();
    socket.close();
  };
  options.signal?.addEventListener('abort', abort, { once: true });

  return {
    auth,
    channel,
    subscriptions: currentSubscriptions,
    cheermotes: currentCheermotes,
    close: () => {
      options.signal?.removeEventListener('abort', abort);
      stopAudit();
      socket.close();
    },
  };
}
