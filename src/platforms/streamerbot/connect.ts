import { StreamerbotClient, type SubscribeResponse } from '@streamerbot/client';
import type { ChatConnectionState, ChatEvent } from '../../types/chat';
import type { EmoteSet } from '../../types/emotes';
import { normalizeStreamerbotEvent, TWITCH_EVENTS, type StreamerbotRoom } from './normalize';

export interface StreamerbotConnectOptions {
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

function endpoint(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash || url.search ||
      !(url.protocol === 'wss:' || (url.protocol === 'ws:' && loopback))) {
    throw new Error('Streamer.bot requires WSS or loopback WS, without URL credentials, query or fragment');
  }
  return { scheme: url.protocol.slice(0, -1), host: url.hostname,
    port: Number(url.port || (url.protocol === 'wss:' ? 443 : 80)), endpoint: url.pathname };
}

const canonical = (name: string) => name.trim().replace(/^#/, '').toLowerCase();
const HANDSHAKE_TIMEOUT = 30_000;
const MAX_DEDUPE_LIMIT = 8192;

/** Read-only Twitch adapter. The official SDK owns protocol authentication and
 * requests; this adapter owns subscription admission, room scope, and teardown. */
export function connectStreamerbot(options: StreamerbotConnectOptions): StreamerbotConnection {
  const address = endpoint(options.url ?? 'ws://127.0.0.1:8080/');
  const channelName = canonical(options.channelName);
  if (!channelName) throw new Error('Streamer.bot channelName is required');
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
            const twitch = broadcaster.platforms?.twitch;
            const rawId: unknown = twitch?.broadcastUserId;
            const channelId = typeof rawId === 'string' && /^\d+$/.test(rawId) ? rawId :
              typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : undefined;
            if (broadcaster.status !== 'ok' || !twitch || !channelId ||
                typeof twitch.broadcastUser !== 'string' || canonical(twitch.broadcastUser) !== channelName ||
                (options.channelId && channelId !== options.channelId) ||
                !broadcaster.connected?.includes('twitch')) {
              return fail(instance, 'Streamer.bot Twitch broadcaster does not match configured room', false);
            }
            room = { channelName, channelId, emotes: options.emotes };
            // SDK 2.0.2's subscribe() checks exact-case keys in GetEvents,
            // whose documented response uses lower-case categories. Use its
            // public request() API with the documented Subscribe wire shape.
            const subscription = await instance.request<SubscribeResponse>({ request: 'Subscribe', events: { Twitch: [...TWITCH_EVENTS] } });
            if (closed || client !== instance) return;
            if (subscription.status !== 'ok' ||
                !Array.isArray(subscription.events?.Twitch) ||
                !TWITCH_EVENTS.every(type => subscription.events.Twitch!.includes(type))) {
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
        if (closed || client !== instance || !admitted || !room) return;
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
