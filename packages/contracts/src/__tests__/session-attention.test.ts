import { describe, expect, test } from 'vitest';
import type { OrchestrationSessionSummary } from '../orchestration.js';
import type { ProviderSession } from '../provider.js';
import {
  ENGINE_ERROR_LEAD,
  failureCause,
  orchestrationLifecycleLabel,
  type SessionAttentionSubject,
  sessionAttentionDisposition,
  sessionLadderWord,
} from '../session-attention.js';
import { SESSION_LIFECYCLE_STATES } from '../session-lifecycle.js';

/**
 * station#3227 B1. This fold is the ONE ordered adjudication of "does this
 * session need the user", consumed by both the client's canonical label
 * (`src-ui/src/utils/session-state.ts`) and the server's attention
 * projection (`src-server/services/projects/attention-projection.ts`). Each
 * consumer carries its own matrix test asserting its output against THIS
 * fold, so agreement between the two is transitive through these pins —
 * which is why the ordering assertions here are written out as properties
 * over the full input space rather than spot-checked.
 */

// Written out, not imported from the implementation's own vocabulary — a
// test that enumerates from the map it checks cannot catch the map being
// wrong. `undefined` is a real wire shape (`lifecycleState` is optional).
const LIFECYCLE_STATES = [...SESSION_LIFECYCLE_STATES, undefined] as const;
const STATUSES: readonly ProviderSession['status'][] = [
  'connecting',
  'ready',
  'running',
  'error',
  'dead',
  'closed',
];
const FLAGS = [true, false, undefined] as const;

function* allSubjects(): Generator<SessionAttentionSubject> {
  for (const lifecycleState of LIFECYCLE_STATES) {
    for (const status of STATUSES) {
      for (const pendingReview of FLAGS) {
        yield { lifecycleState, status, pendingReview };
      }
    }
  }
}

