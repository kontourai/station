import {
  type StationStateScope,
  stationPartitionKey,
} from '../../connections/station-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { notifyTranscriptReaders } from './sequencedLiveEvents';
import type { OrchestrationEvent } from './types';

export const SEMANTIC_DELIVERY_SPILL_CHARS = 24_000;
const SEMANTIC_DELIVERY_MAX_EVENTS = 4_096;
const SEMANTIC_DELIVERY_MAX_THREADS = 64;
const SEMANTIC_DELIVERY_TOTAL_CHARS = 96_000;

type DeltaEvent = Extract<
  OrchestrationEvent,
  { method: 'content.text-delta' | 'content.reasoning-delta' }
>;

interface Segment {
  event: DeltaEvent;
  chunks: string[];
  provenance?: unknown;
}

export let deviceBuffer: SemanticDeliveryBuffer | undefined;

export function createDeviceSemanticDeliveryBuffer(
  dispatch: (
    apiBase: string,
    event: OrchestrationEvent,
    provenance?: unknown,
    station?: StationStateScope,
  ) => void,
): SemanticDeliveryBuffer {
  const enabled = () =>
    deviceSettingsStore.get('featureSettings').bufferedDelivery === true;
  const buffer = new SemanticDeliveryBuffer(
    (event, apiBase, provenance, station) =>
      dispatch(apiBase, event, provenance, station),
    enabled,
    deviceOwnerOf,
    notifyTranscriptReaders,
  );
  let unsubscribeChat: (() => void) | undefined = buffer.bindChatOwnership();
  deviceSettingsStore.subscribe(() => {
    if (enabled()) unsubscribeChat ??= buffer.bindChatOwnership();
    else {
      buffer.flushAll();
      unsubscribeChat?.();
      unsubscribeChat = undefined;
    }
  });
  deviceBuffer = buffer;
  return buffer;
}

interface PendingThread {
  apiBase: string;
  owner: string;
  station?: StationStateScope;
  segments: Segment[];
  chars: number;
  events: number;
  ids: Set<string>;
}

function isDelta(event: OrchestrationEvent): event is DeltaEvent {
  return (
    event.method === 'content.text-delta' ||
    event.method === 'content.reasoning-delta'
  );
}

function deviceOwnerOf(threadId: string, station?: StationStateScope): string {
  const key = activeChatsStore.getChatKeyForExecutionSession(threadId, station);
  const chat = key ? activeChatsStore.getSnapshot()[key] : undefined;
  return chat
    ? `${key}\u0000${chat.conversationId ?? ''}\u0000${chat.currentSessionId ?? ''}`
    : '';
}

function sameSegment(a: DeltaEvent, b: DeltaEvent): boolean {
  return (
    a.method === b.method && a.turnId === b.turnId && a.itemId === b.itemId
  );
}

/**
 * Device-local projection buffer for #585.
 *
 * The canonical event stream is still captured and persisted event by event;
 * this class only controls when one browser applies deltas to its active-chat
 * projection. A non-delta is a semantic boundary and can never overtake text
 * produced before it. Arrays keep accumulation linear; joining happens once
 * when a bounded buffer is flushed.
 */
export class SemanticDeliveryBuffer {
  private readonly pending = new Map<string, PendingThread>();
  private readonly interruptions = new Map<string, number>();
  private totalChars = 0;

