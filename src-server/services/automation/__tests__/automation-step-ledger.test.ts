/**
 * The ledger's own step transitions (#5869): which wait an answer names,
 * what a settled run keeps of the person's choice, how the tick's scans are
 * bounded, and how many stepped runs may be open at once. No runtime, no
 * engine: only the ledger over a real SQLite file.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AUTOMATION_EXECUTION_LIMITS,
  type AutomationActionIntent,
  type AutomationSource,
  type AutomationStep,
} from '@kontourai/station-contracts/automation';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { automationIntentId } from '../automation-intent.js';
import {
  type AutomationLedger,
  createAutomationLedger,
} from '../automation-ledger.js';
import { normalizeGitHubWorkflowRun } from '../github-workflow-run.js';
import { workflowRun } from './fixtures/workflow-run-fixture.js';

const makeTempDir = trackTempDirs();

const SOURCE: AutomationSource = {
  id: 'source-1',
  kind: 'github-poll',
  name: 'station',
  repository: 'kontourai/station',
  enabled: true,
  grants: [
    { projectId: 'station', agentId: 'repairer', actions: ['dispatch-task'] },
  ],
};

const ask = (question: string) => ({
  question,
  choices: [
    { id: 'yes', label: 'Go on', next: 'continue' as const },
    { id: 'no', label: 'Stop here', next: 'stop' as const },
  ],
});
/** Two questions that offer the same choice ids. */
const THREE_STEPS: AutomationStep[] = [
  { id: 'look', instructions: 'Find the cause.', ask: ask('Write the fix?') },
  { id: 'fix', instructions: 'Write the fix.', ask: ask('Open it?') },
  { id: 'ship', instructions: 'Open the pull request.' },
];

