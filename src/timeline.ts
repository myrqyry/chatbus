import type { ChatEvent, ChatPlatform, ChatUser } from './types/chat';
import {
  channelIdentityOf,
  deletionWindowMatches,
  messageKeyOf,
  normalizedChannelId,
  normalizedChannelName,
  sameChannelIdentity,
  timelineDeletionWindow,
  type ChannelIdentity,
  type DeletionWindow,
  type MessageKey,
} from './identity/channelIdentity';

export const DEFAULT_CHAT_TIMELINE_LIMIT = 100;

export type { ChannelIdentity, DeletionWindow, MessageKey } from './identity/channelIdentity';

export type ChatTimelineDeletionReason =
  | 'message-delete'
  | 'user-timeout'
  | 'user-ban'
  | 'chat-clear'
  | 'chat-clear-user';

export interface ChatTimelineDeletion {
  reason: ChatTimelineDeletionReason;
  timestamp: number;
  eventId?: string;
}

export interface ChatTimelineEntry {
  event: ChatEvent;
  deleted: boolean;
  deletion?: ChatTimelineDeletion;
}

export interface ChatTimelineOptions {
  limit?: number;
}

export interface ChatTimelineSnapshotOptions {
  includeDeleted?: boolean;
  platform?: ChatPlatform;
  channelId?: string;
  channelName?: string;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

const dataString = (event: ChatEvent, key: string): string | undefined => {
  const data = asRecord(event.data);
  return typeof data?.[key] === 'string' ? data[key] as string : undefined;
};

const systemKind = (event: ChatEvent): string | undefined => dataString(event, 'kind');

const normalizedName = normalizedChannelName;
const normalizedId = normalizedChannelId;

const eventChannelId = (event: ChatEvent): string | undefined =>
  normalizedId(event.channelId) ?? normalizedId(event.message?.channelId);

const eventChannelName = (event: ChatEvent): string | undefined =>
  event.channelName ?? event.message?.channelName;

const sameChannel = (left: ChatEvent, right: ChatEvent): boolean =>
  sameChannelIdentity(channelIdentityOf(left), channelIdentityOf(right));

const targetUserFrom = (event: ChatEvent): Partial<ChatUser> | undefined => {
  // Producers put the moderated user in data.targetUserId/targetUsername and,
  // when an actor is known, the moderator in event.user — never read the
  // actor as the deletion target when explicit target fields are present.
  const id = dataString(event, 'targetUserId');
  const username = dataString(event, 'targetUsername');
  if (id || username) return { platform: event.platform, id, username: username ?? '' };
  if (event.user?.id || event.user?.username) return event.user;
  return undefined;
};

const sameUser = (candidate: ChatUser, target: Partial<ChatUser>): boolean => {
  if (target.id && candidate.id) return candidate.id === target.id;
  const targetUsername = normalizedName(target.username);
  return Boolean(targetUsername && normalizedName(candidate.username) === targetUsername);
};

const timelineMutation = (event: ChatEvent): ChatTimelineDeletionReason | null => {
  if (event.type === 'message-delete') return 'message-delete';
  if (event.type === 'user-timeout') return 'user-timeout';
  if (event.type === 'user-ban') return 'user-ban';
  if (event.type !== 'system') return null;

  const kind = systemKind(event);
  if (kind === 'chat-clear') return 'chat-clear';
  if (kind === 'chat-clear-user') return 'chat-clear-user';
  return null;
};

const isRenderableTimelineEvent = (event: ChatEvent): boolean => {
  if (timelineMutation(event)) return false;
  // High-frequency audience evidence is not a chat row.
  if (event.platform==='tiktok'&&event.type==='system'&&dataString(event,'source')==='tiktok-live'&&['tiktok-like','tiktok-share','tiktok-join'].includes(systemKind(event)??'')) return false;
  switch (event.type) {
    case 'message':
    case 'subscription':
    case 'gift-subscription':
    case 'cheer':
    case 'raid':
    case 'follow':
    case 'donation':
    case 'reward-redemption':
    case 'system':
      return true;
    default:
      return false;
  }
};

const markDeleted = (
  entries: readonly ChatTimelineEntry[],
  event: ChatEvent,
  reason: ChatTimelineDeletionReason,
  predicate: (entry: ChatTimelineEntry) => boolean,
): ChatTimelineEntry[] => entries.map((entry) => {
  if (entry.deleted || !entry.event.message || !predicate(entry)) return entry;
  return {
    ...entry,
    deleted: true,
    deletion: {
      reason,
      timestamp: event.timestamp,
      ...(event.id ? { eventId: event.id } : {}),
    },
  };
});

const applyMutation = (
  entries: readonly ChatTimelineEntry[],
  event: ChatEvent,
  reason: ChatTimelineDeletionReason,
): ChatTimelineEntry[] => {
  if (reason === 'message-delete') {
    // event.id can identify the deletion *delivery*, not its target message.
    const messageId = dataString(event, 'messageId');
    if (!messageId) return [...entries];
    return markDeleted(entries, event, reason, (entry) =>
      sameChannel(entry.event, event) && entry.event.message?.id === messageId);
  }

  if (reason === 'chat-clear') {
    return markDeleted(entries, event, reason, (entry) => sameChannel(entry.event, event));
  }

  const target = targetUserFrom(event);
  if (!target) return [...entries];
  return markDeleted(entries, event, reason, (entry) =>
    sameChannel(entry.event, event) &&
    Boolean(entry.event.message?.user && sameUser(entry.event.message.user, target)));
};

const insertByTimestamp = (
  entries: readonly ChatTimelineEntry[],
  entry: ChatTimelineEntry,
): ChatTimelineEntry[] => {
  const next = [...entries];
  const index = next.findIndex((candidate) => candidate.event.timestamp > entry.event.timestamp);
  if (index === -1) next.push(entry);
  else next.splice(index, 0, entry);
  return next;
};

const normalizeLimit = (limit: number | undefined): number => {
  const resolved = limit ?? DEFAULT_CHAT_TIMELINE_LIMIT;
  if (!Number.isInteger(resolved) || resolved < 1) {
    throw new RangeError('ChatTimeline limit must be a positive integer');
  }
  return resolved;
};

const trimToLimit = (
  entries: readonly ChatTimelineEntry[],
  limit: number,
): ChatTimelineEntry[] => entries.length > limit ? entries.slice(entries.length - limit) : [...entries];

export function reduceChatTimeline(
  entries: readonly ChatTimelineEntry[],
  event: ChatEvent,
  options: ChatTimelineOptions = {},
): ChatTimelineEntry[] {
  const limit = normalizeLimit(options.limit);
  const mutation = timelineMutation(event);
  if (mutation) return trimToLimit(applyMutation(entries, event, mutation), limit);
  if (!isRenderableTimelineEvent(event)) return trimToLimit(entries, limit);

  // One native message can arrive via both a chat notice and the ordinary
  // message feed. Keep the first delivery, scoped to its actual channel.
  const key = messageKeyOf(event);
  if (key && entries.some((entry) => {
    const existing = messageKeyOf(entry.event);
    return existing !== undefined &&
      existing.messageId === key.messageId &&
      sameChannelIdentity(existing.channel, key.channel);
  })) {
    return trimToLimit(entries, limit);
  }

  return trimToLimit(insertByTimestamp(entries, {
    event,
    deleted: false,
  }), limit);
}

export function reduceChatEvents(
  events: Iterable<ChatEvent>,
  options: ChatTimelineOptions = {},
): ChatTimelineEntry[] {
  const timeline = new ChatTimeline(options);
  timeline.applyMany(events);
  return timeline.snapshot();
}

const matchesSnapshotFilter = (
  entry: ChatTimelineEntry,
  options: ChatTimelineSnapshotOptions,
): boolean => {
  if (options.includeDeleted === false && entry.deleted) return false;
  if (options.platform && entry.event.platform !== options.platform) return false;
  if (options.channelId && eventChannelId(entry.event) !== options.channelId) return false;
  if (
    options.channelName &&
    normalizedName(eventChannelName(entry.event)) !== normalizedName(options.channelName)
  ) return false;
  return true;
};

export class ChatTimeline {
  readonly limit: number;
  private entries: ChatTimelineEntry[] = [];
  // A deletion can precede the message it targets. Bound pending mutations
  // independently from the renderable timeline; no timers or global state.
  private pendingMessageDeletes: ChatEvent[] = [];
  // Interval-based moderation windows. Visibility is derived from these so
  // late/out-of-order deliveries (and snapshots) are classified consistently
  // instead of mutating one event at a time.
  private deletionWindows: DeletionWindow[] = [];

