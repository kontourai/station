import {
  applyChildWorkDelta,
  type ChildWorkDelta,
  childWorkDeltaFromLegacyClaudeTaskNotification,
  childWorkKey,
  createEmptyChildWorkRegistry,
} from '@kontourai/station-contracts/child-work';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import {
  observedAssistantMessageId,
  projectRuntimeEventsToMessages,
} from '@kontourai/station-shared/runtime-event-projection';
import type {
  ChildTranscriptRow,
  TranscriptChild,
  TranscriptChildren,
} from './transcript-child-work';
import type { TranscriptRow } from './transcriptProjection';

// Only transcript readers and the inspector need the event fold. Message
// renderers on Home consume the projected children through context.
const EMPTY: TranscriptChildren = new Map();
type TranscriptEvents = readonly { event: CanonicalRuntimeEvent }[];

/** Keep one window per reader. Prose and reasoning cannot move an existing
 * spawn. The next tool or child update replays the full window, including
 * that prose, so new spawns get the current text offsets.
 */
export function createTranscriptChildProjector() {
  let previous:
    | {
        sessionId: string;
        events: TranscriptEvents;
        children: TranscriptChildren;
      }
    | undefined;
  return (sessionId: string, events: TranscriptEvents | undefined) => {
    const prior = previous;
    const children =
      prior?.sessionId === sessionId &&
      events &&
      events.length >= prior.events.length &&
      events.every(({ event }, index) =>
        index < prior.events.length
          ? event === prior.events[index].event
          : event.method === 'content.text-delta' ||
            event.method === 'content.reasoning-delta',
      )
        ? prior.children
        : foldTranscriptChildren(events);
    previous =
      events && children.size ? { sessionId, events, children } : undefined;
    return children;
  };
}

function deltaFor(event: CanonicalRuntimeEvent): ChildWorkDelta | undefined {
  if (event.method === 'child-work.updated') return event.delta;
  // Pre-#2457 Claude history: the same translation the server projection and
  // the live client registry apply.
  if (event.method === 'extension.notification')
    return childWorkDeltaFromLegacyClaudeTaskNotification(
      event,
      event.threadId,
    );
  return undefined;
}

function reporterOf(delta: ChildWorkDelta): string {
  return delta.kind === 'upsert'
    ? delta.item.reporterThreadId
    : delta.reporterThreadId;
}

