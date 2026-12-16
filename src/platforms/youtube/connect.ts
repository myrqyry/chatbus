import { fetchWithTimeout } from '../../network/fetch';
import type { ChatEvent } from '../../types/chat';
import { normalizeYouTubeLiveChatMessage } from './normalize';
import type {
  YouTubeChatConnection,
  YouTubeConnectOptions,
  YouTubeLiveChatListResponse,
  YouTubeLiveChatMessageResource,
  YouTubeResolvedLiveChat,
} from './types';

const API_BASE = 'https://www.googleapis.com/youtube/v3';
const MIN_POLL_MS = 100;
const DEFAULT_POLL_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;
const DEDUPE_MAX = 2_000;

const credentialsFor = (options: Pick<YouTubeConnectOptions, 'apiKey' | 'accessToken' | 'apiKeyHeader'>) => {
  const apiKey = options.apiKey?.trim();
  const accessToken = options.accessToken?.trim();
  if (!apiKey && !accessToken) {
    throw new Error('YouTube chat requires an API key or OAuth access token');
  }
  return { apiKey, accessToken, apiKeyHeader:options.apiKeyHeader===true };
};

const request = async (
  path: string,
  params: URLSearchParams,
  credentials: ReturnType<typeof credentialsFor>,
  signal?: AbortSignal,
): Promise<Response> => {
  const headers:Record<string,string>={};
  if(credentials.apiKey){
    if(credentials.apiKeyHeader)headers['X-Goog-Api-Key']=credentials.apiKey;
    else params.set('key',credentials.apiKey);
  }
  if(credentials.accessToken)headers.Authorization='Bearer '+credentials.accessToken;
  return fetchWithTimeout(`${API_BASE}${path}?${params.toString()}`, { headers, signal, credentials:'omit',redirect:'error' }, 10_000, 0);
};

class YouTubeApiError extends Error {
  readonly status: number;
  readonly reason?: string;
  readonly retryAfterMs?: number;

  constructor(label: string, status: number, message?: string, reason?: string, retryAfterMs?: number) {
    super(`${label} failed with ${status}${message ? `: ${message}` : ''}`);
    this.name = 'YouTubeApiError';
    this.status = status;
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Retry-After can be a number of seconds or an HTTP date. */
const retryAfterMs = (header: string | null): number | undefined => {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) {
    const delay = seconds * 1_000;
    return Number.isFinite(delay) && delay >= 0 ? delay : undefined;
  }
  const deadline = Date.parse(header);
  return Number.isFinite(deadline) ? Math.max(0, deadline - Date.now()) : undefined;
};

const responseError = async (response: Response, label: string): Promise<YouTubeApiError> => {
  let message: string | undefined;
  let reason: string | undefined;
  try {
    const payload = await response.json() as {
      error?: { message?: string; errors?: Array<{ reason?: string }> };
    };
    message = payload.error?.message;
    reason = payload.error?.errors?.find((entry) => entry.reason)?.reason;
  } catch {
    // Status is still useful when Google does not return JSON.
  }
  return new YouTubeApiError(
    label, response.status, message, reason,
    retryAfterMs(response.headers.get('Retry-After')),
  );
};

const TERMINAL_LIVE_CHAT_REASONS = new Set([
  'forbidden',
  'liveChatDisabled',
  'liveChatEnded',
  'liveChatNotFound',
  'quotaExceeded',
  'dailyLimitExceeded',
  'keyInvalid',
  'accessNotConfigured',
  'ipRefererBlocked',
]);

export async function resolveYouTubeLiveChat(
  videoId: string,
  options: Pick<YouTubeConnectOptions, 'apiKey' | 'accessToken' | 'apiKeyHeader' | 'signal'>,
): Promise<YouTubeResolvedLiveChat> {
  const normalizedVideoId = videoId.trim();
  if (!normalizedVideoId) throw new Error('YouTube video id must not be empty');
  const credentials = credentialsFor(options);
  const params = new URLSearchParams({
    part: 'liveStreamingDetails,snippet',
    id: normalizedVideoId,
  });
  const response = await request('/videos', params, credentials, options.signal);
  if (!response.ok) throw await responseError(response, 'YouTube video lookup');
  const payload = await response.json() as {
    items?: Array<{
      id?: string;
      snippet?: { channelId?: string; channelTitle?: string };
      liveStreamingDetails?: { activeLiveChatId?: string };
    }>;
  };
  const item = payload.items?.[0];
  if(item?.id!==undefined&&item.id!==normalizedVideoId)throw Error('YouTube video lookup identity mismatch');
  const liveChatId = item?.liveStreamingDetails?.activeLiveChatId;
  if (!liveChatId) throw new Error(`YouTube video has no active live chat: ${normalizedVideoId}`);
  return {
    videoId: normalizedVideoId,
    ...(item?.id===normalizedVideoId&&/^[A-Za-z0-9_-]{11}$/.test(normalizedVideoId)&&
      typeof item.snippet?.channelId==='string'&&/^UC[A-Za-z0-9_-]{22}$/.test(item.snippet.channelId)&&
      typeof liveChatId==='string'&&liveChatId.length<=512
      ?{verifiedBroadcast:{videoId:normalizedVideoId,channelId:item.snippet.channelId,liveChatId}}:{}),
    liveChatId,
    channelId: item?.snippet?.channelId,
    channelName: item?.snippet?.channelTitle,
  };
}

const waitChunk = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => signal.removeEventListener('abort', abort);
  const finish = () => {
    cleanup();
    resolve();
  };
  const abort = () => {
    if (timer !== undefined) clearTimeout(timer);
    cleanup();
    reject(new DOMException('The operation was aborted.', 'AbortError'));
  };
  if (signal.aborted) return abort();
  signal.addEventListener('abort', abort, { once: true });
  timer = setTimeout(finish, ms);
});

