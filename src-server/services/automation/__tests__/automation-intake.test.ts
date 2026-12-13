import { createRequire } from 'node:module';
import { join } from 'node:path';
import type {
  AutomationEvent,
  AutomationRule,
} from '@kontourai/station-contracts/automation';
import { normalizeGitHubIssue } from '@kontourai/telltale';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  automationEpisodeKey,
  automationMatcherMatches,
  recordAutomationEvent,
} from '../automation-intake.js';
import {
  type AutomationLedger,
  createAutomationLedger,
} from '../automation-ledger.js';
import { AutomationPolicyUnavailableError } from '../automation-store.js';
import {
  githubAutomationEvent,
  normalizeGitHubWorkflowRun,
} from '../github-workflow-run.js';
import { githubIssue, ISSUE_RULE } from './fixtures/github-created-fixture.js';
import {
  QUALIFICATION_RULE,
  workflowRun,
} from './fixtures/workflow-run-fixture.js';

const makeTempDir = trackTempDirs();

const NOW = Date.parse('2026-10-06T08:00:00.000Z');
const RED_AT = '2026-10-06T06:34:46Z';

function event(run: Record<string, unknown>): AutomationEvent {
  const result = normalizeGitHubWorkflowRun(run, {
    source: {
      id: 'source-1',
      kind: 'github-poll',
      repository: 'kontourai/station',
    },
    receivedAt: NOW,
  });
  if (result.kind !== 'event') throw new Error(result.reason);
  return result.event;
}

const red = (
  overrides: Parameters<typeof workflowRun>[0] = { updatedAt: RED_AT },
) => event(workflowRun({ conclusion: 'failure', ...overrides }));

describe('automationMatcherMatches', () => {
  test('the qualification rule matches a red scheduled run on main', () => {
    expect(automationMatcherMatches(QUALIFICATION_RULE.match, red())).toBe(
      true,
    );
  });

  test.each([
    ['a fork head repository', { headRepository: 'someone/station' }],
    ['a push event', { event: 'push' }],
    ['a pull request branch', { headBranch: 'feature' }],
    ['a branch-less run', { headBranch: null }],
    ['a cancelled run', { conclusion: 'cancelled' }],
    ['a green run', { conclusion: 'success' }],
  ])('does not match %s', (_name, overrides) => {
    expect(
      automationMatcherMatches(
        QUALIFICATION_RULE.match,
        event(
          workflowRun({
            conclusion: 'failure',
            updatedAt: RED_AT,
            ...overrides,
          }),
        ),
      ),
    ).toBe(false);
  });

  test('a branch condition requires exact case and a complete value', () => {
    const base = red();
    const where = (value: string) => ({
      type: 'github.workflow_run.completed' as const,
      where: { 'run.head_branch': value },
    });
    expect(automationMatcherMatches(where('mai'), base)).toBe(false);
    expect(automationMatcherMatches(where('MAIN'), base)).toBe(false);
    expect(automationMatcherMatches(where('main'), base)).toBe(true);
    expect(
      automationMatcherMatches(
        { type: 'github.workflow_run.completed', where: {} },
        base,
      ),
    ).toBe(false);
  });

  test('a repository condition folds only ASCII case and requires the whole repository name', () => {
    const base = red();
    const matchesRepository = (repository: string) =>
      automationMatcherMatches(
        { type: base.type, where: { repository } },
        base,
      );
    expect(matchesRepository('KONTOURAI/STATION')).toBe(true);
    expect(matchesRepository('other/station')).toBe(false);
    expect(matchesRepository('kontourai/stat')).toBe(false);
    expect(
      matchesRepository(`${String.fromCodePoint(0x212a)}ontourai/station`),
    ).toBe(false);
  });

  test('the episode key is JSON over the rule id and key fields', () => {
    expect(automationEpisodeKey(QUALIFICATION_RULE, red())).toBe(
      JSON.stringify([
        'rule-qualification',
        'kontourai/station',
        '.github/workflows/main-qualification.yml',
        'main',
      ]),
    );
  });
});