describe('sessionAttentionDisposition ordering (station#3227 B1)', () => {
  test.each([true, false])(
    'a current loss stays Blocked across transport closure (answerable %s)',
    (answerable) => {
      const observedAt = '2026-12-20T00:00:00.000Z';
      const session: OrchestrationSessionSummary = {
        threadId: 'session',
        provider: 'claude',
        controlMode: 'station-owned',
        createdAt: observedAt,
        updatedAt: observedAt,
        isLoaded: false,
        isPersisted: true,
        eventCount: 3,
        lifecycleState: 'blocked',
        status: 'closed',
        answerability: answerable
          ? { answerable: true }
          : {
              answerable: false,
              qualification: 'provider_absent',
              observedBy: 'station',
              observedAt,
            },
        turnObservationLost: {
          boundaryId: 'b',
          providerTurnId: 't',
          invocationId: 'i',
        },
      };
      expect(sessionAttentionDisposition(session)).toEqual({
        state: 'awaiting',
        via: 'blocked',
      });
      expect(orchestrationLifecycleLabel(session)).toBe('Needs attention');
      expect(sessionLadderWord(session)).toBe('Blocked');
      expect(
        orchestrationLifecycleLabel({
          ...session,
          turnObservationLost: undefined,
          pendingReview: true,
        }),
      ).toBe('Completed');
      expect(
        orchestrationLifecycleLabel({
          ...session,
          turnObservationLost: undefined,
          lifecycleState: 'idle',
        }),
      ).toBe('Completed');
    },
  );

  // Only recovery writes this triple. An orderly Station stop also closes the
  // connection, which used to file the cut-off work under finished.
  describe('work recovery recorded as cut off', () => {
    const cutOff = {
      lifecycleState: 'needs_input',
      transitionReason: 'runtime_exit',
      transitionSource: 'system_recovery',
      threadId: 'session',
    } as const;

    test.each(['ready', 'closed'] as const)(
      'still needs the person when the connection is %s',
      (status) => {
        const at = '2026-12-23T00:00:00.000Z';
        const session: OrchestrationSessionSummary = {
          ...cutOff,
          status,
          provider: 'acp',
          controlMode: 'station-owned',
          createdAt: at,
          updatedAt: at,
          isLoaded: false,
          isPersisted: true,
          eventCount: 3,
          answerability: { answerable: true },
        };
        expect(sessionAttentionDisposition(session)).toEqual({
          state: 'awaiting',
          via: 'needs_input',
        });
        expect(orchestrationLifecycleLabel(session)).toBe('Needs attention');
        expect(sessionLadderWord(session)).toBe('Interrupted');
      },
    );

    test('is dealt with once a newer session carries the chat on', () => {
      for (const status of ['ready', 'closed'] as const)
        expect(
          sessionAttentionDisposition({
            ...cutOff,
            status,
            currentSessionId: 'session:next',
          }),
        ).toEqual({ state: 'finished' });
    });

    test('is not read into a session that finished, was stopped or waited for an answer', () => {
      for (const other of [
        { ...cutOff, lifecycleState: 'idle' as const },
        {
          ...cutOff,
          lifecycleState: 'canceled' as const,
          transitionSource: 'runtime' as const,
        },
        { ...cutOff, transitionSource: 'runtime' as const },
        { ...cutOff, transitionReason: 'input_requested' as const },
      ])
        expect(
          sessionAttentionDisposition({ ...other, status: 'closed' }),
        ).toEqual({ state: 'finished' });
    });
  });

  test('`failed` outranks everything — including a closed transport status and a sticky pendingReview (#1296)', () => {
    for (const subject of allSubjects()) {
      if (subject.lifecycleState !== 'failed') continue;
      expect(sessionAttentionDisposition(subject)).toEqual({
        state: 'failed',
      });
    }
  });

  test('a finished session can never be awaiting — closed status or terminal state beats every attention shadow', () => {
    for (const subject of allSubjects()) {
      if (subject.lifecycleState === 'failed') continue;
      const finished =
        subject.status === 'closed' ||
        // #2540: a finished turn at rest is finished to attention.
        subject.lifecycleState === 'idle' ||
        subject.lifecycleState === 'completed' ||
        subject.lifecycleState === 'canceled';
      if (!finished) continue;
      expect(sessionAttentionDisposition(subject)).toEqual({
        state: 'finished',
      });
    }
  });

  test('the awaiting arm: needs_input, then pending review (flag or state), then blocked', () => {
    // The three doors, each with the door it must NOT take also present
    // where the precedence is the contract.
    expect(
      sessionAttentionDisposition({
        lifecycleState: 'needs_input',
        status: 'running',
        pendingReview: true,
      }),
    ).toEqual({ state: 'awaiting', via: 'needs_input' });
    expect(
      sessionAttentionDisposition({
        lifecycleState: 'review_pending',
        status: 'running',
      }),
    ).toEqual({ state: 'awaiting', via: 'review_pending' });
    // blocked + pendingReview: the review is the more specific ask — the
    // same precedence the server's item kinds have always projected.
    expect(
      sessionAttentionDisposition({
        lifecycleState: 'blocked',
        status: 'running',
        pendingReview: true,
      }),
    ).toEqual({ state: 'awaiting', via: 'review_pending' });
    // THE B1 ARM: a bare blocked session is awaiting, never active.
    expect(
      sessionAttentionDisposition({
        lifecycleState: 'blocked',
        status: 'running',
      }),
    ).toEqual({ state: 'awaiting', via: 'blocked' });
    // pendingReview alone is a door even from a state with no shadow of its
    // own.
    expect(
      sessionAttentionDisposition({
        lifecycleState: 'running',
        status: 'running',
        pendingReview: true,
      }),
    ).toEqual({ state: 'awaiting', via: 'review_pending' });
  });

  test('everything else is active — never a fabricated attention or finish', () => {
    for (const subject of allSubjects()) {
      const claimed =
        subject.lifecycleState === 'failed' ||
        subject.lifecycleState === 'idle' ||
        subject.lifecycleState === 'completed' ||
        subject.lifecycleState === 'canceled' ||
        subject.status === 'closed' ||
        subject.pendingReview === true ||
        ['needs_input', 'review_pending', 'blocked'].includes(
          subject.lifecycleState ?? '',
        );
      if (claimed) continue;
      expect(sessionAttentionDisposition(subject)).toEqual({
        state: 'active',
      });
    }
  });
});

test('a list gets the cause of a failure without the words every one begins with', () => {
  expect(failureCause(`${ENGINE_ERROR_LEAD}rate limit`)).toBe('Rate limit');
  expect(failureCause('The engine exited with code 1.')).toBe(
    'The engine exited with code 1.',
  );
  expect(failureCause(ENGINE_ERROR_LEAD)).toBe(ENGINE_ERROR_LEAD);
});

describe('a queue waiting for a model', () => {
  const held = (patch: Partial<OrchestrationSessionSummary>) =>
    orchestrationLifecycleLabel({
      threadId: 'session',
      lifecycleState: 'idle',
      answerability: { answerable: true },
      heldQueue: { model: 'opus' },
      provider: 'claude',
      controlMode: 'station-owned',
      status: 'ready',
      isLoaded: true,
      isPersisted: true,
      eventCount: 3,
      createdAt: '2026-08-30T00:00:00.000Z',
      updatedAt: '2026-08-30T00:00:00.000Z',
      ...patch,
    });

  test('needs the person once no turn runs, and never hides a failure', () => {
    expect(held({})).toBe('Needs attention');
    expect(held({ lifecycleState: 'running', hasActiveTurn: false })).toBe(
      'Needs attention',
    );
    expect(held({ lifecycleState: 'running', hasActiveTurn: true })).toBe(
      'Running',
    );
    expect(held({ lifecycleState: 'failed' })).toBe('Failed');
    expect(held({ heldQueue: undefined })).toBe('Completed');
  });
});