describe('AutomationLedger step transitions', () => {
  let ledger: AutomationLedger;
  let directory: string;
  let now: number;
  const tick = () => {
    now += 1000;
    return now;
  };

  beforeEach(() => {
    directory = join(makeTempDir('automation-step-ledger-'), 'automation');
    ledger = createAutomationLedger({ directory, busyTimeoutMs: 200 });
    now = Date.now();
  });
  afterEach(() => ledger.close());

  function event() {
    const normalized = normalizeGitHubWorkflowRun(
      workflowRun({
        conclusion: 'failure',
        updatedAt: new Date(now - 1000).toISOString(),
      }),
      { source: SOURCE, receivedAt: now },
    );
    if (normalized.kind !== 'event') throw new Error(normalized.reason);
    return normalized.event;
  }

  /** One retained intent in its own episode, as intake records it. */
  function retain(
    name: string,
    options: { ruleId?: string; steps?: AutomationStep[] | null } = {},
  ): AutomationActionIntent {
    const ruleId = options.ruleId ?? `rule-${name}`;
    const episodeKey = JSON.stringify([ruleId, name]);
    const intentId = automationIntentId(ruleId, episodeKey, name);
    const steps =
      options.steps === null ? undefined : (options.steps ?? THREE_STEPS);
    ledger.recordIntake({
      delivery: {
        sourceId: SOURCE.id,
        transportId: `transport-${name}`,
        semanticKey: `semantic-${name}`,
        eventType: 'github.workflow_run.completed',
        receivedAt: now,
        outcome: 'matched',
        ruleId,
      },
      openings: [{ ruleId, episodeKey, episodeId: name, maxAttempts: 1, now }],
      closings: [],
      intents: [
        {
          intentId,
          sourceId: SOURCE.id,
          ruleId,
          episodeKey,
          episodeId: name,
          policyFingerprint: 'a'.repeat(64),
          event: event(),
          action: {
            kind: 'dispatch-task',
            projectId: 'station',
            agentId: 'repairer',
            instructions: 'Investigate the failure.',
            budget: { maxTurns: 4, maxTokens: 20000, maxWallRuntimeMs: 60000 },
            ...(steps ? { steps } : {}),
          },
        },
      ],
      now,
    });
    return ledger.readIntent(intentId)!;
  }

  /** A stepped run whose step `stepIndex` just ended: it now waits. */
  function waiting(name: string, options: { ruleId?: string } = {}) {
    const intent = retain(name, options);
    ledger.updateIntent(
      intent.intentId,
      { state: 'running', deadlineAt: now + 3_600_000 },
      tick(),
    );
    const entered = ledger.enterStepWait(intent.intentId, 0, tick());
    expect(entered?.state).toBe('waiting');
    return entered!;
  }

  test('reopening the journal immediately after a budget amendment sees its adjusted deadline', () => {
    const intent = waiting('budget');
    const action = intent.action;
    if (action.kind !== 'dispatch-task') throw new Error(action.kind);
    ledger.amendIntent(
      intent.intentId,
      {
        action: {
          ...action,
          budget: { ...action.budget, maxWallRuntimeMs: 30_000 },
        },
        policyFingerprint: 'b'.repeat(64),
        changed: ['budget'],
      },
      tick(),
    );
    ledger.close();
    ledger = createAutomationLedger({ directory });
    expect(ledger.readIntent(intent.intentId)).toMatchObject({
      state: 'waiting',
      wait: intent.wait,
      action: { budget: { maxWallRuntimeMs: 30_000 } },
      deadlineAt: intent.deadlineAt! - 30_000,
    });
  });

  test('each wait has its own id, and an answer for another wait changes nothing', () => {
    const first = waiting('one');
    expect(first.wait?.id).toMatch(/^[0-9a-f]{32}$/);
    // Entering the same wait again returns it unchanged.
    expect(ledger.enterStepWait(first.intentId, 0, tick())?.wait).toEqual(
      first.wait,
    );
    const answerOne = {
      waitId: first.wait!.id,
      choiceId: 'yes',
      principalId: 'operator-1',
    };
    expect(ledger.answerStep(first.intentId, answerOne, tick()).kind).toBe(
      'answered',
    );
    expect(ledger.resumeStep(first.intentId, tick()).kind).toBe('resumed');
    ledger.updateIntent(first.intentId, { state: 'running' }, tick());
    const second = ledger.enterStepWait(first.intentId, 1, tick())!;
    expect(second.state).toBe('waiting');
    expect(second.wait?.id).not.toBe(first.wait?.id);
    // Question two offers `yes` too: the replay of answer one is refused.
    expect(ledger.answerStep(first.intentId, answerOne, tick())).toEqual({
      kind: 'stale-wait',
    });
    expect(ledger.readIntent(first.intentId)).toEqual(second);
    expect(ledger.resumeStep(first.intentId, tick()).kind).toBe('stale');
    // The wait's own id answers it.
    expect(
      ledger.answerStep(
        first.intentId,
        { ...answerOne, waitId: second.wait!.id },
        tick(),
      ).kind,
    ).toBe('answered');
  });

  test.each([
    ['a Stop', 'no', 'completed'],
    ['a Continue the run never acted on', 'yes', 'failed'],
  ] as const)(
    'settling a waiting run keeps %s: wait, choice, who and when, in the settled row',
    (_name, choiceId, state) => {
      const run = waiting('settle');
      const at = tick();
      ledger.answerStep(
        run.intentId,
        { waitId: run.wait!.id, choiceId, principalId: 'operator-1' },
        at,
      );
      expect(
        ledger.endStepWait(
          run.intentId,
          { state, reason: 'step_stop_chosen' },
          tick(),
        ),
      ).toBe(true);
      const settled = ledger.readIntent(run.intentId)!;
      expect(settled.state).toBe(state);
      expect(settled.wait).toBeUndefined();
      expect(settled.stepAnswers).toEqual([
        {
          stepIndex: 0,
          waitId: run.wait!.id,
          choiceId,
          principalId: 'operator-1',
          at: new Date(at).toISOString(),
        },
      ]);
    },
  );

  test('a resume rechecks, in its own transaction, the wait it was asked about and that wait’s seven days: a replaced or expired wait queues nothing', () => {
    const first = waiting('expiring');
    expect(
      ledger.answerStep(
        first.intentId,
        { waitId: first.wait!.id, choiceId: 'yes', principalId: 'operator-1' },
        tick(),
      ).kind,
    ).toBe('answered');
    const answered = ledger.readIntent(first.intentId)!;
    // Asked about another wait than the open one.
    expect(ledger.resumeStep(first.intentId, tick(), 'another-wait')).toEqual({
      kind: 'stale',
    });
    // The answer was in time; the resume is not.
    const expiry =
      Date.parse(first.wait!.openedAt) +
      AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs;
    expect(ledger.resumeStep(first.intentId, expiry, first.wait!.id)).toEqual({
      kind: 'expired',
    });
    expect(ledger.resumeStep(first.intentId, expiry)).toEqual({
      kind: 'expired',
    });
    // Nothing was queued or changed: the run still waits, answered.
    expect(ledger.readIntent(first.intentId)).toEqual(answered);
    // One millisecond earlier it is resumed.
    expect(
      ledger.resumeStep(first.intentId, expiry - 1, first.wait!.id).kind,
    ).toBe('resumed');
  });

  test('the time a resume judges the ceiling with is taken inside its transaction, once the write lock is held', () => {
    const first = waiting('late-lock');
    expect(
      ledger.answerStep(
        first.intentId,
        { waitId: first.wait!.id, choiceId: 'yes', principalId: 'operator-1' },
        tick(),
      ).kind,
    ).toBe('answered');
    const expiry =
      Date.parse(first.wait!.openedAt) +
      AUTOMATION_EXECUTION_LIMITS.stepWaitCeilingMs;
    // A second connection tells whether the ledger holds the write lock.
    const probe = new DatabaseSync(join(directory, 'automation.sqlite'), {
      timeout: 0,
    });
    try {
      const lockHeld = () => {
        try {
          probe.exec('BEGIN IMMEDIATE');
          probe.exec('ROLLBACK');
          return false;
        } catch {
          return true;
        }
      };
      // A clock that crosses the ceiling while the resume waits for the
      // lock: read before the lock is held it is one millisecond short.
      const readWithTheLockHeld: boolean[] = [];
      const clock = () => {
        const held = lockHeld();
        readWithTheLockHeld.push(held);
        return held ? expiry : expiry - 1;
      };
      expect(ledger.resumeStep(first.intentId, clock, first.wait!.id)).toEqual({
        kind: 'expired',
      });
      // Read once, inside the transaction.
      expect(readWithTheLockHeld).toEqual([true]);
      expect(ledger.readIntent(first.intentId)?.state).toBe('waiting');
    } finally {
      probe.close();
    }
  });

  test('unanswered waits never crowd pending work out of the scan', () => {
    for (let index = 0; index < 205; index += 1) waiting(`w${index}`);
    // A new action without steps, retained after all of them.
    const fresh = retain('fresh', { steps: null });
    const listed = ledger.listActionIntents();
    expect(listed.map(({ intentId }) => intentId)).toContain(fresh.intentId);
    // And the waits are still reached.
    expect(listed.filter(({ state }) => state === 'waiting').length).toBe(200);
    // Both execution slots are free: the pending action can be claimed.
    expect(
      ledger.claimIntent(fresh, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeDefined();
  });

  test('pending work never crowds unanswered waits out of the scan', () => {
    const parked = waiting('parked');
    for (let index = 0; index < 205; index += 1)
      retain(`p${index}`, { steps: null });
    expect(
      ledger.listActionIntents().map(({ intentId }) => intentId),
    ).toContain(parked.intentId);
  });

  test('pending stepped intents a caller cannot run never take a place in its scan', () => {
    for (let index = 0; index < 300; index += 1)
      retain(`held${index}`, { ruleId: 'rule-stepped' });
    // Newer than every one of them: another rule's action without steps.
    const fresh = retain('fresh', { ruleId: 'rule-plain', steps: null });
    const ids = (listed: AutomationActionIntent[]) =>
      listed.map(({ intentId }) => intentId);
    // The steps preview is off: the stepped intents are left out by the
    // query, before its limit.
    expect(
      ids(
        ledger.listActionIntents({
          actionKind: 'dispatch-task',
          steppedPending: false,
        }),
      ),
    ).toEqual([fresh.intentId]);
    // The preview is on: one rule's backlog, longer than the scan, still
    // cannot hide another rule's action. Each rule's oldest comes first.
    const on = ledger.listActionIntents({
      actionKind: 'dispatch-task',
      steppedPending: true,
    });
    expect(on).toHaveLength(AUTOMATION_EXECUTION_LIMITS.maxRules);
    expect(on.slice(0, 2).map(({ ruleId }) => ruleId)).toEqual([
      'rule-stepped',
      'rule-plain',
    ]);
    expect(ids(on)).toContain(fresh.intentId);
    // Another consumer's scan sees none of them.
    expect(ledger.listActionIntents({ actionKind: 'isolated-repair' })).toEqual(
      [],
    );
  });

  test('an indeterminate run holds a slot until it is released, once, and stays indeterminate', () => {
    expect(AUTOMATION_EXECUTION_LIMITS.maxConcurrentActions).toBe(2);
    const unknown = ['a', 'b'].map((name) => {
      const intent = retain(name);
      ledger.updateIntent(
        intent.intentId,
        { state: 'indeterminate', reason: 'turn_start_unconfirmed' },
        tick(),
      );
      return intent;
    });
    const next = retain('next', { steps: null });
    // Both slots are held.
    expect(
      ledger.claimIntent(next, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeUndefined();
    expect(ledger.readIntent(next.intentId)?.state).toBe('pending');
    expect(ledger.releaseIndeterminateSlot(unknown[0]!.intentId, tick())).toBe(
      true,
    );
    expect(ledger.releaseIndeterminateSlot(unknown[0]!.intentId, tick())).toBe(
      false,
    );
    expect(ledger.readIntent(unknown[0]!.intentId)).toMatchObject({
      state: 'indeterminate',
      reason: 'turn_start_unconfirmed',
      slotReleasedAt: expect.any(String),
    });
    // One slot is free, and the released run is no longer scanned as work
    // in flight; the other still is.
    const listed = ledger.listActionIntents().map(({ intentId }) => intentId);
    expect(listed).not.toContain(unknown[0]!.intentId);
    expect(listed).toContain(unknown[1]!.intentId);
    expect(
      ledger.claimIntent(next, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeDefined();
    // Only a run with an unknown outcome has a slot to give up this way.
    const running = retain('running');
    ledger.updateIntent(
      running.intentId,
      { state: 'running', deadlineAt: now + 3_600_000 },
      tick(),
    );
    expect(ledger.releaseIndeterminateSlot(running.intentId, tick())).toBe(
      false,
    );
  });

  test('a rule may have only so many stepped runs open: the next is refused at start, by name', () => {
    const limit = AUTOMATION_EXECUTION_LIMITS.maxWaitingRunsPerRule;
    for (let index = 0; index < limit; index += 1)
      waiting(`r${index}`, { ruleId: 'rule-shared' });
    const next = retain('next', { ruleId: 'rule-shared' });
    expect(
      ledger.claimIntent(next, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeUndefined();
    expect(ledger.readIntent(next.intentId)).toMatchObject({
      state: 'refused',
      reason: 'step-wait-limit',
    });
    expect(
      ledger
        .listDeliveries()
        .find(({ deliveryKey }) => deliveryKey === next.deliveryKey),
    ).toMatchObject({ outcome: 'suppressed', reason: 'step-wait-limit' });
    // An action without steps is not counted and not refused.
    const plain = retain('plain', { ruleId: 'rule-other', steps: null });
    expect(
      ledger.claimIntent(plain, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeDefined();
  });

  test('the Station may have only so many stepped runs open across rules', () => {
    const limit = AUTOMATION_EXECUTION_LIMITS.maxWaitingRuns;
    for (let index = 0; index < limit; index += 1) waiting(`s${index}`);
    const next = retain('next');
    expect(
      ledger.claimIntent(next, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeUndefined();
    expect(ledger.readIntent(next.intentId)).toMatchObject({
      state: 'refused',
      reason: 'step-wait-limit',
    });
    // One settles: a later run may start again.
    const [first] = ledger
      .listActionIntents()
      .filter(({ state }) => state === 'waiting');
    ledger.endStepWait(
      first!.intentId,
      { state: 'failed', reason: 'step_wait_ceiling' },
      tick(),
    );
    const later = retain('later');
    expect(
      ledger.claimIntent(later, { now: tick(), maxStartsPerHour: 12 }),
    ).toBeDefined();
  });
});
