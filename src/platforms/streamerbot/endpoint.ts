export function streamerbotEndpoint(value: string) {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.hash || url.search ||
      !(url.protocol === 'wss:' || (url.protocol === 'ws:' && loopback))) {
    throw new Error('Streamer.bot requires WSS or loopback WS, without URL credentials, query or fragment');
  }
  return { scheme: url.protocol.slice(0, -1), host: url.hostname,
    port: Number(url.port || (url.protocol === 'wss:' ? 443 : 80)), endpoint: url.pathname };
}
