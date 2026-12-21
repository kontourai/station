import {
  type CanonicalRuntimeEvent,
  normalizePromptSuggestion,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import type { EventBus } from './event-bus.js';
import type { EventStore } from './event-store.js';

export class PromptSuggestions {
  private readonly unsubscribe: () => void;
  private stopped = false;

  constructor(
    private readonly readEnabled: () => boolean,
    private readonly bus: EventBus,
    private readonly store: Pick<EventStore, 'listTurnEventsByMethods'>,
    sampleCodex: (threadId: string, turnId: string) => Promise<unknown>,
  ) {
    this.unsubscribe = bus.subscribe(({ event, data }) => {
      if (event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
      const turn = data?.event as CanonicalRuntimeEvent | undefined;
      if (
        turn?.method !== 'turn.completed' ||
        turn.provider !== 'codex' ||
        turn.finishReason !== 'stop' ||
        !this.eligible(turn.threadId, turn.turnId)
      )
        return;
      const { threadId, turnId } = turn;
      // Older app servers can refuse thread/sample. A prediction never
      // changes the outcome of the turn that just finished.
      void sampleCodex(threadId, turnId)
        .then((text) => this.publish(threadId, turnId, text))
        .catch(() => undefined);
    });
  }

  enabled(): boolean {
    // An unreadable setting must never block engine startup or spend quota.
    try {
      return !this.stopped && this.readEnabled();
    } catch {
      return false;
    }
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe();
  }

  private eligible(threadId: string, turnId: string): boolean {
    if (!this.enabled()) return false;
    try {
      const start = this.store.listTurnEventsByMethods(
        threadId,
        turnId,
        ['turn.started'],
        1,
      )[0]?.payload;
      return (
        start?.method === 'turn.started' &&
        start.authoredBy === 'person' &&
        !start.promptSource &&
        !start.attachments?.length
      );
    } catch {
      // A failed history read must not interrupt Claude's SDK message loop.
      return false;
    }
  }

  publish(threadId: string, turnId: string, raw: unknown): void {
    const text = normalizePromptSuggestion(raw);
    if (text && this.eligible(threadId, turnId)) {
      this.bus.emit(SERVER_EVENTS.ORCHESTRATION_PROMPT_SUGGESTION, {
        threadId,
        turnId,
        text,
      });
    }
  }
}
