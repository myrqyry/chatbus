import type { ChatConnectionState, ChatEvent, ChatPlatform } from './types/chat';
import { connectKickChat } from './platforms/kick/connect';
import type { KickConnectOptions } from './platforms/kick/types';
import { connectTwitchChat } from './platforms/twitch/connect';
import type { TwitchConnectOptions } from './platforms/twitch/types';
import { connectYouTubeChat } from './platforms/youtube/connect';
import type { YouTubeConnectOptions } from './platforms/youtube/types';
import type { YouTubeInnertubeOptions, YouTubeInnertubeConnection } from './platforms/youtube/innertube';
import { connectTikTokChat, normalizeTikTokChannel, type TikTokConnectOptions } from './platforms/tiktok';

export interface ChatBusConnectionState {
  id: string;
  platform: Exclude<ChatPlatform, 'custom'>;
  target: string;
  state: ChatConnectionState;
}

export interface ChatBusErrorContext {
  id: string;
  platform: Exclude<ChatPlatform, 'custom'>;
  target: string;
}

export interface ChatBusOptions {
  onEvent: (event: ChatEvent) => void;
  onConnectionStateChange?: (connection: ChatBusConnectionState) => void;
  onError?: (error: Error, context: ChatBusErrorContext) => void;
  /** Node-only adapter supplied by the optional InnerTube entrypoint. Never bundled into the browser main entry. */
  connectYouTubeInnertube?: (options: YouTubeInnertubeOptions) => Promise<YouTubeInnertubeConnection>;
}

type ManagedTwitchOptions = Omit<TwitchConnectOptions, 'onEvent' | 'onStateChange' | 'onError'>;
type ManagedKickOptions = Omit<KickConnectOptions, 'onEvent' | 'onStateChange' | 'onError'>;
type ManagedYouTubeOptions = Omit<YouTubeConnectOptions, 'onEvent' | 'onStateChange' | 'onError'>;
type ManagedInnertubeOptions = Omit<YouTubeInnertubeOptions, 'onEvent' | 'onStateChange' | 'onError'>;

export type ChatBusConnectionSpec =
  | { id?: string; platform: 'twitch'; options: ManagedTwitchOptions }
  | { id?: string; platform: 'kick'; options: ManagedKickOptions }
  | { id?: string; platform: 'youtube'; transport?: 'official'; options: ManagedYouTubeOptions }
  | { id?: string; platform: 'youtube'; transport: 'innertube'; options: ManagedInnertubeOptions }
  | { id?: string; platform: 'tiktok'; options: Omit<TikTokConnectOptions, 'onEvent' | 'onStateChange' | 'onError'> };

export interface ChatBusConnectionHandle {
  id: string;
  platform: Exclude<ChatPlatform, 'custom'>;
  target: string;
  close: () => void;
}

export interface ChatBus {
  connect: (spec: ChatBusConnectionSpec) => Promise<ChatBusConnectionHandle>;
  disconnect: (id: string) => boolean;
  states: () => ChatBusConnectionState[];
  close: () => void;
}

const targetFor = (spec: ChatBusConnectionSpec): string => {
  if (spec.platform === 'youtube') {
    if (spec.transport === 'innertube') {
      return spec.options.handle?.trim() || spec.options.channelId?.trim() || spec.options.liveId?.trim() || '';
    }
    return spec.options.videoId?.trim() || spec.options.liveChatId?.trim() || 'youtube';
  }
  if (spec.platform === 'tiktok') return normalizeTikTokChannel(spec.options.channel);
  return spec.options.channel.trim();
};

