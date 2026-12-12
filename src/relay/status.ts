import { RELAY_PROTOCOL_VERSION, isRelayPlatform, type RelayPlatform } from './protocol';

export interface LocalChatbusRelayStatus {
  available: boolean;
  protocol: typeof RELAY_PROTOCOL_VERSION;
  platforms: RelayPlatform[];
  streamerbotRoom?: {platform:'twitch'|'kick'|'youtube';target:string};
}

const unavailable = (): LocalChatbusRelayStatus => ({
  available: false, protocol: RELAY_PROTOCOL_VERSION, platforms: [],
});
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

/** Discover the same-origin relay, not upstream provider readiness. */
export async function getLocalChatbusRelayStatus(
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<LocalChatbusRelayStatus> {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 2000);
  try {
    const response = await fetcher('/api/chatbus/status', { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return unavailable();
    const value: unknown = await response.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
    const body = value as Record<string, unknown>;
    if (controller.signal.aborted || body.available !== true ||
        body.protocol !== RELAY_PROTOCOL_VERSION || !Array.isArray(body.platforms)) {
      return unavailable();
    }
    const platforms = [...new Set(body.platforms.filter(isRelayPlatform))];
    const raw = body.streamerbotRoom;
    let streamerbotRoom: LocalChatbusRelayStatus['streamerbotRoom'];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const {platform,target} = raw as Record<string,unknown>;
      if ((platform==='twitch'||platform==='kick'||platform==='youtube') && platforms.includes(platform) &&
          typeof target==='string' && (platform==='youtube'?/^[A-Za-z0-9_-]{11}$/:/^[a-z0-9_]{1,25}$/).test(target)) {
        streamerbotRoom={platform,target};
      }
    }
    return { available: true, protocol: RELAY_PROTOCOL_VERSION, platforms, ...(streamerbotRoom ? {streamerbotRoom}: {}) };
  } catch {
    return unavailable();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (signal?.aborted) throw abortError();
  }
}
