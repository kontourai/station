/**
 * The ledger's own step transitions (#5869): which wait an answer names,
 * what a settled run keeps of the person's choice, how the tick's scans are
 * bounded, and how many stepped runs may be open at once. No runtime, no
 * engine: only the ledger over a real SQLite file.
 */
import { join } from 'node:path';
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
  let now: number;
  const tick = () => {
    now += 1000;
    return now;
  };

  beforeEach(() => {
    ledger = createAutomationLedger({
      directory: join(makeTempDir('automation-step-ledger-'), 'automation'),
      busyTimeoutMs: 200,
    });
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