  constructor(
    private readonly dispatch: (
      event: OrchestrationEvent,
      apiBase: string,
      provenance?: unknown,
      station?: StationStateScope,
    ) => void,
    private readonly buffered: () => boolean,
    private readonly ownerOf: (
      threadId: string,
      station?: StationStateScope,
    ) => string = () => 'owner',
    private readonly onChange?: (
      apiBase: string,
      discarded?: ReadonlySet<string>,
    ) => void,
  ) {}
  offer(
    event: OrchestrationEvent,
    apiBase = '',
    provenance?: unknown,
    station?: StationStateScope,
  ): void {
    const owner = this.ownerOf(event.threadId, station);
    if (!owner) {
      this.dispatch(event, apiBase, provenance, station);
      return;
    }
    const key = this.key(apiBase, event.threadId, station);
    if (!isDelta(event) || !this.buffered()) {
      this.flushKey(key);
      this.dispatch(event, apiBase, provenance, station);
      return;
    }

    if (
      (!this.pending.has(key) &&
        this.pending.size >= SEMANTIC_DELIVERY_MAX_THREADS) ||
      (this.totalChars > 0 &&
        this.totalChars + event.delta.length > SEMANTIC_DELIVERY_TOTAL_CHARS)
    )
      this.flushAll();

    let held = this.pending.get(key);
    if (
      held &&
      (held.chars + event.delta.length > SEMANTIC_DELIVERY_SPILL_CHARS ||
        held.events >= SEMANTIC_DELIVERY_MAX_EVENTS)
    ) {
      this.flushKey(key);
      held = undefined;
    }
    // A larger delta cannot be split without inventing event boundaries.
    if (event.delta.length > SEMANTIC_DELIVERY_SPILL_CHARS) {
      this.dispatch(event, apiBase, provenance, station);
      return;
    }
    if (!held) {
      held = {
        apiBase,
        owner,
        station,
        segments: [],
        chars: 0,
        events: 0,
        ids: new Set(),
      };
      this.pending.set(key, held);
    }

    const last = held.segments.at(-1);
    if (last && sameSegment(last.event, event)) {
      last.chunks.push(event.delta);
    } else {
      held.segments.push({
        event,
        chunks: [event.delta],
        provenance,
      });
    }
    held.chars += event.delta.length;
    this.totalChars += event.delta.length;
    held.events += 1;
    if (event.eventId) held.ids.add(event.eventId);
    if (held.events === 1) this.onChange?.(apiBase);
  }

  heldIds(
    apiBase: string,
    threadId: string,
    station?: StationStateScope,
  ): ReadonlySet<string> | undefined {
    return this.pending.get(this.key(apiBase, threadId, station))?.ids;
  }

  flushApiBase(apiBase: string): void {
    for (const [key, held] of [...this.pending.entries()]) {
      if (held.apiBase === apiBase) this.flushKey(key);
    }
  }

  dropApiBase(apiBase: string): void {
    for (const [key, held] of [...this.pending.entries()]) {
      if (held.apiBase === apiBase) this.dropKey(key);
    }
  }

  interruptApiBase(apiBase: string, terminal: boolean): void {
    const generation = (this.interruptions.get(apiBase) ?? 0) + 1;
    this.interruptions.set(apiBase, generation);
    if (terminal) {
      this.dropApiBase(apiBase);
      return;
    }
    queueMicrotask(() => {
      if (this.interruptions.get(apiBase) === generation)
        this.flushApiBase(apiBase);
    });
  }

  dropChangedOwners(): void {
    for (const [key, held] of [...this.pending.entries()]) {
      const threadId = held.segments[0]?.event.threadId;
      if (
        threadId !== undefined &&
        held.owner !== this.ownerOf(threadId, held.station)
      )
        this.dropKey(key);
    }
  }

  private takeKey(key: string) {
    const held = this.pending.get(key);
    if (!held) return;
    this.pending.delete(key);
    this.totalChars -= held.chars;
    return held;
  }

  private dropKey(key: string) {
    const held = this.takeKey(key);
    if (held) this.onChange?.(held.apiBase, held.ids);
  }

  private flushKey(key: string): void {
    const held = this.takeKey(key);
    if (!held) return;
    this.onChange?.(held.apiBase);
    for (const segment of held.segments) {
      this.dispatch(
        {
          ...segment.event,
          delta: segment.chunks.join(''),
        } as OrchestrationEvent,
        held.apiBase,
        segment.provenance,
        held.station,
      );
    }
  }

  flushAll(): void {
    for (const key of [...this.pending.keys()]) this.flushKey(key);
  }

  pendingThreadCount(): number {
    return this.pending.size;
  }

  bindChatOwnership(): () => void {
    return activeChatsStore.subscribe(() => {
      this.dropChangedOwners();
    });
  }

  private key(
    apiBase: string,
    threadId: string,
    station?: StationStateScope,
  ): string {
    return JSON.stringify([
      apiBase,
      stationPartitionKey(station ?? apiBase),
      threadId,
    ]);
  }
}
