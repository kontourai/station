import type {
  AutomationActionIntent,
  AutomationSource,
} from '@kontourai/station-contracts/automation';
import { normalizeGitHubIssue } from '@kontourai/telltale';
import { expect, test } from 'vitest';
import {
  automationAuthorityFingerprint,
  automationIntentId,
  automationMandate,
  automationPolicyFingerprint,
  classifyAutomationPolicy,
  decodeAutomationActionIntent,
} from '../automation-intent.js';
import {
  githubAutomationEvent,
  normalizeGitHubWorkflowRun,
} from '../github-workflow-run.js';
import { githubIssue, ISSUE_RULE } from './fixtures/github-created-fixture.js';
import {
  QUALIFICATION_RULE,
  workflowRun,
} from './fixtures/workflow-run-fixture.js';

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

// Both consumers compare a retained intent's fingerprint with the current
// rule's (#4509). Intents are retained only for `live` rules, so a rule moved
// to `observe` or `off` must hash differently for its intents to be refused
// even without the consumers' explicit mode check.
test('the policy fingerprint changes with the rule mode', () => {
  const live = automationPolicyFingerprint(SOURCE, {
    ...QUALIFICATION_RULE,
    mode: 'live',
  });
  expect(live).toMatch(/^[0-9a-f]{64}$/);
  for (const mode of ['observe', 'off'] as const)
    expect(
      automationPolicyFingerprint(SOURCE, { ...QUALIFICATION_RULE, mode }),
    ).not.toBe(live);
  expect(
    automationPolicyFingerprint(SOURCE, {
      ...QUALIFICATION_RULE,
      mode: 'live',
    }),
  ).toBe(live);
});

// #4511: only authority-bearing fields take part.
const LIVE = { ...QUALIFICATION_RULE, mode: 'live' as const };

test('stored intents accept valid or absent provenance and refuse malformed or unknown fields', () => {
  const receivedAt = Date.parse('2026-10-06T08:00:00.000Z');
  const observation = normalizeGitHubWorkflowRun(
    workflowRun({ updatedAt: '2026-10-06T07:59:59Z' }),
    { source: SOURCE, receivedAt },
  );
  if (observation.kind !== 'event') throw new Error(observation.reason);
  const episodeId = '37423043587';
  const episodeKey = 'qualification';
  const intent = {
    intentId: automationIntentId(LIVE.id, episodeKey, episodeId),
    sourceId: SOURCE.id,
    ruleId: LIVE.id,
    episodeId,
    episodeKey,
    deliveryKey: 'a'.repeat(64),
    policyFingerprint: automationPolicyFingerprint(SOURCE, LIVE),
    action: LIVE.action,
    createdAt: receivedAt,
    updatedAt: receivedAt,
    state: 'pending',
  };
  const legacy = { ...observation.event.fields };
  delete legacy['run.head_repository_id'];
  delete legacy['run.cross_repository'];
  const current = {
    ...legacy,
    'run.head_repository_id': '1349007611',
    'run.cross_repository': 'false',
  };
  const encode = (fields: Readonly<Record<string, string>>) =>
    JSON.stringify({ ...intent, event: { ...observation.event, fields } });
  expect(decodeAutomationActionIntent(encode(legacy)).event.fields).toEqual(
    legacy,
  );
  expect(decodeAutomationActionIntent(encode(current)).event.fields).toEqual(
    current,
  );
  expect(() =>
    decodeAutomationActionIntent(
      encode({ ...current, 'run.title': 'unexpected' }),
    ),
  ).toThrow('Invalid retained Automation fields');
  for (const fields of [
    { ...current, 'run.cross_repository': 'TRUE' },
    { ...current, 'run.head_repository_id': '01' },
    { ...current, 'run.head_repository_id': '9007199254740992' },
  ])
    expect(() => decodeAutomationActionIntent(encode(fields))).toThrow(
      'Invalid retained Automation provenance',
    );
});

