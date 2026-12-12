import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createHash } from 'node:crypto';
import type { ChatConnectionState, ChatEvent } from '../src/types/chat';
import { connectStreamerbot, TWITCH_EVENTS } from '@myrqyry/chatbus/streamerbot';

const servers: WebSocketServer[] = [];
const handles: { close(): void }[] = [];
afterEach(async () => {
  handles.splice(0).forEach(handle => handle.close());
  for (const server of servers.splice(0)) {
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('fixture condition timed out');
};
const hash = (value: string) => createHash('sha256').update(value).digest('base64');
async function fixture(broadcaster = 'example', auth = false, rejectSubscribe = false) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const peers: WebSocket[] = [];
  const requests: string[] = [];
  server.on('connection', socket => {
    peers.push(socket);
    const info = { name: 'fixture', version: '1.0.7', source: 'websocketServer' };
    socket.on('message', message => {
      const req = JSON.parse(message.toString());
      requests.push(req.request);
      const respond = (data: object, status = 'ok') =>
        socket.send(JSON.stringify({ id: req.id, status, ...data }));
      switch (req.request) {
        case 'GetInfo': respond({ info }); break;
        case 'Authenticate': respond({}, req.authentication === hash(hash('fixture-passwordsalt') + 'challenge') ? 'ok' : 'error'); break;
        case 'GetEvents': respond({ events: { twitch: [...TWITCH_EVENTS] } }); break;
        case 'GetBroadcaster': respond({ platforms: { twitch: { broadcastUser: broadcaster, broadcastUserId: 42 } }, connected: ['twitch'], disconnected: [] }); break;
        case 'Subscribe': respond({ events: req.events }, rejectSubscribe ? 'error' : 'ok'); break;
        default: respond({}, 'error');
      }
    });
    socket.send(JSON.stringify({ request: 'Hello', info,
      ...(auth ? { authentication: { salt: 'salt', challenge: 'challenge' } } : {}) }));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return { url: 'ws://127.0.0.1:' + address.port, peers, requests };
}
function send(socket: WebSocket, id: string, isTest = false) {
  socket.send(JSON.stringify({ timeStamp: '2026-01-02T03:04:05Z', event: { source: 'Twitch', type: 'ChatMessage' },
    data: { messageId: id, user: { id: 'u', login: 'alice' }, broadcaster: { id: '42', login: 'example' }, text: 'hello', isTest } }));
}

describe('Streamer.bot SDK transport over a real loopback WebSocket', () => {
  it('authenticates, verifies broadcaster, subscribes, deduplicates and reconnects', async () => {
    const { url, peers, requests } = await fixture('example', true);
    const events: ChatEvent[] = [], states: ChatConnectionState[] = [];
    const handle = connectStreamerbot({ url, channelName: 'example', password: 'fixture-password',
      onEvent: e => events.push(e), onStateChange: s => states.push(s) });
    handles.push(handle);
    await until(() => handle.state() === 'connected');
    expect(requests).toEqual(['Authenticate', 'GetEvents', 'GetBroadcaster', 'Subscribe']);
    send(peers[0], 'one'); send(peers[0], 'one'); send(peers[0], 'test', true);
    await until(() => events.length === 1);
    expect(events[0]).toMatchObject({ origin: 'live', id: 'one', channelId: '42' });
    peers[0].close();
    await until(() => peers.length === 2 && handle.state() === 'connected');
    send(peers[1], 'one'); send(peers[1], 'two');
    await until(() => events.length === 2);
    expect(events.map(e => e.id)).toEqual(['one', 'two']);
    expect(states).toContain('reconnecting');
    handle.close();
    expect(handle.state()).toBe('disconnected');
    await until(() => peers[1].readyState === 3);
  }, 12000);
  it('does not mark an unauthenticated local feed live', async () => {
    const { url, peers } = await fixture();
    const events: ChatEvent[] = [];
    const handle = connectStreamerbot({ url, channelName: 'example', onEvent: e => events.push(e) });
    handles.push(handle);
    await until(() => handle.state() === 'connected');
    send(peers[0], 'one');
    await until(() => events.length === 1);
    expect(events[0].origin).toBeUndefined();
  });
  it('fails closed for a mismatched broadcaster and rejected subscription', async () => {
    for (const [name, rejected] of [['other', false], ['example', true]] as const) {
      const { url, peers } = await fixture(name, false, rejected);
      const events: ChatEvent[] = [], errors: Error[] = [];
      const handle = connectStreamerbot({ url, channelName: 'example', onEvent: e => events.push(e),
        onError: e => errors.push(e) });
      handles.push(handle);
      await until(() => errors.length > 0);
      expect(handle.state()).not.toBe('connected');
      if (peers[0]?.readyState === 1) send(peers[0], 'one');
      handle.close();
      expect(events).toEqual([]);
    }
  });
  it('rejects plaintext non-loopback endpoints and URL credentials', () => {
    for (const url of ['ws://example.com:8080', 'ws://user:password@127.0.0.1:8080']) {
      expect(() => connectStreamerbot({ url, channelName: 'example', onEvent: () => {} })).toThrow();
    }
  });
});