export function createChatBus(options: ChatBusOptions): ChatBus {
  const handles = new Map<string, ChatBusConnectionHandle>();
  const pending = new Map<string, () => void>();
  const state = new Map<string, ChatBusConnectionState>();

  const updateState = (
    id: string,
    platform: Exclude<ChatPlatform, 'custom'>,
    target: string,
    next: ChatConnectionState,
  ) => {
    const previous = state.get(id);
    if (previous?.state === next && previous.platform === platform && previous.target === target) return;
    const value = { id, platform, target, state: next };
    state.set(id, value);
    options.onConnectionStateChange?.(value);
  };

  const connect = async (spec: ChatBusConnectionSpec): Promise<ChatBusConnectionHandle> => {
    const target = targetFor(spec);
    if (!target) throw new Error(`${spec.platform} connection target must not be empty`);
    const id = spec.id?.trim() || `${spec.platform}:${target.toLowerCase()}`;
    if (handles.has(id) || pending.has(id)) throw new Error(`Chatbus connection already exists: ${id}`);

    const context: ChatBusErrorContext = { id, platform: spec.platform, target };
    const controller = new AbortController();
    const signal = spec.options.signal
      ? AbortSignal.any([spec.options.signal, controller.signal])
      : controller.signal;
    const cancel = () => {
      controller.abort();
      updateState(id, spec.platform, target, 'disconnected');
    };
    pending.set(id, cancel);
    const onStateChange = (next: ChatConnectionState) => {
      if (!controller.signal.aborted) updateState(id, spec.platform, target, next);
    };
    const onError = (error: Error) => {
      if (!controller.signal.aborted) options.onError?.(error, context);
    };
    const onEvent = (event: ChatEvent) => {
      if (!controller.signal.aborted) options.onEvent(event);
    };
    updateState(id, spec.platform, target, 'connecting');

    try {
      signal.throwIfAborted();
      let closeConnection: () => void;
      if (spec.platform === 'twitch') {
        const connection = await connectTwitchChat({
          ...spec.options,
          signal,
          onEvent,
          onStateChange,
          onError,
        });
        closeConnection = connection.close;
      } else if (spec.platform === 'kick') {
        const connection = await connectKickChat({
          ...spec.options,
          signal,
          onEvent,
          onStateChange,
          onError,
        });
        closeConnection = connection.close;
      } else if (spec.platform === 'tiktok') {
        const connection = connectTikTokChat({...spec.options, signal, onEvent, onStateChange, onError});
        closeConnection = connection.close;
      } else if (spec.transport === 'innertube') {
        if (!options.connectYouTubeInnertube) {
          throw new Error('YouTube InnerTube requires the optional Node connector; use createNodeChatBus or inject connectYouTubeInnertube');
        }
        const connection = await options.connectYouTubeInnertube({
          ...spec.options, signal, onEvent, onStateChange, onError,
        });
        closeConnection = connection.close;
      } else {
        const connection = await connectYouTubeChat({
          ...spec.options,
          signal,
          onEvent,
          onStateChange,
          onError,
        });
        closeConnection = connection.close;
      }

      if (signal.aborted) {
        closeConnection();
        signal.throwIfAborted();
      }
      let closed = false;
      const handle: ChatBusConnectionHandle = {
        id,
        platform: spec.platform,
        target,
        close: () => {
          if (closed) return;
          closed = true;
          controller.abort();
          closeConnection();
          handles.delete(id);
          updateState(id, spec.platform, target, 'disconnected');
        },
      };
      handles.set(id, handle);
      pending.delete(id);
      return handle;
    } catch (error) {
      pending.delete(id);
      if (signal.aborted) {
        updateState(id, spec.platform, target, 'disconnected');
        signal.throwIfAborted();
      }
      const resolved = error instanceof Error ? error : new Error(`Failed to connect ${spec.platform}`);
      updateState(id, spec.platform, target, 'error');
      options.onError?.(resolved, context);
      throw error;
    }
  };

  return {
    connect,
    disconnect: (id) => {
      const handle = handles.get(id);
      if (!handle) return false;
      handle.close();
      return true;
    },
    states: () => [...state.values()],
    close: () => {
      for (const cancel of [...pending.values()]) cancel();
      for (const handle of [...handles.values()]) handle.close();
    },
  };
}
