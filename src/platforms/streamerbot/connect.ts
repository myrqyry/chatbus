import { streamerbotEndpoint } from './endpoint';
import { StreamerbotClient, type SubscribeResponse } from '@streamerbot/client';
import type { ChatConnectionState, ChatEvent } from '../../types/chat';
import type { EmoteSet } from '../../types/emotes';
import { KICK_EVENTS, KICK_SESSION_EVENTS, YOUTUBE_EVENTS } from './other-platforms';
import { normalizeStreamerbotEvent, TWITCH_EVENTS, type StreamerbotRoom } from './normalize';

export interface StreamerbotConnectOptions {
  platform?: 'twitch' | 'kick' | 'youtube';
  /** Required for YouTube; exact case-sensitive video identity. */
  videoId?: string;
  channelName: string;
  channelId?: string;
  url?: string;
  password?: string;
  emotes?: EmoteSet;
  onEvent: (event: ChatEvent) => void;
  onStateChange?: (state: ChatConnectionState) => void;
  onError?: (error: Error) => void;
  signal?: AbortSignal;
  dedupeLimit?: number;
}

export interface StreamerbotConnection {
  close(): void;
  state(): ChatConnectionState;
}


const canonical = (name: string) => name.trim().replace(/^#/, '').toLowerCase();
const HANDSHAKE_TIMEOUT = 30_000;
const MAX_DEDUPE_LIMIT = 8192;

/** Read-only platform adapter. The official SDK owns protocol authentication and
 * requests; this adapter owns subscription admission, room scope, and teardown. */
export function connectStreamerbot(options: StreamerbotConnectOptions): StreamerbotConnection {
  const address = streamerbotEndpoint(options.url ?? 'ws://127.0.0.1:8080/');
  const platform = options.platform ?? 'twitch';
  if (platform !== 'twitch' && platform !== 'kick' && platform !== 'youtube') throw Error('Unsupported Streamer.bot platform');
  const channelName = platform === 'youtube' ? options.channelName.trim() : canonical(options.channelName);
  if (!channelName) throw new Error('Streamer.bot channelName is required');
  if (platform === 'youtube' && (!options.channelId || !/^UC[A-Za-z0-9_-]{22}$/.test(options.channelId) ||
      !options.videoId || !/^[A-Za-z0-9_-]{11}$/.test(options.videoId))) {
    throw Error('Streamer.bot YouTube requires exact channel and video IDs');
  }
  const source = platform === 'kick' ? 'Kick' : platform === 'youtube' ? 'YouTube' : 'Twitch';
  const eventNames = platform === 'kick' ? [...KICK_EVENTS, ...KICK_SESSION_EVENTS] :
    platform === 'youtube' ? [...YOUTUBE_EVENTS] : [...TWITCH_EVENTS];
  const limit = options.dedupeLimit ?? 1024;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_DEDUPE_LIMIT) {
    throw new Error('Invalid Streamer.bot deduplication limit');
  }

  let current: ChatConnectionState = 'idle';
  let closed = false;
  let client: StreamerbotClient | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  const seen = new Set<string>();
  let pinnedChannelId = options.channelId;
  const transition = (state: ChatConnectionState) => {
    if (current === state) return;
    current = state;
    options.onStateChange?.(state);
  };
  const disconnect = (instance: StreamerbotClient) => {
    void instance.disconnect().catch(() => { /* retired SDK instance */ });
  };
  const fail = (instance: StreamerbotClient, detail: string, retry: boolean) => {
    if (closed || client !== instance) return;
    client = undefined;
    clearTimeout(handshakeTimer);
    disconnect(instance);
    transition('error');
    if (closed) return;
    options.onError?.(new Error(detail));
    if (!retry || closed) return;
    transition('reconnecting');
    if (closed) return;
    retryTimer = setTimeout(open, Math.min(30_000, 1000 * 2 ** Math.min(attempts++, 5)));
  };

  function open() {
    if (closed) return;
    transition(attempts ? 'reconnecting' : 'connecting');
    if (closed) return;
    let room: StreamerbotRoom | undefined;
    let admitted = false;
    const instance = new StreamerbotClient({
      ...address, password: options.password, immediate: false, autoReconnect: false,
      logger: null,
      onError: () => fail(instance, 'Streamer.bot connection failed', true),
      onDisconnect: () => fail(instance, 'Streamer.bot disconnected', true),
      onConnect: () => {
        void (async () => {
          try {
            if (closed || client !== instance) return;
            if (options.password && !instance.authenticated) {
              return fail(instance, 'Streamer.bot authentication not established', false);
            }
            const broadcaster = await instance.getBroadcaster();
            if (closed || client !== instance) return;
            // The installed SDK predates Kick's documented broadcaster shape.
            const accounts = broadcaster.platforms as Record<string, Record<string, unknown> | undefined>;
            const account = accounts?.[platform];
            const rawId = platform === 'kick' ? account?.broadcasterUserId : account?.broadcastUserId;
            const rawName = platform === 'kick' ? account?.broadcasterLogin : account?.broadcastUser;
            const channelId = platform === 'youtube' ?
              (typeof rawId === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(rawId) ? rawId : undefined) :
              (typeof rawId === 'string' && /^\d+$/.test(rawId) ? rawId :
                typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : undefined);
            if (broadcaster.status !== 'ok' || !account || !channelId ||
                (platform !== 'youtube' && (typeof rawName !== 'string' || canonical(rawName) !== channelName)) ||
                (pinnedChannelId && channelId !== pinnedChannelId) ||
                !broadcaster.connected?.some(value => value === platform)) {
              return fail(instance, 'Streamer.bot broadcaster does not match configured room', false);
            }
            pinnedChannelId = channelId;
            room = { platform, channelName, channelId, videoId: options.videoId, emotes: options.emotes };
            // Use the documented Subscribe envelope rather than SDK helper,
            // which checks case-sensitive discovery keys.
            const subscription = await instance.request<SubscribeResponse>({ request: 'Subscribe',
              events: { [source]: eventNames } });
            if (closed || client !== instance) return;
            const acknowledged = subscription.status === 'ok' ? (subscription.events as Record<string, unknown> | undefined)?.[source] : undefined;
            if (subscription.status !== 'ok' || !Array.isArray(acknowledged) ||
                !eventNames.every(type => acknowledged.includes(type))) {
              return fail(instance, 'Streamer.bot did not acknowledge the requested event subscription', false);
            }
            clearTimeout(handshakeTimer);
            admitted = true;
            attempts = 0;
            transition('connected');
          } catch {
            fail(instance, 'Streamer.bot room verification or subscription failed', false);
          }
        })();
      },
      onData: (raw: unknown) => {
        if (closed || client !== instance) return;
        const header = (raw as { event?: { source?: string; type?: string } } | null)?.event;
        // Kick's broadcaster-only social events have no room identifier.
        // Retire the session when the account or chat connection changes.
        if (platform === 'kick' && header?.source === 'Kick' &&
            KICK_SESSION_EVENTS.some(type => type === header.type)) {
          fail(instance, 'Streamer.bot Kick broadcaster session changed', false);
          return;
        }
        if (!admitted || !room) return;
        const event = normalizeStreamerbotEvent(raw, room);
        if (!event || event.origin === 'test') return;
        // Do not allow unlabelled or unauthenticated upstream data to become
        // privileged live evidence for downstream automation.
        const payload = raw as { data?: { isTest?: unknown; message?: { isTest?: unknown } } };
        if (instance.authenticated &&
            (payload.data?.isTest === false || payload.data?.message?.isTest === false)) {
          event.origin = 'live';
        }
        if (event.id) {
          const key = JSON.stringify([event.channelId, event.type, event.id]);
          if (seen.has(key)) return;
          seen.add(key);
          if (seen.size > limit) seen.delete(seen.values().next().value!);
        }
        options.onEvent(event);
      },
    });
    client = instance;
    handshakeTimer = setTimeout(() => fail(instance, 'Streamer.bot handshake timed out', true), HANDSHAKE_TIMEOUT);
    void instance.connect().catch(() => fail(instance, 'Streamer.bot connection failed', true));
  }

  const close = () => {
    if (closed) return;
    closed = true;
    options.signal?.removeEventListener('abort', close);
    clearTimeout(retryTimer);
    clearTimeout(handshakeTimer);
    const instance = client;
    client = undefined;
    if (instance) disconnect(instance);
    seen.clear();
    transition('disconnected');
  };
  if (options.signal?.aborted) close();
  else {
    options.signal?.addEventListener('abort', close, { once: true });
    open();
  }
  return { close, state: () => current };
}