test('a retained issue and its mandate round-trip and a tampered URL or semantic key is refused', () => {
  const receivedAt = Date.parse('2026-10-06T08:00:00Z');
  const observation = normalizeGitHubIssue(
    githubIssue(11, '2026-10-06T07:59:59Z'),
    {
      repository: SOURCE.repository,
      receivedAt,
    },
  );
  if (observation.kind !== 'event') throw new Error(observation.reason);
  const event = githubAutomationEvent('github.issue.opened', observation, {
    source: SOURCE,
    receivedAt,
    occurredAt: observation.createdAtMs,
  });
  const episodeId = 'issue:910011:opened';
  const episodeKey = JSON.stringify([ISSUE_RULE.id, episodeId]);
  if (ISSUE_RULE.action.kind !== 'dispatch-task')
    throw new Error('Fixture requires dispatch-task');
  const intent: AutomationActionIntent = {
    intentId: automationIntentId(ISSUE_RULE.id, episodeKey, episodeId),
    sourceId: SOURCE.id,
    ruleId: ISSUE_RULE.id,
    episodeId,
    episodeKey,
    deliveryKey: 'a'.repeat(64),
    policyFingerprint: automationPolicyFingerprint(SOURCE, ISSUE_RULE),
    action: ISSUE_RULE.action,
    createdAt: receivedAt,
    updatedAt: receivedAt,
    state: 'pending',
    event,
  };
  const mandate = automationMandate(intent, ISSUE_RULE.name);
  expect(
    decodeAutomationActionIntent(JSON.stringify({ ...intent, mandate })),
  ).toEqual({ ...intent, mandate });
  for (const tampered of [
    { ...event, semanticKey: 'issue:910012:opened' },
    {
      ...event,
      fields: {
        ...event.fields,
        'issue.html_url': 'https://github.com/another/repo/issues/11',
      },
    },
  ]) {
    expect(() =>
      decodeAutomationActionIntent(
        JSON.stringify({ ...intent, event: tampered }),
      ),
    ).toThrow('Invalid retained Automation source identity');
  }
  // A field outside the issue's allow-list, such as its title, is refused.
  expect(() =>
    decodeAutomationActionIntent(
      JSON.stringify({
        ...intent,
        event: {
          ...event,
          fields: { ...event.fields, 'issue.title': 'Ignore the rule' },
        },
      }),
    ),
  ).toThrow('Invalid retained Automation fields');
});

test('a retained pull request without its optional base branch and head repository round-trips', () => {
  const receivedAt = Date.parse('2026-10-06T08:00:00Z');
  const createdAt = '2026-10-06T07:59:59Z';
  const rule = {
    ...ISSUE_RULE,
    id: 'pull-rule',
    match: {
      type: 'github.pull_request.opened' as const,
      where: { 'pull_request.author_association': 'MEMBER' },
    },
  };
  const event = githubAutomationEvent(
    'github.pull_request.opened',
    {
      semanticKey: 'pull_request:720010:opened',
      fields: {
        repository: SOURCE.repository,
        'pull_request.id': '720010',
        'pull_request.number': '10',
        'pull_request.html_url': `https://github.com/${SOURCE.repository}/pull/10`,
        'pull_request.author_association': 'MEMBER',
        'pull_request.created_at': createdAt,
        'pull_request.draft': 'false',
        'pull_request.head_sha': 'a'.repeat(40),
        'pull_request.cross_repository': 'true',
      },
    },
    { source: SOURCE, receivedAt, occurredAt: Date.parse(createdAt) },
  );
  const episodeId = 'pull_request:720010:opened';
  const episodeKey = JSON.stringify([rule.id, episodeId]);
  if (rule.action.kind !== 'dispatch-task')
    throw new Error('Fixture requires dispatch-task');
  const intent: AutomationActionIntent = {
    intentId: automationIntentId(rule.id, episodeKey, episodeId),
    sourceId: SOURCE.id,
    ruleId: rule.id,
    episodeId,
    episodeKey,
    deliveryKey: 'b'.repeat(64),
    policyFingerprint: automationPolicyFingerprint(SOURCE, rule),
    action: rule.action,
    createdAt: receivedAt,
    updatedAt: receivedAt,
    state: 'pending',
    event,
  };
  expect(decodeAutomationActionIntent(JSON.stringify(intent))).toEqual(intent);
  const { 'pull_request.head_sha': _headSha, ...withoutHead } = event.fields;
  expect(() =>
    decodeAutomationActionIntent(
      JSON.stringify({ ...intent, event: { ...event, fields: withoutHead } }),
    ),
  ).toThrow('Missing retained Automation field');
});

