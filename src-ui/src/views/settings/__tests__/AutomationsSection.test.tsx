/** @vitest-environment jsdom */

import { DOCKER_REPAIRS_ON_WINDOWS } from '@kontourai/station-contracts/isolated-repair';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const sources = vi.fn();
const rules = vi.fn();
const episodes = vi.fn();
const deliveries = vi.fn();
const retry = vi.fn();

const previewFlags = vi.hoisted(() => ({ on: new Set(['automation-steps']) }));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => previewFlags.on,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useAutomationSources: () => sources(),
  useAutomationRules: () => rules(),
  useAutomationEpisodes: () => episodes(),
  useAutomationDeliveries: () => deliveries(),
  useRetryAutomationEpisode: () => ({
    mutate: retry,
    isPending: false,
    isError: false,
    error: null,
  }),
}));

const { AutomationsSection } = await import('../AutomationsSection');

const ok = <T,>(data: T) => ({
  data,
  isLoading: false,
  isError: false,
  error: null,
  refetch: vi.fn(),
});
const failed = (error: unknown) => ({
  data: undefined,
  isLoading: false,
  isError: true,
  error,
  refetch: vi.fn(),
});

const RULE = {
  id: 'rule-1',
  name: 'Diagnose red main',
  mode: 'live',
  sourceId: 'source-1',
  match: { type: 'github.workflow_run.completed', where: {} },
  action: { kind: 'dispatch-task' },
  rateLimit: { maxStartsPerHour: 2 },
};
const EPISODE = (episodeId: string, state: string) => ({
  ruleId: 'rule-1',
  episodeId,
  state,
  attemptCount: 1,
  maxAttempts: 1,
  openedAt: '2026-11-06T00:00:00.000Z',
  updatedAt: '2026-11-06T00:00:00.000Z',
});

beforeEach(() => {
  vi.clearAllMocks();
  sources.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      sources: [
        {
          id: 'source-1',
          kind: 'github-poll',
          name: 'Main',
          repository: 'kontourai/station',
          enabled: true,
        },
      ],
    }),
  );
  rules.mockReturnValue(
    ok({ configurationFingerprint: 'f'.repeat(64), rules: [RULE] }),
  );
  episodes.mockReturnValue(
    ok({ episodes: [EPISODE('41', 'exhausted'), EPISODE('42', 'open')] }),
  );
  deliveries.mockReturnValue(
    ok({
      polls: [],
      deliveries: ['a', 'b', 'c'].map((key) => ({
        deliveryKey: key.repeat(64),
        sourceId: 'source-1',
        semanticKey: `workflow_run:${key}:1:completed`,
        eventType: 'github.workflow_run.completed',
        receivedAt: '2026-11-06T00:00:00.000Z',
        updatedAt: '2026-11-06T00:00:00.000Z',
        outcome: key === 'b' ? 'suppressed' : 'matched',
        ...(key === 'b' ? { reason: 'rate-limited' } : {}),
      })),
    }),
  );
});

/** #4513: each heading's count is the length of the list it heads. */
test('every count equals the length of the list it heads', () => {
  render(<AutomationsSection />);
  for (const [title, count] of [
    ['Sources', 1],
    ['Rules', 1],
    ['Open episodes', 2],
    ['Recent deliveries', 3],
  ] as const) {
    const list = screen.getByRole('region', {
      name: new RegExp(`^${title}`),
    });
    expect(within(list).getByRole('heading').textContent).toBe(
      `${title} · ${count}`,
    );
    expect(within(list).getAllByRole('listitem')).toHaveLength(count);
  }
  expect(screen.getByText('suppressed · rate-limited')).toBeTruthy();
});