describe('recordAutomationEvent (observe-only)', () => {
  let directory: string;
  let ledger: AutomationLedger;

  beforeEach(() => {
    directory = makeTempDir('automation-intake-');
    ledger = createAutomationLedger({ directory, busyTimeoutMs: 200 });
  });
  afterEach(() => ledger.close());

  const record = (value: AutomationEvent, rules = [QUALIFICATION_RULE]) =>
    recordAutomationEvent({
      ledger,
      rules,
      event: value,
      transportId: value.semanticKey,
      now: NOW,
    });

  test('a red qualification run is recorded as matched and opens an episode', () => {
    const result = record(red());
    expect(result).toMatchObject({
      outcome: 'matched',
      matchedRuleIds: ['rule-qualification'],
      openedEpisodeIds: ['37423043587'],
    });
    expect(ledger.listDeliveries()).toEqual([
      expect.objectContaining({
        semanticKey: 'workflow_run:37423043587:1:completed',
        outcome: 'matched',
        ruleId: 'rule-qualification',
        episodeId: '37423043587',
      }),
    ]);
    expect(ledger.listEpisodes()).toEqual([
      expect.objectContaining({
        episodeId: '37423043587',
        state: 'open',
        attemptCount: 0,
      }),
    ]);
  });

  test('a failed episode write rolls back delivery dedupe and can be retried after restart', () => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const database = new DatabaseSync(join(directory, 'automation.sqlite'));
    database.exec(`CREATE TRIGGER refuse_episode BEFORE INSERT ON automation_episodes
      BEGIN SELECT RAISE(ABORT, 'injected episode failure'); END`);
    try {
      expect(() => record(red())).toThrow(AutomationPolicyUnavailableError);
      expect(ledger.listDeliveries()).toEqual([]);
      expect(ledger.listEpisodes()).toEqual([]);
      database.exec('DROP TRIGGER refuse_episode');
      ledger.close();
      ledger = createAutomationLedger({ directory });
      expect(record(red())).toMatchObject({
        outcome: 'matched',
        openedEpisodeIds: ['37423043587'],
      });
      expect(record(red())).toMatchObject({ outcome: 'duplicate' });
      expect(ledger.listEpisodes()).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  test('normalized dispatch intent, episode and delivery commit together and an uncertain invocation never replays', () => {
    const source = {
      id: 'source-1',
      kind: 'github-poll' as const,
      name: 'source',
      enabled: true,
      repository: 'kontourai/station',
      grants: [
        {
          projectId: 'station',
          agentId: 'repairer',
          actions: ['dispatch-task' as const],
        },
      ],
    };
    const rule = {
      ...QUALIFICATION_RULE,
      action: {
        kind: 'dispatch-task' as const,
        projectId: 'station',
        agentId: 'repairer',
        instructions: 'Diagnose.',
        budget: { maxTurns: 1, maxTokens: 1000, maxWallRuntimeMs: 60000 },
      },
    };
    const input = {
      ledger,
      source,
      rules: [rule],
      event: { ...red(), deliveryId: 'transport-guid-not-retained' },
      transportId: 'workflow_run:37423043587:1:completed',
      now: NOW,
    };
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const database = new DatabaseSync(join(directory, 'automation.sqlite'));
    database.exec(
      `CREATE TRIGGER refuse_intent BEFORE INSERT ON automation_action_intents BEGIN SELECT RAISE(ABORT, 'injected intent failure'); END`,
    );
    try {
      expect(() => recordAutomationEvent(input)).toThrow(
        AutomationPolicyUnavailableError,
      );
      expect(ledger.listDeliveries()).toEqual([]);
      expect(ledger.listEpisodes()).toEqual([]);
      expect(ledger.listActionIntents()).toEqual([]);
      database.exec('DROP TRIGGER refuse_intent');
      expect(recordAutomationEvent(input).outcome).toBe('matched');
      expect(recordAutomationEvent(input).outcome).toBe('duplicate');
      const [intent] = ledger.listActionIntents();
      expect(intent).toBeDefined();
      const bytes = database
        .prepare(
          'SELECT body FROM automation_action_intents WHERE intent_id = ?',
        )
        .get(intent!.intentId) as { body: string };
      expect(JSON.parse(bytes.body).event.deliveryId).toBeUndefined();
      const claimed = ledger.claimAction({
        episodeKey: intent!.episodeKey,
        deliveryKey: intent!.deliveryKey,
        now: NOW,
        maxConcurrentActions: 2,
        maxStartsPerHour: 2,
      });
      expect(claimed.kind).toBe('claimed');
      if (claimed.kind !== 'claimed') throw new Error('Expected action claim');
      expect(claimed.receipt.beginInvocation(NOW)).toBe('applied');
      ledger.close();
      ledger = createAutomationLedger({ directory });
      expect(ledger.listActionIntents()).toEqual([
        expect.objectContaining({
          intentId: intent!.intentId,
          state: 'indeterminate',
        }),
      ]);
      expect(
        ledger.claimAction({
          episodeKey: intent!.episodeKey,
          deliveryKey: intent!.deliveryKey,
          now: NOW,
        }).kind,
      ).toBe('indeterminate');
      const otherRule = { ...rule, id: 'rule-other' };
      const later = red({ id: 37423043590, updatedAt: RED_AT });
      recordAutomationEvent({
        ledger,
        source,
        rules: [otherRule],
        event: later,
        transportId: later.semanticKey,
        now: NOW,
      });
      const waiting = ledger
        .listActionIntents()
        .find((intent) => intent.ruleId === otherRule.id)!;
      expect(
        ledger.claimAction({
          episodeKey: waiting.episodeKey,
          expectedEpisodeId: waiting.episodeId,
          deliveryKey: waiting.deliveryKey,
          now: NOW,
          maxConcurrentActions: 1,
        }).kind,
      ).toBe('busy');
      expect(ledger.episode(waiting.episodeKey)?.attemptCount).toBe(0);
    } finally {
      database.close();
    }
  });

  test('red-green-red creates distinct episode intents and never lends an old delivery the new episode claim', () => {
    const source = {
      id: 'source-1',
      kind: 'github-poll' as const,
      name: 'source',
      enabled: true,
      repository: 'kontourai/station',
      grants: [
        {
          projectId: 'station',
          agentId: 'repairer',
          actions: ['dispatch-task' as const],
        },
      ],
    };
    const rule = {
      ...QUALIFICATION_RULE,
      action: {
        kind: 'dispatch-task' as const,
        projectId: 'station',
        agentId: 'repairer',
        instructions: 'Diagnose.',
        budget: { maxTurns: 1, maxTokens: 1000, maxWallRuntimeMs: 60000 },
      },
    };
    const observe = (value: AutomationEvent) =>
      recordAutomationEvent({
        ledger,
        source,
        rules: [rule],
        event: value,
        transportId: value.semanticKey,
        now: NOW,
      });
    observe(red());
    const first = ledger.listActionIntents()[0]!;
    observe(
      event(
        workflowRun({
          id: 37423043588,
          conclusion: 'success',
          updatedAt: RED_AT,
        }),
      ),
    );
    observe(red({ id: 37423043589, updatedAt: RED_AT }));
    const intents = ledger.listActionIntents();
    expect(intents).toHaveLength(2);
    const second = intents.find(
      (intent) => intent.episodeId === '37423043589',
    )!;
    expect(second.intentId).not.toBe(first.intentId);
    expect(second.episodeKey).toBe(first.episodeKey);
    expect(
      ledger.claimAction({
        episodeKey: first.episodeKey,
        expectedEpisodeId: first.episodeId,
        deliveryKey: first.deliveryKey,
        now: NOW,
      }).kind,
    ).toBe('not-found');
    const claimed = ledger.claimAction({
      episodeKey: second.episodeKey,
      expectedEpisodeId: second.episodeId,
      deliveryKey: second.deliveryKey,
      now: NOW,
    });
    if (claimed.kind !== 'claimed')
      throw new Error('Expected new episode claim');
    claimed.receipt.beginInvocation(NOW);
    expect(ledger.readIntent(first.intentId)?.state).toBe('pending');
    expect(ledger.readIntent(second.intentId)?.state).toBe('invoking');
  });

  test('a fork run is no-match and opens nothing', () => {
    expect(
      record(red({ headRepository: 'someone/station', updatedAt: RED_AT })),
    ).toMatchObject({ outcome: 'no-match', openedEpisodeIds: [] });
    expect(ledger.listDeliveries()[0]).toMatchObject({ outcome: 'no-match' });
    expect(ledger.listEpisodes()).toEqual([]);
  });

  test('a second red run joins the open episode instead of opening another', () => {
    record(red());
    const second = record(red({ id: 37423099999, updatedAt: RED_AT }));
    expect(second).toMatchObject({ outcome: 'matched', openedEpisodeIds: [] });
    expect(ledger.listDeliveries()[0]).toMatchObject({
      outcome: 'matched',
      episodeId: '37423043587',
    });
    expect(ledger.listEpisodes()).toHaveLength(1);
  });

  test('a green run closes the episode and starts nothing', () => {
    record(red());
    const green = record(
      event(
        workflowRun({
          id: 37423100000,
          conclusion: 'success',
          updatedAt: RED_AT,
        }),
      ),
    );
    expect(green).toMatchObject({
      outcome: 'no-match',
      closedEpisodeIds: ['37423043587'],
    });
    expect(ledger.listDeliveries()[0]).toMatchObject({
      outcome: 'no-match',
      ruleId: 'rule-qualification',
      episodeId: '37423043587',
    });
    expect(ledger.listEpisodes()[0]).toMatchObject({ state: 'closed' });
    // Observe-only: nothing anywhere claims, starts or settles an action.
    expect(ledger.listDeliveries().map(({ outcome }) => outcome)).not.toContain(
      'started',
    );
  });

  test('re-recording the same run is a duplicate and writes no row', () => {
    record(red());
    expect(record(red())).toMatchObject({
      outcome: 'duplicate',
      duplicateLayer: 'transport',
    });
    expect(ledger.listDeliveries()).toHaveLength(1);
  });

  test('a new run attempt is a new delivery', () => {
    record(red());
    expect(record(red({ runAttempt: 2, updatedAt: RED_AT }))).toMatchObject({
      outcome: 'matched',
    });
    expect(
      ledger.listDeliveries().map(({ semanticKey }) => semanticKey),
    ).toEqual([
      'workflow_run:37423043587:2:completed',
      'workflow_run:37423043587:1:completed',
    ]);
  });

  test('a failing re-run after the episode closed opens a new episode', () => {
    record(red());
    record(
      event(
        workflowRun({
          id: 37423100000,
          conclusion: 'success',
          updatedAt: RED_AT,
        }),
      ),
    );
    const rerun = record(red({ runAttempt: 2, updatedAt: RED_AT }));
    expect(rerun).toMatchObject({
      outcome: 'matched',
      openedEpisodeIds: ['37423043587.2'],
    });
    expect(
      ledger.listEpisodes().map(({ episodeId, state }) => [episodeId, state]),
    ).toEqual([
      ['37423043587.2', 'open'],
      ['37423043587', 'closed'],
    ]);
  });

  test('a source with no actionable rules records the event as ignored', () => {
    expect(record(red(), [])).toMatchObject({ outcome: 'ignored' });
    expect(ledger.listDeliveries()[0]).toMatchObject({ outcome: 'ignored' });
  });

  test('a rule without an episode policy opens no observe-only episode', () => {
    const { episode: _episode, ...perDelivery } = QUALIFICATION_RULE;
    expect(record(red(), [perDelivery])).toMatchObject({
      outcome: 'matched',
      openedEpisodeIds: [],
    });
    expect(ledger.listEpisodes()).toEqual([]);
  });
});

describe('recordAutomationEvent per-rule mode (#4509)', () => {
  let directory: string;
  let ledger: AutomationLedger;

  beforeEach(() => {
    directory = makeTempDir('automation-observe-');
    ledger = createAutomationLedger({ directory, busyTimeoutMs: 200 });
  });
  afterEach(() => ledger.close());

  const source = {
    id: 'source-1',
    kind: 'github-poll' as const,
    name: 'source',
    enabled: true,
    repository: 'kontourai/station',
    grants: [
      {
        projectId: 'station',
        agentId: 'repairer',
        actions: ['dispatch-task' as const],
      },
    ],
  };
  const dispatchRule = (
    id: string,
    mode: 'off' | 'observe' | 'live',
    overrides: Partial<AutomationRule> = {},
  ): AutomationRule => ({
    ...QUALIFICATION_RULE,
    id,
    name: `rule ${id}`,
    mode,
    action: {
      kind: 'dispatch-task',
      projectId: 'station',
      agentId: 'repairer',
      instructions: 'Diagnose.',
      budget: { maxTurns: 1, maxTokens: 1000, maxWallRuntimeMs: 60000 },
    },
    ...overrides,
  });
  const record = (value: AutomationEvent, rules: AutomationRule[]) =>
    recordAutomationEvent({
      ledger,
      source,
      rules,
      event: value,
      transportId: value.semanticKey,
      now: NOW,
    });
  const decisions = () => ledger.listDeliveries()[0]?.decisions;

  test('an observe rule records would-start with an action snapshot and retains nothing a consumer could claim', () => {
    const observe = dispatchRule('rule-observe', 'observe');
    expect(record(red(), [observe])).toMatchObject({
      outcome: 'matched',
      matchedRuleIds: ['rule-observe'],
      openedEpisodeIds: [],
    });
    expect(decisions()).toEqual([
      {
        ruleId: 'rule-observe',
        ruleName: 'rule rule-observe',
        mode: 'observe',
        outcome: 'would-start',
        actionKind: 'dispatch-task',
        projectId: 'station',
        agentId: 'repairer',
        episodeId: '37423043587',
        decidedAt: new Date(NOW).toISOString(),
      },
    ]);
    expect(ledger.listActionIntents()).toEqual([]);
    expect(ledger.listEpisodes()).toEqual([]);
    const episodeKey = automationEpisodeKey(observe, red())!;
    expect(ledger.episode(episodeKey)).toBeUndefined();
    expect(
      ledger.claimAction({
        episodeKey,
        deliveryKey: ledger.listDeliveries()[0]!.deliveryKey,
        now: NOW,
      }).kind,
    ).toBe('not-found');
  });

  test('one delivery matching an observe and a live rule records both and retains an intent only for the live one', () => {
    const observe = dispatchRule('rule-a-observe', 'observe');
    const live = dispatchRule('rule-b-live', 'live');
    expect(record(red(), [observe, live]).matchedRuleIds).toEqual([
      'rule-a-observe',
      'rule-b-live',
    ]);
    const [delivery] = ledger.listDeliveries();
    expect(delivery).toMatchObject({
      outcome: 'matched',
      ruleId: 'rule-b-live',
      episodeId: '37423043587',
    });
    expect(
      delivery!.decisions!.map(({ ruleId, mode, outcome }) => [
        ruleId,
        mode,
        outcome,
      ]),
    ).toEqual([
      ['rule-a-observe', 'observe', 'would-start'],
      ['rule-b-live', 'live', 'intent-retained'],
    ]);
    expect(ledger.listActionIntents().map(({ ruleId }) => ruleId)).toEqual([
      'rule-b-live',
    ]);
    expect(ledger.listEpisodes().map(({ ruleId }) => ruleId)).toEqual([
      'rule-b-live',
    ]);
  });

  test('an off rule passed to intake is ignored', () => {
    expect(record(red(), [dispatchRule('rule-off', 'off')])).toMatchObject({
      outcome: 'ignored',
      matchedRuleIds: [],
    });
    expect(decisions()).toBeUndefined();
    expect(ledger.listActionIntents()).toEqual([]);
  });

  test('a recurring failure in an observed episode is episode-active until closeOn resolves it', () => {
    const observe = dispatchRule('rule-observe', 'observe');
    record(red(), [observe]);
    record(red({ id: 37423043590, updatedAt: RED_AT }), [observe]);
    expect(decisions()).toEqual([
      expect.objectContaining({
        outcome: 'suppressed',
        reason: 'episode-active',
        episodeId: '37423043590',
      }),
    ]);
    record(
      event(
        workflowRun({
          id: 37423043591,
          conclusion: 'success',
          updatedAt: RED_AT,
        }),
      ),
      [observe],
    );
    record(red({ id: 37423043592, updatedAt: RED_AT }), [observe]);
    expect(decisions()).toEqual([
      expect.objectContaining({ outcome: 'would-start' }),
    ]);
    expect(ledger.listActionIntents()).toEqual([]);
    expect(ledger.listEpisodes()).toEqual([]);
  });

  test('an observe rule counts its own would-starts against maxStartsPerHour', () => {
    const { episode: _episode, ...perDelivery } = dispatchRule(
      'rule-observe',
      'observe',
      { rateLimit: { maxStartsPerHour: 1 } },
    );
    record(red(), [perDelivery]);
    expect(decisions()).toEqual([
      expect.objectContaining({ outcome: 'would-start' }),
    ]);
    record(red({ id: 37423043590, updatedAt: RED_AT }), [perDelivery]);
    expect(decisions()).toEqual([
      expect.objectContaining({
        outcome: 'suppressed',
        reason: 'rate-limited',
      }),
    ]);
  });

  test('an observe rule reads live admission state: global concurrency, its active limit and a live episode', () => {
    const observe = dispatchRule('rule-observe', 'observe');
    const claimProbe = (ruleId: string, key: string) => {
      ledger.openEpisode({
        ruleId,
        episodeKey: key,
        episodeId: '1',
        maxAttempts: 1,
        now: NOW,
      });
      const claim = ledger.claimAction({
        episodeKey: key,
        deliveryKey: 'a'.repeat(64),
        now: NOW,
      });
      if (claim.kind !== 'claimed') throw new Error(claim.kind);
      return claim.receipt;
    };
    const own = claimProbe('rule-observe', 'probe-own');
    record(red(), [observe]);
    expect(decisions()).toEqual([
      expect.objectContaining({
        outcome: 'suppressed',
        reason: 'rule-active-limit',
      }),
    ]);
    const other = claimProbe('rule-other', 'probe-other');
    record(red({ id: 37423043590, updatedAt: RED_AT }), [observe]);
    expect(decisions()).toEqual([
      expect.objectContaining({
        outcome: 'suppressed',
        reason: 'concurrency-limit',
      }),
    ]);
    own.release();
    other.release();
    // A live episode for the same key (left by the rule while it was live)
    // suppresses the observed event as it would the live one.
    ledger.openEpisode({
      ruleId: 'rule-observe',
      episodeKey: automationEpisodeKey(observe, red())!,
      episodeId: 'earlier',
      maxAttempts: 1,
      now: NOW,
    });
    record(red({ id: 37423043592, updatedAt: RED_AT }), [observe]);
    expect(decisions()).toEqual([
      expect.objectContaining({
        outcome: 'suppressed',
        reason: 'episode-active',
      }),
    ]);
    expect(ledger.listActionIntents()).toEqual([]);
  });

  test('switching to live does not replay an observed event; only a later event retains an intent', () => {
    const observe = dispatchRule('rule-x', 'observe');
    const first = red();
    record(first, [observe]);
    const live = { ...observe, mode: 'live' as const };
    expect(record(first, [live]).outcome).toBe('duplicate');
    expect(ledger.listActionIntents()).toEqual([]);
    expect(ledger.listEpisodes()).toEqual([]);
    const later = red({ id: 37423043590, updatedAt: RED_AT });
    record(later, [live]);
    expect(ledger.listActionIntents()).toEqual([
      expect.objectContaining({ ruleId: 'rule-x', episodeId: '37423043590' }),
    ]);
  });

  test('an observe rule closeOn closes the episode the rule left open while live', () => {
    const live = dispatchRule('rule-x', 'live');
    record(red(), [live]);
    expect(ledger.listEpisodes()[0]?.state).toBe('open');
    const observe = { ...live, mode: 'observe' as const };
    record(
      event(
        workflowRun({
          id: 37423043591,
          conclusion: 'success',
          updatedAt: RED_AT,
        }),
      ),
      [observe],
    );
    expect(ledger.listEpisodes()[0]?.state).toBe('closed');
  });
});

test('an opened issue creates one intent per matching rule across repeated deliveries; only the repository ignores letter case', () => {
  const ledger = createAutomationLedger({
    directory: makeTempDir('item-intake-'),
  });
  try {
    const source = {
      id: ISSUE_RULE.sourceId,
      kind: 'github-poll' as const,
      name: 'Station',
      repository: 'kontourai/station',
      enabled: true,
      grants: [
        {
          projectId: 'station',
          agentId: 'repairer',
          actions: ['dispatch-task' as const],
        },
      ],
    };
    const observation = normalizeGitHubIssue(githubIssue(11, RED_AT), {
      repository: source.repository,
      receivedAt: NOW,
    });
    if (observation.kind !== 'event') throw new Error(observation.reason);
    const issue = githubAutomationEvent('github.issue.opened', observation, {
      source,
      receivedAt: NOW,
      occurredAt: observation.createdAtMs,
    });
    const rules = [
      ISSUE_RULE,
      {
        ...ISSUE_RULE,
        id: 'second',
        match: {
          ...ISSUE_RULE.match,
          where: { ...ISSUE_RULE.match.where, repository: 'kontourai/station' },
        },
      },
      {
        ...ISSUE_RULE,
        id: 'different-case',
        match: {
          ...ISSUE_RULE.match,
          where: { ...ISSUE_RULE.match.where, repository: 'KONTOURAI/STATION' },
        },
      },
      {
        ...ISSUE_RULE,
        id: 'association-case',
        match: {
          ...ISSUE_RULE.match,
          where: { 'issue.author_association': 'contributor' },
        },
      },
    ];
    const intake = (transportId: string) =>
      recordAutomationEvent({
        ledger,
        rules,
        source,
        event: issue,
        transportId,
        now: NOW,
      });
    expect(intake(issue.semanticKey)).toMatchObject({
      outcome: 'matched',
      matchedRuleIds: [ISSUE_RULE.id, 'second', 'different-case'],
    });
    expect(intake('repeated-item')).toMatchObject({
      outcome: 'duplicate',
      duplicateLayer: 'semantic',
    });
    const intents = ledger.listActionIntents();
    expect(intents.map(({ ruleId }) => ruleId).sort()).toEqual(
      [ISSUE_RULE.id, 'second', 'different-case'].sort(),
    );
    expect(new Set(intents.map(({ intentId }) => intentId)).size).toBe(3);
    expect(intents.map(({ episodeId }) => episodeId)).toEqual([
      'issue:910011:opened',
      'issue:910011:opened',
      'issue:910011:opened',
    ]);
  } finally {
    ledger.close();
  }
});