export function foldTranscriptChildren(
  events: TranscriptEvents | undefined,
): TranscriptChildren {
  // Only these events can produce a child delta. Most transcript windows
  // need no per-turn offsets or tool anchors at all.
  if (
    !events?.some(
      ({ event }) =>
        event.method === 'child-work.updated' ||
        event.method === 'extension.notification',
    )
  )
    return EMPTY;
  const registries = new Map<
    string,
    ReturnType<typeof createEmptyChildWorkRegistry>
  >();
  const spawns = new Map<string, TranscriptChild['spawn']>();
  const providers = new Map<string, string>();
  const textOffsets = new Map<string, number>();
  const anchors = new Map<string, string>();
  const turnTextOffsets = new Map<string, number>();
  const tools = new Set<string>();
  const lastToolByTurn = new Map<string, string>();
  for (const [eventIndex, { event }] of events.entries()) {
    if (event.method === 'turn.started') {
      const turn = JSON.stringify([event.threadId, event.turnId]);
      const messageId = observedAssistantMessageId(event.eventId);
      if (messageId) {
        anchors.set(turn, messageId);
      }
      // A steer flushes the preceding assistant row in the shared projection.
      textOffsets.set(turn, 0);
      lastToolByTurn.delete(turn);
    }
    if (event.method === 'tool.started' || event.method === 'tool.completed') {
      const call = JSON.stringify([event.threadId, event.toolCallId]);
      if (event.turnId && !tools.has(call))
        lastToolByTurn.set(
          JSON.stringify([event.threadId, event.turnId]),
          event.toolCallId,
        );
      tools.add(call);
    }
    if (event.method === 'content.text-delta') {
      const turn = JSON.stringify([event.threadId, event.turnId]);
      textOffsets.set(turn, (textOffsets.get(turn) ?? 0) + event.delta.length);
      turnTextOffsets.set(
        turn,
        (turnTextOffsets.get(turn) ?? 0) + event.delta.length,
      );
    }
    if (event.method === 'session.exited') {
      for (const [key, registry] of registries) {
        registries.set(
          key,
          applyChildWorkDelta(registry, {
            kind: 'snapshot',
            producer: 'engine-subagent',
            reporterThreadId: event.threadId,
            running: [],
          }),
        );
      }
      continue;
    }
    const delta = deltaFor(event);
    if (
      !delta ||
      delta.kind === 'not-reported' ||
      reporterOf(delta) !== event.threadId
    )
      continue;
    providers.set(event.threadId, event.provider);
    const running =
      delta.kind === 'snapshot'
        ? delta.running
        : delta.kind === 'upsert'
          ? [delta.item]
          : [];
    // Ask the canonical row projector about the spawn prefix rather than
    // maintaining a second list of event shapes that happen to create rows.
    const spawnRows = running.some(
      (item) => !spawns.has(childWorkKey(item)) && item.parent?.turnId,
    )
      ? projectRuntimeEventsToMessages(
          events.slice(0, eventIndex + 1).map((entry) => entry.event),
          { stableIds: true },
        )
      : [];
    for (const item of running) {
      const key = childWorkKey(item);
      if (!registries.has(key))
        registries.set(key, createEmptyChildWorkRegistry());
      if (!spawns.has(key) && item.parent?.turnId) {
        const { turnId } = item.parent;
        const turn = JSON.stringify([event.threadId, turnId]);
        const messageId = anchors.get(turn);
        spawns.set(key, {
          turnId,
          eventIndex,
          // A segment empty at spawn stays standalone even if prose arrives.
          // This decision is replayable and never reparents an existing card.
          standalone: !spawnRows.some(
            (row) =>
              row.role === 'assistant' &&
              row.metadata?.sessionId === event.threadId &&
              (messageId !== undefined
                ? row.id === messageId
                : !row.metadata?.turnId || row.metadata.turnId === turnId),
          ),
          toolAnchor: spawnRows.some(
            (row) =>
              row.role === 'assistant' &&
              row.metadata?.sessionId === event.threadId &&
              row.parts.some(
                (part) =>
                  part.type === 'tool-invocation' &&
                  part.toolCallId === item.parent?.toolCallId,
              ),
          ),
          messageId,
          afterToolCallId: lastToolByTurn.get(turn),
          turnTextOffset: turnTextOffsets.get(turn) ?? 0,
          textOffset: textOffsets.get(turn) ?? 0,
        });
      }
    }
    // Terminal identity can recover a loaded call's child when its running
    // listing is outside the window. It supplies no fallback spawn position.
    if (delta.kind === 'settle' && !registries.has(childWorkKey(delta)))
      registries.set(childWorkKey(delta), createEmptyChildWorkRegistry());
    for (const [key, registry] of registries) {
      if (
        delta.kind !== 'snapshot' &&
        key !== childWorkKey(delta.kind === 'upsert' ? delta.item : delta)
      )
        continue;
      const scoped =
        delta.kind === 'snapshot'
          ? {
              ...delta,
              running: delta.running.filter(
                (item) => childWorkKey(item) === key,
              ),
            }
          : delta;
      registries.set(key, applyChildWorkDelta(registry, scoped));
    }
  }
  const children = new Map<string, TranscriptChild>();
  for (const [key, registry] of registries) {
    const item = registry.items[key];
    if (!item) continue;
    const spawn = spawns.get(key);
    const toolAnchor =
      spawn?.toolAnchor ??
      Boolean(
        item.parent?.toolCallId &&
          tools.has(
            JSON.stringify([item.reporterThreadId, item.parent.toolCallId]),
          ),
      );
    if (!spawn && !toolAnchor) continue;
    children.set(key, {
      item,
      provider: providers.get(item.reporterThreadId),
      spawn,
      toolAnchor,
    });
  }
  return children.size > 0 ? children : EMPTY;
}

/** Insert orphaned spawn blocks before the next event-backed row, never in
 * a later turn. Stable child keys survive live completion and cold replay.
 */
export function projectTranscriptChildRows(
  rows: readonly TranscriptRow[],
  children: TranscriptChildren,
  events: TranscriptEvents | undefined,
): readonly ChildTranscriptRow[] {
  if (!children.size) return rows;
  const pending = [...children.entries()].filter(
    ([, child]) => !child.toolAnchor && child.spawn?.standalone,
  );
  if (!pending.length) return rows;
  const positions = new Map<string, number>();
  events?.forEach(({ event }, index) => {
    if (event.method === 'turn.started') {
      positions.set(`${event.eventId}:user`, index);
      positions.set(`${event.eventId}:assistant`, index + 0.5);
    }
  });
  const result: ChildTranscriptRow[] = [];
  const append = (key: string, child: TranscriptChild) => {
    result.push({ id: `subagent:${key}`, kind: 'subagent', child });
  };
  for (const row of rows) {
    const position =
      positions.get(row.message.id ?? '') ??
      positions.get(`${row.message.sourceEventId}:user`);
    // The segment's assistant row starts before its contents, but an empty
    // segment's card must precede any prose that arrives after its spawn.
    for (let i = 0; i < pending.length; ) {
      const [key, child] = pending[i];
      if (
        (position !== undefined && position > child.spawn!.eventIndex) ||
        (row.message.role === 'assistant' &&
          row.message.sessionId === child.item.reporterThreadId &&
          (!row.message.turnId || row.message.turnId === child.spawn!.turnId) &&
          (!child.spawn!.messageId ||
            row.message.id === child.spawn!.messageId))
      ) {
        append(key, child);
        pending.splice(i, 1);
      } else i += 1;
    }
    result.push(row);
  }
  for (const [key, child] of pending) append(key, child);
  return result;
}