test('a delivery whose turn a person stopped reads as stopped by a person, not failed', () => {
  deliveries.mockReturnValue(
    ok({
      polls: [],
      deliveries: [
        {
          deliveryKey: 'd'.repeat(64),
          sourceId: 'source-1',
          semanticKey: 'workflow_run:d:1:completed',
          eventType: 'github.workflow_run.completed',
          receivedAt: '2026-11-06T00:00:00.000Z',
          updatedAt: '2026-11-06T00:00:00.000Z',
          outcome: 'stopped',
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  const list = screen.getByRole('region', { name: /^Recent deliveries/ });
  expect(within(list).getByText('stopped by a person')).toBeTruthy();
  expect(within(list).queryByText(/failed/)).toBeNull();
});

test('only an exhausted episode offers a retry, naming that episode', () => {
  render(<AutomationsSection />);
  const buttons = screen.getAllByRole('button', { name: /^Retry episode/ });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]!);
  expect(retry).toHaveBeenCalledWith({ ruleId: 'rule-1', episodeId: '41' });
});

test('one failed read is shown with a retry; the other lists stay usable', () => {
  const episodeRead = failed(new Error('Automation policy is unavailable.'));
  episodes.mockReturnValue(episodeRead);
  render(<AutomationsSection />);
  const list = screen.getByRole('region', { name: /^Open episodes/ });
  // No count for a list that could not be read.
  expect(within(list).getByRole('heading').textContent).toBe('Open episodes');
  fireEvent.click(within(list).getByRole('button', { name: 'Retry' }));
  expect(episodeRead.refetch).toHaveBeenCalled();
  expect(
    within(screen.getByRole('region', { name: /^Rules/ })).getAllByRole(
      'listitem',
    ),
  ).toHaveLength(1);
});

test('with the preview off the section says so instead of four errors', () => {
  const off = Object.assign(new Error('Enable it'), {
    code: 'feature_preview_disabled',
  });
  for (const read of [sources, rules, episodes, deliveries])
    read.mockReturnValue(failed(off));
  render(<AutomationsSection />);
  expect(
    screen.getByText('GitHub automation observations are off'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});

test('the section is reachable from the Advanced page beside Feature previews', async () => {
  const { settingsPageForSection, settingsSectionsForView } = await import(
    '../settings-pages'
  );
  expect(settingsPageForSection('github-automations')?.id).toBe('advanced');
  const advanced = settingsSectionsForView('advanced');
  expect(advanced.indexOf('github-automations')).toBe(
    advanced.indexOf('feature-previews') + 1,
  );
});

test('an open episode whose start failed says the Agent did not start and offers a retry', () => {
  episodes.mockReturnValue(
    ok({
      episodes: [
        { ...EPISODE('43', 'open'), attemptCount: 0, startFailed: true },
        EPISODE('42', 'open'),
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getAllByText(
      'The Agent did not start, so nothing ran. Retry is available.',
    ),
  ).toHaveLength(1);
  const buttons = screen.getAllByRole('button', { name: /^Retry episode/ });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]!);
  expect(retry).toHaveBeenCalledWith({ ruleId: 'rule-1', episodeId: '43' });
});

test('a failed start on a rule that may not act says so and offers no retry', () => {
  rules.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      rules: [{ ...RULE, mode: 'off' }],
    }),
  );
  episodes.mockReturnValue(
    ok({
      episodes: [
        { ...EPISODE('43', 'open'), attemptCount: 0, startFailed: true },
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getByText(
      'The Agent did not start, so nothing ran. The rule is not live, so it cannot be retried.',
    ),
  ).toBeTruthy();
  expect(screen.queryAllByRole('button', { name: /^Retry episode/ })).toEqual(
    [],
  );
});

test('a start refused for the rule approval setting names the Agent and offers no retry until the rule changes', () => {
  rules.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      rules: [
        { ...RULE, action: { kind: 'dispatch-task', agentId: 'helper' } },
      ],
    }),
  );
  episodes.mockReturnValue(
    ok({
      episodes: [
        {
          ...EPISODE('43', 'open'),
          attemptCount: 0,
          startFailed: true,
          startFailure: 'agent-own-approval-required',
          retryNeedsRuleChange: true,
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getByText(
      "Agent helper uses its own approval settings; set the rule's approval to the Agent's own, or change its Agent.",
    ),
  ).toBeTruthy();
  expect(screen.queryAllByRole('button', { name: /^Retry episode/ })).toEqual(
    [],
  );
});

test('a start refused for the approval setting says what brings Retry back', () => {
  rules.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      rules: [
        { ...RULE, action: { kind: 'dispatch-task', agentId: 'helper' } },
      ],
    }),
  );
  episodes.mockReturnValue(
    ok({
      episodes: [
        {
          ...EPISODE('43', 'open'),
          attemptCount: 0,
          startFailed: true,
          startFailure: 'agent-option-unsupported',
          retryNeedsRuleChange: true,
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getByText(
      "Agent helper cannot take this approval setting. Retry returns when you change the rule's setting or its Agent.",
    ),
  ).toBeTruthy();
  expect(screen.queryAllByRole('button', { name: /^Retry episode/ })).toEqual(
    [],
  );
});

test('a Task that could not be canceled is shown and not retried over', () => {
  episodes.mockReturnValue(
    ok({
      episodes: [
        {
          ...EPISODE('43', 'open'),
          attemptCount: 0,
          startFailed: true,
          startFailure: 'task-not-canceled',
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getByText(
      'The Agent did not start, and its Task could not be canceled. Cancel that Task before retrying.',
    ),
  ).toBeTruthy();
  expect(screen.queryAllByRole('button', { name: /^Retry episode/ })).toEqual(
    [],
  );
});

test('a run in steps that was not started because too many are waiting says so, and can be retried (#5869)', () => {
  episodes.mockReturnValue(
    ok({
      episodes: [
        {
          ...EPISODE('43', 'open'),
          attemptCount: 0,
          startFailed: true,
          startFailure: 'step-wait-limit',
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getByText(
      'Not started: too many of this automation’s runs are waiting for an answer. Answer or end one, then retry.',
    ),
  ).toBeTruthy();
  expect(
    screen.getAllByRole('button', { name: /^Retry episode/ }),
  ).toHaveLength(1);
});

test('each rule shows its action in words, its effective approval posture and its mode', () => {
  rules.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      rules: [
        { ...RULE, id: 'r1', name: 'One', action: { kind: 'dispatch-task' } },
        {
          ...RULE,
          id: 'r2',
          name: 'Two',
          action: { kind: 'dispatch-task', approvalMode: 'connection-default' },
        },
        { ...RULE, id: 'r3', name: 'Three', mode: 'observe' },
        {
          ...RULE,
          id: 'r4',
          name: 'Four',
          mode: 'observe',
          action: { kind: 'isolated-repair' },
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  const list = screen.getByRole('region', { name: /^Rules/ });
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((row) => [...row.children].map((part) => part.textContent)),
  ).toEqual([
    ['One · Start a Task · Asks before acting', 'live'],
    ["Two · Start a Task · Agent's own approval settings", 'live'],
    ['Three · Start a Task · Asks before acting', 'observe'],
    ['Four · Isolated repair', 'observe'],
  ]);
});

test('a rule that may not write into its chat says so on its row, and no other rule does', () => {
  const writes = (id: string) => ({
    ...RULE,
    id,
    name: id,
    action: { kind: 'post-to-thread' },
  });
  rules.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      rules: [
        writes('mine'),
        writes('theirs'),
        writes('gone'),
        writes('unknown'),
      ],
      chatRefusals: {
        theirs: 'chat-not-owners',
        gone: 'chat-missing',
        unknown: 'chat-unknown',
      },
    }),
  );
  render(<AutomationsSection />);
  const [mine, theirs, gone, unknown] = within(
    screen.getByRole('region', { name: /^Rules/ }),
  ).getAllByRole('listitem');
  expect(mine!.textContent).not.toContain('Writes nothing');
  expect(theirs!.textContent).toContain(
    'Writes nothing: the chat isn’t yours.',
  );
  expect(gone!.textContent).toContain(
    'Writes nothing: the chat no longer exists.',
  );
  expect(unknown!.textContent).toContain(
    'Writes nothing right now: Station can’t tell whose chat this is.',
  );
});

test('paused automation Tasks are shown while Station cannot read its Projects', () => {
  episodes.mockReturnValue(
    ok({
      episodes: [],
      actionsUnavailable: {
        reason: 'projects-unreadable',
        since: '2026-11-06T00:00:00.000Z',
        detail: "project record identity does not match directory 'broken'",
      },
    }),
  );
  render(<AutomationsSection />);
  expect(
    screen.getByText(
      "Automation Tasks are paused: Station cannot read its Projects. Pending runs start once it can. project record identity does not match directory 'broken'",
    ),
  ).toBeTruthy();
});

/** #5869: a stepped rule's steps are listed read-only; a plain rule shows none. */
test('a rule with steps lists them read-only, and a rule without shows no steps', () => {
  rules.mockReturnValue(
    ok({
      configurationFingerprint: 'f'.repeat(64),
      teamRuns: {
        'rule-2': {
          ownerName: 'Jo',
          reviewerName: 'Mira',
          maxStartsPerHour: 2,
          maxActivePerRule: 1,
          maxConcurrentActions: 2,
        },
      },
      rules: [
        RULE,
        {
          ...RULE,
          id: 'rule-2',
          name: 'Fix red main',
          action: {
            kind: 'dispatch-task',
            projectId: 'atlas',
            agentId: 'triage',
            budget: { maxTurns: 2, maxTokens: 4000, maxWallRuntimeMs: 120000 },
            responsibility: {
              team: 'Platform',
              portableProjectId: 'portable-atlas',
              owner: { principalId: 'human:deployment:jo', revision: 1 },
              reviewer: { principalId: 'human:deployment:mira', revision: 1 },
            },
            steps: [
              {
                id: 'look',
                instructions: 'Find the cause.',
                ask: {
                  question: 'Open a fix?',
                  choices: [
                    { id: 'yes', label: 'Open it', next: 'continue' },
                    { id: 'no', label: 'Leave it', next: 'stop' },
                  ],
                },
              },
              { id: 'act', instructions: 'Open the pull request.' },
            ],
          },
        },
      ],
    }),
  );
  render(<AutomationsSection />);
  const list = screen.getByRole('region', { name: /^Rules/ });
  const [plain, stepped] = within(list).getAllByRole('listitem');
  expect(plain?.textContent).not.toContain('steps');
  expect(within(plain!).queryByTestId('automation-step-list')).toBeNull();
  expect(stepped?.textContent).toContain('Fix red main · Start a Task');
  expect(stepped?.textContent).toContain('2 steps');
  fireEvent.click(within(stepped!).getByText('Team and steps'));
  expect(within(stepped!).getByText('Mira')).toBeTruthy();
  // The same name as on a rule's row, from the one list.
  expect(within(stepped!).getByText('Workflow run')).toBeTruthy();
  expect(within(stepped!).getByText('Jo')).toBeTruthy();
  expect(within(stepped!).getByText(/2 turns .*120 s/)).toBeTruthy();
  expect(within(stepped!).getByText(/2 across Station/)).toBeTruthy();
  // A rule in steps runs in text only: it is not said to ask for approval.
  expect(stepped?.textContent).toContain('Answers in text, no tools');
  expect(stepped?.textContent).not.toContain('Asks before acting');
  const steps = within(stepped!).getByTestId('automation-step-list');
  expect(
    within(steps)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    'Find the cause. Then asks: Open a fix? (Open it: continues; Leave it: stops)',
    'Open the pull request.',
  ]);
  // Read-only: nothing here edits a step.
  expect(within(stepped!).queryByRole('textbox')).toBeNull();
  expect(within(stepped!).queryByRole('button')).toBeNull();
});

test('with the steps preview off a stored rule’s steps are not listed (#5869)', () => {
  previewFlags.on = new Set();
  try {
    rules.mockReturnValue(
      ok({
        configurationFingerprint: 'f'.repeat(64),
        rules: [
          {
            ...RULE,
            id: 'rule-2',
            name: 'Fix red main',
            action: {
              kind: 'dispatch-task',
              steps: [
                {
                  id: 'look',
                  instructions: 'Find the cause.',
                  ask: {
                    question: 'Open a fix?',
                    choices: [
                      { id: 'yes', label: 'Open it', next: 'continue' },
                    ],
                  },
                },
                { id: 'act', instructions: 'Open the pull request.' },
              ],
            },
          },
        ],
      }),
    );
    render(<AutomationsSection />);
    const list = screen.getByRole('region', { name: /^Rules/ });
    expect(within(list).queryByTestId('automation-step-list')).toBeNull();
    expect(within(list).queryByText('Steps')).toBeNull();
  } finally {
    previewFlags.on = new Set(['automation-steps']);
  }
});

test('a repair that could not start, one with an unknown result and one refused on Windows say so in words', () => {
  const delivery = (key: string, outcome: string, reason: string) => ({
    sourceId: 'source-1',
    eventType: 'github.workflow_run.completed',
    receivedAt: '2026-11-06T00:00:00.000Z',
    updatedAt: '2026-11-06T00:00:00.000Z',
    deliveryKey: key,
    semanticKey: key,
    outcome,
    reason,
  });
  deliveries.mockReturnValue(
    ok({
      deliveries: [
        delivery('a', 'failed', 'repair-not-started'),
        delivery('b', 'indeterminate', 'repair-result-unknown'),
        delivery('c', 'refused', 'docker_repairs_on_windows'),
      ],
    }),
  );
  render(<AutomationsSection />);
  expect(
    within(screen.getByRole('region', { name: /^Recent deliveries/ }))
      .getAllByRole('listitem')
      .map((row) => [...row.children].map((part) => part.textContent)),
  ).toEqual([
    ['a', 'failed · Repair stopped before anything ran'],
    ['b', 'indeterminate · Repair stopped while running, result unknown'],
    ['c', 'refused', DOCKER_REPAIRS_ON_WINDOWS],
  ]);
});