  constructor(options: ChatTimelineOptions = {}) {
    this.limit = normalizeLimit(options.limit);
  }

  get size(): number {
    return this.entries.length;
  }

  private ingest(event: ChatEvent): void {
    if (event.type === 'message-delete' && dataString(event, 'messageId') &&
      (eventChannelId(event) || eventChannelName(event))) {
      this.pendingMessageDeletes.push(event);
      if (this.pendingMessageDeletes.length > this.limit * 2) {
        this.pendingMessageDeletes.shift();
      }
    }

    const window = timelineDeletionWindow(event);
    if (window) {
      this.deletionWindows.push(window);
      if (this.deletionWindows.length > this.limit * 2) {
        this.deletionWindows.shift();
      }
      this.applyWindowsToEntries();
    }

    this.entries = reduceChatTimeline(this.entries, event, { limit: this.limit });
    if (window) this.applyWindowsToEntries();

    if (event.message?.id && isRenderableTimelineEvent(event)) {
      const pendingIndex = this.pendingMessageDeletes.findIndex((deletion) =>
        dataString(deletion, 'messageId') === event.message?.id && sameChannel(event, deletion));
      if (pendingIndex !== -1) {
        // Consume the pending deletion: it targeted this delivery. Leaving it
        // buffered would suppress/delete a later, unrelated delivery that
        // reuses the same message ID after this entry has been evicted.
        const [pending] = this.pendingMessageDeletes.splice(pendingIndex, 1);
        this.entries = reduceChatTimeline(this.entries, pending!, { limit: this.limit });
      }
      this.applyWindowsToEntries();
    }
  }

