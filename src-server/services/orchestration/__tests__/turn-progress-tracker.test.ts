import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { DEFAULT_TURN_STALL_WINDOW_MS } from '@kontourai/station-contracts/turn-stall-window';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnProgressTracker } from '../turn-progress-tracker.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  orchestrationTurnStallDetections: { add: vi.fn() },
}));

/**
 * Unit contract for the collaborator extracted in epic archive#4024
 * (archive#4116). The service-level turn-stall describe exercises the seam through
 * the service; these pin the two module obligations nothing there covers
 * (seam map follow-up N5): `forgetThread` must clear the pinned window so a
 * stale window never applies to the thread's NEXT session, and `dispose`
 * must cancel armed watches so no timer outlives the service.
 */
describe('TurnProgressTracker', () => {
  const PINNED_MS = 5_000;
  let warns: unknown[][];
  let projectionChanges: string[];
  let tracker: TurnProgressTracker;

  const event = (
    method: string,
    threadId: string,
    turnId: string,
  ): CanonicalRuntimeEvent =>
    ({
      method,
      threadId,
      turnId,
      provider: 'bedrock',
      createdAt: new Date().toISOString(),
    }) as unknown as CanonicalRuntimeEvent;

  beforeEach(() => {
    vi.useFakeTimers();
    warns = [];
    projectionChanges = [];
    tracker = new TurnProgressTracker({
      providerForThread: () => 'bedrock',
      loadAgentExecutionConfig: async () => ({
        turnStallWindowMs: PINNED_MS,
      }),
      publishProjectionChange: (threadId) => projectionChanges.push(threadId),
      logger: {
        warn: (...args: unknown[]) => warns.push(args),
      },
    });
  });

  afterEach(() => {
    tracker.dispose();
    vi.useRealTimers();
  });

  const armTurn = (threadId: string, turnId: string) => {
    tracker.observe(event('turn.started', threadId, turnId));
    tracker.observe(event('message.delta', threadId, turnId));
  };

  it('a silent turn stalls at the pinned per-agent window and writes the silence marker', async () => {
    await tracker.setWindow('t1', 'agent');
    armTurn('t1', 'turn-1');
    vi.advanceTimersByTime(PINNED_MS - 1);
    expect(warns).toHaveLength(0);
    vi.advanceTimersByTime(2);
    expect(warns).toHaveLength(1);
    const marker = tracker.read('t1');
    expect(marker?.progressSilence?.windowMs).toBe(PINNED_MS);
    expect(projectionChanges).toContain('t1');
  });

  it('a committed observation loss clears silence and disarms the watch', async () => {
    await tracker.setWindow('t1', 'agent');
    armTurn('t1', 'turn-1');
    vi.advanceTimersByTime(PINNED_MS);
    expect(tracker.read('t1')?.progressSilence).toBeDefined();
    tracker.observe({
      eventId: 'receipt',
      threadId: 't1',
      sessionId: 't1',
      turnId: 'turn-1',
      provider: 'bedrock',
      createdAt: new Date().toISOString(),
      method: 'session.state-changed',
      from: 'running',
      to: 'review_pending',
      sessionState: 'blocked',
      turnObservationLost: {
        boundaryId: 'provider-turn-boundary:test',
        providerTurnId: 'turn-1',
      },
    });
    expect(tracker.read('t1')).toBeUndefined();
    vi.advanceTimersByTime(2 * PINNED_MS);
    expect(warns).toHaveLength(1);
    expect(projectionChanges).toEqual(['t1', 't1']);
  });

  it('reported retries clear older silence while opaque notifications do not', async () => {
    await tracker.setWindow('t1', 'agent');
    armTurn('t1', 'turn-1');
    vi.advanceTimersByTime(PINNED_MS);
    expect(tracker.read('t1')?.progressSilence).toBeDefined();
    const base = {
      eventId: 'retry',
      provider: 'claude',
      threadId: 't1',
      turnId: 'turn-1',
      createdAt: new Date().toISOString(),
    };
    tracker.observe({
      ...base,
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'unknown/retry',
      payload: {},
    });
    expect(tracker.read('t1')?.progressSilence).toBeDefined();
    tracker.observe({
      ...base,
      method: 'extension.notification',
      namespace: 'claude-code',
      type: 'api/retry',
      payload: { attempt: 1, delayMs: 1000 },
    });
    expect(tracker.read('t1')?.progressSilence).toBeUndefined();
    vi.advanceTimersByTime(PINNED_MS);
    expect(tracker.read('t1')?.progressSilence).toBeDefined();
    tracker.observe({
      ...base,
      provider: 'codex',
      method: 'runtime.error',
      severity: 'error',
      retriable: true,
      message: 'timeout',
      createdAt: new Date().toISOString(),
    });
    expect(tracker.read('t1')?.progressSilence).toBeUndefined();
    tracker.observe(event('turn.completed', 't1', 'turn-1'));
    vi.advanceTimersByTime(PINNED_MS);
    expect(tracker.read('t1')).toBeUndefined();
  });

  it('a silent open tool call writes no silence marker; its completion re-arms the window', async () => {
    await tracker.setWindow('t1', 'agent');
    armTurn('t1', 'turn-1');
    const toolEvent = (method: 'tool.started' | 'tool.completed') =>
      ({
        ...event(method, 't1', 'turn-1'),
        eventId: `${method}-1`,
        itemId: 'call-1',
        toolCallId: 'call-1',
        toolName: 'Bash',
        ...(method === 'tool.completed' ? { status: 'success' } : {}),
      }) as CanonicalRuntimeEvent;
    tracker.observe(toolEvent('tool.started'));
    vi.advanceTimersByTime(PINNED_MS * 10);
    expect(warns).toHaveLength(0);
    expect(tracker.read('t1')?.progressSilence).toBeUndefined();
    expect(tracker.read('t1')?.turnId).toBe('turn-1');

    tracker.observe(toolEvent('tool.completed'));
    vi.advanceTimersByTime(PINNED_MS);
    expect(warns).toHaveLength(1);
    expect(tracker.read('t1')?.progressSilence?.windowMs).toBe(PINNED_MS);
  });

  it('forgetThread clears the pinned window — the NEXT session gets the default, not a stale override', async () => {
    await tracker.setWindow('t1', 'agent');
    tracker.forgetThread('t1');
    expect(tracker.read('t1')).toBeUndefined();

    armTurn('t1', 'turn-2');
    // At the stale pinned window: nothing may fire.
    vi.advanceTimersByTime(PINNED_MS + 1);
    expect(warns).toHaveLength(0);
    // At the default window: detection still works (forget did not disable it).
    vi.advanceTimersByTime(DEFAULT_TURN_STALL_WINDOW_MS);
    expect(warns).toHaveLength(1);
  });

  it('forgetThread cancels an armed watch mid-turn', async () => {
    await tracker.setWindow('t1', 'agent');
    armTurn('t1', 'turn-3');
    tracker.forgetThread('t1');
    vi.advanceTimersByTime(DEFAULT_TURN_STALL_WINDOW_MS * 2);
    expect(warns).toHaveLength(0);
    expect(tracker.read('t1')).toBeUndefined();
  });

  it('dispose cancels every armed watch — no timer outlives the service', async () => {
    await tracker.setWindow('t1', 'agent');
    armTurn('t1', 'turn-4');
    armTurn('t2', 'turn-5');
    tracker.dispose();
    vi.advanceTimersByTime(DEFAULT_TURN_STALL_WINDOW_MS * 2);
    expect(warns).toHaveLength(0);
  });
});
