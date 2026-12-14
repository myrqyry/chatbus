import {createCompanionRoomPool} from '../companion/rooms';
import {matchesStreamerbotRoom,validateCompanionStreamerbotConfig,type CompanionStreamerbotConfig} from '../companion/streamerbot-config';
import type { IncomingMessage, ServerResponse, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { createChatBus, type ChatBusConnectionSpec } from '../bus';
import type { ChatConnectionState, ChatEvent } from '../types/chat';
import {
  parseRelayCommand,
  RELAY_PROTOCOL_VERSION,
  type RelayConnectRequest,
  type RelayServerPacket,
} from './protocol';

interface RelayCallbacks {
  onEvent(event: ChatEvent): void;
  onStateChange(state: ChatConnectionState): void;
  onError(error: Error): void;
}
interface RelayConnection { close(): void; }
type RelayConnector = (spec: ChatBusConnectionSpec, callbacks: RelayCallbacks) => Promise<RelayConnection>;

export interface ChatbusRelayServerOptions {
  server: HttpServer;
  path?: string;
  /** Per-client outbound backlog plus next UTF-8 packet, in bytes (default 1 MiB). */
  maxBufferedBytes?: number;
  authorizeUpgrade?: (request: IncomingMessage) => boolean;
  resolveConnection(request: RelayConnectRequest): ChatBusConnectionSpec | Promise<ChatBusConnectionSpec>;
  /** Test/host seam. Normal callers should let the relay use createChatBus(). */
  connect?: RelayConnector;
}

export interface ChatbusRelayServer { close(): void; }

const sameOrigin = (req: IncomingMessage): boolean => {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host === host;
  } catch { return false; }
};
const parseUpgradePathname = (rawUrl: string | undefined): string | null => {
  const target = rawUrl ?? '/';
  if (target.startsWith('//')) return null;
  try {
    return new URL(target, 'http://localhost').pathname;
  } catch { return null; }
};
const rejectUpgrade = (socket: Duplex, status = 403, reason = status === 400 ? 'Bad Request' : 'Forbidden') => {
  if (socket.destroyed) return;
  try {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* Peer may already be gone. */ }
  socket.destroy();
};
const defaultConnect: RelayConnector = async (spec, callbacks) => {
  const bus = createChatBus({
    onEvent: callbacks.onEvent,
    onConnectionStateChange: state => callbacks.onStateChange(state.state),
    onError: error => callbacks.onError(error),
  });
  try {
    const handle = await bus.connect(spec);
    return { close: () => { handle.close(); bus.close(); } };
  } catch (error) {
    bus.close();
    throw error;
  }
};

export function attachChatbusRelayServer(options: ChatbusRelayServerOptions): ChatbusRelayServer {
  const connector = options.connect ?? defaultConnect;
  return attachResolvedChatbusRelayServer({
    ...options,
    connect: (spec, callbacks, signal) => {
      const scopedSignal = spec.options.signal ? AbortSignal.any([spec.options.signal, signal]) : signal;
      const scopedSpec = { ...spec, options: { ...spec.options, signal: scopedSignal } } as ChatBusConnectionSpec;
      return connector(scopedSpec, callbacks);
    },
  });
}