  private applyWindowsToEntries(): void {
    if (!this.deletionWindows.length) return;
    this.entries = this.entries.map((entry) => {
      if (entry.deleted || !entry.event.message) return entry;
      const window = this.deletionWindows.find((candidate) =>
        deletionWindowMatches(
          candidate,
          entry.event.platform,
          channelIdentityOf(entry.event),
          entry.event.message?.user?.id,
          entry.event.message?.user?.username,
          entry.event.timestamp,
        ));
      if (!window) return entry;
      return {
        ...entry,
        deleted: true,
        deletion: {
          reason: window.reason,
          timestamp: window.fromMs,
          ...(window.eventId ? { eventId: window.eventId } : {}),
        },
      };
    });
  }

  apply(event: ChatEvent): ChatTimelineEntry[] {
    this.ingest(event);
    return this.snapshot({ includeDeleted: true });
  }

  applyMany(events: Iterable<ChatEvent>): ChatTimelineEntry[] {
    for (const event of events) this.ingest(event);
    return this.snapshot({ includeDeleted: true });
  }

  restore(entries: readonly ChatTimelineEntry[]): void {
    // A snapshot cannot represent unseen deletions; never carry pending
    // mutations from a previous, unrelated timeline across restore.
    this.pendingMessageDeletes = [];
    this.deletionWindows = [];
    const sorted = entries.map((entry) => ({
      ...entry,
      deletion: entry.deletion ? { ...entry.deletion } : undefined,
    })).sort((a, b) => a.event.timestamp - b.event.timestamp);
    this.entries = trimToLimit(sorted, this.limit);
  }

  snapshot(options: ChatTimelineSnapshotOptions = {}): ChatTimelineEntry[] {
    return this.entries
      .filter((entry) => matchesSnapshotFilter(entry, options))
      .map((entry) => ({
        ...entry,
        deletion: entry.deletion ? { ...entry.deletion } : undefined,
      }));
  }

  visibleEvents(options: Omit<ChatTimelineSnapshotOptions, 'includeDeleted'> = {}): ChatEvent[] {
    return this.snapshot({ ...options, includeDeleted: false }).map((entry) => entry.event);
  }

  clear(): void {
    this.entries = [];
    this.pendingMessageDeletes = [];
    this.deletionWindows = [];
  }
}