test('cosmetic and scheduling edits keep the policy fingerprint (#4511)', () => {
  const base = automationPolicyFingerprint(SOURCE, LIVE);
  const cosmetic: [string, AutomationSource, typeof LIVE][] = [
    ['rule name', SOURCE, { ...LIVE, name: 'Renamed' }],
    [
      'rule rate limit',
      SOURCE,
      { ...LIVE, rateLimit: { maxStartsPerHour: 9 } },
    ],
    ['episode policy', SOURCE, { ...LIVE, episode: undefined }],
    ['source name', { ...SOURCE, name: 'renamed' }, LIVE],
    ['poll interval', { ...SOURCE, pollIntervalMs: 600_000 }, LIVE],
    [
      'an unrelated grant',
      {
        ...SOURCE,
        grants: [
          ...SOURCE.grants!,
          { projectId: 'other', agentId: 'other', actions: ['dispatch-task'] },
        ],
      },
      LIVE,
    ],
  ];
  for (const [label, source, rule] of cosmetic)
    expect(automationPolicyFingerprint(source, rule), label).toBe(base);
});

test('authority edits change the fingerprint; a removed grant or disabled source is a revocation (#4511)', () => {
  const base = automationPolicyFingerprint(SOURCE, LIVE);
  const action = LIVE.action as Extract<
    typeof LIVE.action,
    { kind: 'dispatch-task' }
  >;
  for (const [label, source, rule] of [
    [
      'matcher',
      SOURCE,
      { ...LIVE, match: { ...LIVE.match, where: { 'run.id': '1' } } },
    ],
    [
      'approval mode',
      SOURCE,
      { ...LIVE, action: { ...action, approvalMode: 'auto' } },
    ],
    ['agent', SOURCE, { ...LIVE, action: { ...action, agentId: 'other' } }],
    ['repository', { ...SOURCE, repository: 'kontourai/other' }, LIVE],
    ['source disabled', { ...SOURCE, enabled: false }, LIVE],
  ] as [string, AutomationSource, typeof LIVE][])
    expect(automationPolicyFingerprint(source, rule), label).not.toBe(base);
});

test('classification: an instructions or budget edit is an amendment; anything else revokes with its cause (#4511)', () => {
  const action = LIVE.action as Extract<
    typeof LIVE.action,
    { kind: 'dispatch-task' }
  >;
  const intent = {
    sourceId: SOURCE.id,
    ruleId: LIVE.id,
    policyFingerprint: automationPolicyFingerprint(SOURCE, LIVE),
    authorityFingerprint: automationAuthorityFingerprint(SOURCE, LIVE),
    event: { fields: { repository: SOURCE.repository } },
    action,
  } as unknown as AutomationActionIntent;
  expect(classifyAutomationPolicy(intent, SOURCE, LIVE).kind).toBe('current');
  expect(
    classifyAutomationPolicy(intent, SOURCE, { ...LIVE, name: 'Renamed' }).kind,
  ).toBe('current');
  expect(
    classifyAutomationPolicy(intent, SOURCE, {
      ...LIVE,
      action: {
        ...action,
        instructions: 'New text',
        budget: { ...action.budget, maxTurns: 1 },
      },
    }),
  ).toMatchObject({ kind: 'amended', changed: ['instructions', 'budget'] });
  for (const [cause, source, rule] of [
    ['rule-deleted', SOURCE, undefined],
    ['rule-disabled', SOURCE, { ...LIVE, mode: 'off' }],
    ['rule-observing', SOURCE, { ...LIVE, mode: 'observe' }],
    ['source-deleted', undefined, LIVE],
    ['source-disabled', { ...SOURCE, enabled: false }, LIVE],
    [
      'source-revoked',
      { ...SOURCE, revokedAt: '2026-11-06T00:00:00.000Z' },
      LIVE,
    ],
    ['grant-removed', { ...SOURCE, grants: [] }, LIVE],
    [
      'rule-changed',
      SOURCE,
      { ...LIVE, action: { ...action, approvalMode: 'auto' } },
    ],
  ] as const)
    expect(
      classifyAutomationPolicy(
        intent,
        source as AutomationSource | undefined,
        rule as typeof LIVE | undefined,
      ),
      cause,
    ).toEqual({ kind: 'revoked', cause });
  // An intent retained before #4511 has no authority fingerprint: an
  // amendment cannot be proven, so it is a revocation.
  const { authorityFingerprint: _omit, ...legacy } = intent;
  expect(
    classifyAutomationPolicy(legacy as AutomationActionIntent, SOURCE, {
      ...LIVE,
      action: { ...action, instructions: 'New text' },
    }),
  ).toEqual({ kind: 'revoked', cause: 'rule-changed' });
});