// Internal host seam: resolve to the host's own typed room descriptor rather
// than pretending a non-native provider is a direct ChatBusConnectionSpec.
export function attachResolvedChatbusRelayServer<Room>(options:
  Omit<ChatbusRelayServerOptions, 'resolveConnection' | 'connect'> & {
    resolveConnection(request: RelayConnectRequest): Room | Promise<Room>;
    connect(room: Room, callbacks: RelayCallbacks, signal: AbortSignal): Promise<RelayConnection>;
  }): ChatbusRelayServer {
  const relayPath = options.path ?? '/api/chatbus/live';
  const maxBufferedBytes = options.maxBufferedBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxBufferedBytes) || maxBufferedBytes <= 0) {
    throw new RangeError('maxBufferedBytes must be a positive safe integer');
  }
  const wss = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: 16 * 1024 });
  const sessions = new Map<WebSocket, () => void>();
  let stopped = false;

  wss.on('connection', ws => {
    const controller = new AbortController();
    let connection: RelayConnection | undefined;
    let connecting = false;
    let closed = false;
    const dispose = () => {
      if (closed) return;
      closed = true;
      controller.abort();
      sessions.delete(ws);
      const handle = connection;
      connection = undefined;
      handle?.close();
    };
    sessions.set(ws, dispose);
    const isCurrent = () => !closed && !stopped && ws.readyState === WebSocket.OPEN;
    const emit = (packet: RelayServerPacket) => {
      if (!isCurrent()) return;
      const payload = JSON.stringify(packet);
      if (ws.bufferedAmount + Buffer.byteLength(payload) > maxBufferedBytes) {
        // Ordered chat cannot be silently coalesced or dropped. Disconnect
        // only this client and release its provider, even during connection.
        try { dispose(); } finally { ws.terminate(); }
        return;
      }
      ws.send(payload);
    };
    ws.on('message', async raw => {
      if (!isCurrent()) return;
      if (connection || connecting) { emit({ type: 'error', message: 'Relay socket already has a connection' }); return; }
      connecting = true;
      try {
        const command = parseRelayCommand(String(raw));
        const spec = await options.resolveConnection({ platform: command.platform, target: command.target });
        if (!isCurrent()) return;
        const handle = await options.connect(spec, {
          onEvent: event => emit({ type: 'event', event }),
          onStateChange: state => emit({ type: 'state', state }),
          onError: error => emit({ type: 'error', message: error.message }),
        }, controller.signal);
        if (!isCurrent()) { handle.close(); return; }
        connection = handle;
      } catch (error) {
        emit({ type: 'error', message: error instanceof Error ? error.message : 'Chatbus relay connection failed' });
      } finally { connecting = false; }
    });
    ws.on('close', dispose);
    ws.on('error', () => { dispose(); ws.terminate(); });
    emit({ type: 'ready', protocol: RELAY_PROTOCOL_VERSION });
  });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = parseUpgradePathname(req.url);
    if (pathname === null) {
      if (options.server.listenerCount('upgrade') === 1) rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (pathname !== relayPath) return;
    if (!sameOrigin(req) || (options.authorizeUpgrade && !options.authorizeUpgrade(req))) { rejectUpgrade(socket); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  };
  options.server.on('upgrade', onUpgrade);

  return {
    close() {
      if (stopped) return;
      stopped = true;
      options.server.off('upgrade', onUpgrade);
      for (const [socket, dispose] of sessions) { dispose(); socket.terminate(); }
      wss.close();
    },
  };
}

/** Shared settings for the local anonymous Kick relay. Presentation apps choose
 * whether historical messages should seed their view or only receive live chat. */
export function resolveLocalKickRelayConnection(request: RelayConnectRequest, history: boolean): ChatBusConnectionSpec {
  if (request.platform !== 'kick') throw new Error('Platform not enabled on the local Kick relay');
  const channel = request.target.trim();
  if (!/^[a-z0-9_-]{1,100}$/i.test(channel)) throw new Error('Invalid Kick relay target');
  return { platform: 'kick', options: {
    channel, emitInitialHistory: history, ...(history ? { initialHistoryLimit: 20 } : {}),
  } };
}