const waitFor = async (ms:number,signal:AbortSignal):Promise<void> => {
  // Browser and Node timers have a signed 32-bit delay limit.
  while(ms>2_147_483_647){await waitChunk(2_147_483_647,signal);ms-=2_147_483_647;}
  await waitChunk(ms,signal);
};

const isAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

export async function connectYouTubeChat(options: YouTubeConnectOptions): Promise<YouTubeChatConnection> {
  const credentials = credentialsFor(options);
  if (!options.liveChatId?.trim() && !options.videoId?.trim()) {
    throw new Error('YouTube chat requires videoId or liveChatId');
  }
  if (options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');

  const resolved: YouTubeResolvedLiveChat = options.liveChatId?.trim()
    ? {
        videoId: options.videoId?.trim() || undefined,
        liveChatId: options.liveChatId.trim(),
        channelId: options.channelId,
        channelName: options.channelName,
      }
    : await resolveYouTubeLiveChat(options.videoId!, options);

  if(options.signal?.aborted)throw new DOMException('The operation was aborted.', 'AbortError');
  if(resolved.verifiedBroadcast&&options.channelId!==undefined&&options.channelId!==resolved.verifiedBroadcast.channelId)
    throw Error('YouTube channel does not match verified video');
  const liveChat: YouTubeResolvedLiveChat = {
    ...resolved,
    channelId: options.channelId ?? resolved.channelId,
    channelName: options.channelName ?? resolved.channelName,
  };
  const verifiedBroadcast=liveChat.verifiedBroadcast&&{...liveChat.verifiedBroadcast};
  const controller = new AbortController();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener('abort', close);
    controller.abort();
    options.onStateChange?.('disconnected');
  };
  options.signal?.addEventListener('abort', close, { once: true });
  let pageToken: string | undefined;
  let connected = false;
  let firstPage = true;
  let reconnectAttempt = 0;
  let providerPollMs = 0;
  let offlineEventSent = false;
  const seen = new Set<string>();
  let activePoll:ChatEvent|undefined,lastPollSignature='',lastPollAt=0;
  const normalize=(item:YouTubeLiveChatMessageResource)=>normalizeYouTubeLiveChatMessage(item,{
    liveChatId:liveChat.liveChatId,videoId:liveChat.videoId,channelId:liveChat.channelId,channelName:liveChat.channelName,
  });
  const endActivePoll=()=>{
    if(!activePoll)return;
    const data=activePoll.data as {id:string;title:string};
    options.onEvent({...activePoll,timestamp:Date.now(),origin:'live',raw:undefined,data:{id:data.id,title:data.title,phase:'end',status:'no longer active'}});
    activePoll=undefined;lastPollSignature='';lastPollAt=0;
  };

  const eventKey = (item: YouTubeLiveChatMessageResource): string => {
    if (item.snippet?.type === 'tombstone') return `${item.id}:tombstone`;
    if (item.snippet?.type === 'giftEvent') {
      return `${item.id}:gift:${item.snippet.giftEventDetails?.giftMetadata?.comboCount ?? 0}`;
    }
    if (item.snippet?.type === 'pollEvent') {
      return `${item.id}:poll:${JSON.stringify(item.snippet.pollDetails ?? null)}`;
    }
    return item.id;
  };

  const remember = (item: YouTubeLiveChatMessageResource): boolean => {
    const key = eventKey(item);
    if (seen.has(key)) return false;
    if (item.snippet?.type !== 'tombstone' && seen.has(`${item.id}:tombstone`)) return false;
    seen.add(key);
    while (seen.size > DEDUPE_MAX) {
      const oldest = seen.values().next().value as string | undefined;
      if (!oldest) break;
      seen.delete(oldest);
    }
    return true;
  };

  const emitOffline = (offlineAt: string) => {
    if (offlineEventSent) return;
    offlineEventSent = true;
    options.onEvent({
      id: `youtube-offline:${liveChat.liveChatId}:${offlineAt}`,
      type: 'stream-offline',
      platform: 'youtube',
      channelId: liveChat.channelId,
      channelName: liveChat.channelName,
      timestamp: Number.isFinite(Date.parse(offlineAt)) ? Date.parse(offlineAt) : Date.now(),
      origin: 'live',
      data: { videoId: liveChat.videoId, liveChatId: liveChat.liveChatId, offlineAt },
    });
  };

  const loop = async () => {
    options.onStateChange?.('connecting');
    while (!controller.signal.aborted) {
      try {
        const params = new URLSearchParams({
          part: 'id,snippet,authorDetails',
          liveChatId: liveChat.liveChatId,
          // Non-finite caller values (NaN/Infinity) must fall back to defaults,
          // not be serialized onto the wire via Math.min/Math.max propagation.
          maxResults: String(Math.min(2000, Math.max(200, Number.isFinite(options.maxResults) ? options.maxResults! : 500))),
          profileImageSize: String(Math.min(720, Math.max(16, Number.isFinite(options.profileImageSize) ? options.profileImageSize! : 88))),
        });
        if (pageToken) params.set('pageToken', pageToken);
        const response = await request('/liveChat/messages', params, credentials, controller.signal);
        if (!response.ok) throw await responseError(response, 'YouTube live chat request');
        const payload = await response.json() as YouTubeLiveChatListResponse;
        if (controller.signal.aborted) break;
        pageToken = payload.nextPageToken ?? pageToken;

        const wasConnected=connected;
        if (!connected) {
          connected = true;
          options.onStateChange?.('connected');
        }
        reconnectAttempt = 0;

        const current=payload.activePollItem?normalize(payload.activePollItem):null;
        const currentActive=current?.type==='poll'&&(current.data as {phase?:string}).phase==='progress'?current:undefined;
        const pageItems=[...(payload.items??[]),...(payload.activePollItem&&current?.type!=='poll'?[payload.activePollItem]:[])];
        const shouldEmit=!firstPage||options.emitInitialHistory!==false;
        for(const item of pageItems){
          if(item.snippet?.liveChatId!==undefined&&item.snippet.liveChatId!==liveChat.liveChatId)continue;
          if(!item.id||!remember(item))continue;
          const event=normalize(item);
          if(!event)continue;
          if(event.type==='poll'){
            if(activePoll?.id===event.id&&(event.data as {phase?:string}).phase==='end'&&currentActive?.id!==event.id){
              options.onEvent(event);activePoll=undefined;lastPollSignature='';lastPollAt=0;
            }
            continue;
          }
          if(shouldEmit){
            const evidence=verifiedBroadcast&&item.snippet?.liveChatId===verifiedBroadcast.liveChatId&&
              Number.isFinite(Date.parse(item.snippet.publishedAt??''))?{...verifiedBroadcast}:undefined;
            options.onEvent({...event,origin:firstPage?'replay':'live',
              ...(evidence?{data:{...(event.data&&typeof event.data==='object'?event.data:{}),youtubeBroadcast:evidence}}:{})});
          }
        }
        if(activePoll&&activePoll.id!==currentActive?.id){
          if(current?.type==='poll'&&current.id===activePoll.id&&(current.data as {phase?:string}).phase==='end'){
            options.onEvent(current);activePoll=undefined;lastPollSignature='';lastPollAt=0;
          }else endActivePoll();
        }
        if(currentActive){
          const signature=JSON.stringify(currentActive.data),now=Date.now();
          const changed=signature!==lastPollSignature;
          if(changed||!wasConnected||now-lastPollAt>=60000){
            options.onEvent({...currentActive,origin:!wasConnected||!changed?'replay':'live'});
            lastPollSignature=signature;lastPollAt=now;
          }
          activePoll=currentActive;
        }
        firstPage = false;

        if (payload.offlineAt) {
          emitOffline(payload.offlineAt);
          break;
        }

        const interval=payload.pollingIntervalMillis;
        // Keep the last valid provider cadence when a response omits it or is malformed.
        if(typeof interval==='number'&&Number.isSafeInteger(interval)&&interval>0)providerPollMs=interval;
        const pollMs = Math.max(MIN_POLL_MS,Number.isFinite(options.minPollMs)?options.minPollMs!:0,providerPollMs||DEFAULT_POLL_MS);
        await waitFor(pollMs, controller.signal);
      } catch (error) {
        if (controller.signal.aborted || isAbort(error)) break;
        const resolvedError = error instanceof Error ? error : new Error('YouTube chat connection failed');
        if(credentials.apiKey&&resolvedError.message.includes(credentials.apiKey))resolvedError.message=resolvedError.message.replaceAll(credentials.apiKey,'[redacted]');
        options.onError?.(resolvedError);
        if (error instanceof YouTubeApiError && ((error.reason && TERMINAL_LIVE_CHAT_REASONS.has(error.reason)) || ([400,401,403,404].includes(error.status) && error.reason!=='rateLimitExceeded' && error.reason!=='userRateLimitExceeded'))) {
          if (error.reason === 'liveChatEnded') {
            options.onEvent({
              id: `youtube-chat-ended:${liveChat.liveChatId}`,
              type: 'system',
              platform: 'youtube',
              channelId: liveChat.channelId,
              channelName: liveChat.channelName,
              timestamp: Date.now(),
              origin: 'live',
              data: { kind: 'chat-ended', reason: error.reason, liveChatId: liveChat.liveChatId },
            });
          }
          break;
        }
        connected = false;
        options.onStateChange?.('reconnecting');
        const backoffMs = Math.max(providerPollMs,Number.isFinite(options.minPollMs)?options.minPollMs!:0,Math.min(1_000 * (2 ** reconnectAttempt++), MAX_RECONNECT_MS));
        const retryDelay = error instanceof YouTubeApiError &&
          (error.status === 429 || error.status === 503 || error.status===403)
          ? error.retryAfterMs : undefined;
        // Never retry sooner than YouTube's explicit Retry-After, even if it exceeds our normal cap.
        const delay = retryDelay === undefined ? backoffMs : Math.max(backoffMs, retryDelay);
        try {
          await waitFor(delay, controller.signal);
        } catch {
          break;
        }
      }
    }
    close();
  };

  void loop();

  return {
    liveChat,
    close,
  };
}