function isLoopbackRequest(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress;
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false;
  if (!request.headers.host) return false;
  try {
    const url = new URL('http://' + request.headers.host);
    return !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

export interface LocalKickRelayOptions {
  server: HttpServer;
  emitInitialHistory: boolean;
  streamerbot?: CompanionStreamerbotConfig;
  connect?: RelayConnector;
}

/** Mount on an existing local HTTP server. No additional service or port.
 * Reverse proxies must not forward the local control routes publicly. */
export function attachLocalKickRelay(options: LocalKickRelayOptions) {
  const streamerbot = options.streamerbot === undefined ? undefined : validateCompanionStreamerbotConfig(options.streamerbot);
  const platform = streamerbot?.platform ?? 'twitch';
  const target = streamerbot?.platform === 'youtube' ? streamerbot.videoId : streamerbot?.channelName;
  const room = streamerbot && target ? {platform,target} : undefined;
  const pool = createCompanionRoomPool(async (selected,signal,cb) => {
    if (!streamerbot || selected.kind !== 'streamerbot' || !matchesStreamerbotRoom(streamerbot,selected.platform,selected.target)) {
      throw Error('Streamer.bot room not configured');
    }
    const {connectStreamerbot} = await import('../platforms/streamerbot');
    return connectStreamerbot({...streamerbot,signal,onStateChange:cb.onStateChange,onError:cb.onError,
      onEvent:event=>{if(event.origin==='live')cb.onEvent(event);}});
  });
  type LocalRoute = {kind:'native';spec:ChatBusConnectionSpec} | {kind:'streamerbot';platform:'twitch'|'kick'|'youtube';target:string};
  const relay = attachResolvedChatbusRelayServer<LocalRoute>({
    server: options.server,
    authorizeUpgrade: isLoopbackRequest,
    resolveConnection: request => {
      if(room && matchesStreamerbotRoom(streamerbot,request.platform,request.target)) return {kind:'streamerbot',...room};
      return {kind:'native',spec:resolveLocalKickRelayConnection(request, options.emitInitialHistory)};
    },
    connect: async (selected,callbacks,signal) => {
      if(selected.kind==='streamerbot')return pool.subscribe({...selected,key:'streamerbot:'+selected.platform+':'+selected.target},callbacks);
      const spec=selected.spec;
      const scopedSignal=spec.options.signal?AbortSignal.any([spec.options.signal,signal]):signal;
      return (options.connect??defaultConnect)({...spec,options:{...spec.options,signal:scopedSignal}} as ChatBusConnectionSpec,callbacks);
    },
  });
  let closed = false;
  return {
    handleStatus(request: IncomingMessage, response: ServerResponse): boolean {
      if (request.url?.split('?')[0] !== '/api/chatbus/status') return false;
      const available = !closed && isLoopbackRequest(request);
      const status = !available ? 404 : request.method !== 'GET' ? 405 : 200;
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(JSON.stringify(status === 200
        ? { available: true, mode: 'local', protocol: RELAY_PROTOCOL_VERSION, platforms: room && room.platform !== 'kick' ? ['kick', room.platform] : ['kick'], ...(room ? {streamerbotRoom:room} : {}) }
        : { available: false }));
      return true;
    },
    close() { if (!closed) { closed = true; relay.close(); pool.close(); } },
  };
}

export {createKickWebhookReceiver,fetchKickWebhookPublicKey,createKickWebhookKeyCache} from '../platforms/kick/webhook';
export type {KickWebhookOptions,KickWebhookSubscription,KickWebhookResult,KickWebhookKeyCache} from '../platforms/kick/webhook';
export {reconcileKickWebhookSubscriptions,removeKickWebhookSubscriptions} from '../platforms/kick/subscriptions';
export type {KickSubscriptionOptions,KickRegisteredSubscription,KickRemoveSubscriptionOptions} from '../platforms/kick/subscriptions';

export {openKickSqliteDeliveryStore} from '../platforms/kick/delivery-store';
export type {KickDeliveryStore,KickDeliveryClaim,KickSqliteDeliveryStore} from '../platforms/kick/delivery-store';
export {createKickWebhookIngress,createKickSubscriptionRegistry} from '../platforms/kick/webhook-ingress';
export type {KickWebhookIngressOptions,KickSubscriptionRegistry} from '../platforms/kick/webhook-ingress';
