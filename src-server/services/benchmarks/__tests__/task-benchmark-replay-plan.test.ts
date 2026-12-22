import type {
  TaskBenchmarkStartingPoint,
  TaskBenchmarkStartingRef,
} from '@kontourai/station-contracts/task-benchmark';
import type {
  TaskBenchmarkReplayArmRequest,
  TaskBenchmarkReplayEngineOption,
} from '@kontourai/station-contracts/task-benchmark-replay';
import { describe, expect, test } from 'vitest';
import {
  type OpenFactoryBenchmark,
  renderOpenFactoryBenchmark,
} from '../open-factory-benchmark.js';
import { planTaskBenchmarkReplay } from '../task-benchmark-replay-plan.js';

const renderedFiles = (value: OpenFactoryBenchmark) =>
  renderOpenFactoryBenchmark(value).map((file) => ({
    name: file.path,
    content: file.content,
  }));

const COMMIT = 'a'.repeat(40);
const REF = `github.com:acme/widgets@${COMMIT}`;
const PINNED_REF: TaskBenchmarkStartingRef = {
  ref: REF,
  host: 'github.com',
  owner: 'acme',
  repo: 'widgets',
  commit: COMMIT,
  source: 'task-worktree-record',
  seenOnRemote: 'yes',
};
const PINNED: TaskBenchmarkStartingPoint = { state: 'pinned', ref: PINNED_REF };
const ENGINES: TaskBenchmarkReplayEngineOption[] = [
  { engine: 'claude', models: [{ id: 'claude-a', name: 'A' }] },
  { engine: 'codex', models: [{ id: 'codex-a', name: 'A' }] },
  { engine: 'opencode', models: [], unavailable: 'unsupported-engine' },
];
const TASK = { id: 'task-1', createdAt: '2026-12-01T00:00:00.000Z' };
const PROMPT = 'Make concurrent retries record one charge.';
const CRITERIA = 'A second retry records nothing.';

function benchmark(
  change: (b: OpenFactoryBenchmark) => void = () => {},
): OpenFactoryBenchmark {
  const value: OpenFactoryBenchmark = {
    suiteSlug: 'retry-bug',
    suite: {
      name: 'Retry bug',
      target: { scopeMode: 'task' },
      configurations: [{ name: 'baseline', extensions: {} }],
      tasks: ['fix-retry'],
      extensions: {},
    },
    tasks: [
      {
        slug: 'fix-retry',
        task: {
          title: 'Fix the retry bug',
          prompt: PROMPT,
          successCriteria: CRITERIA,
          startingRepoRefs: [REF],
          extensions: { 'x-station': { generator: 'Station' } },
        },
      },
    ],
  };
  change(value);
  return value;
}

const ARMS: TaskBenchmarkReplayArmRequest[] = [
  {
    configuration: 'baseline',
    label: 'Claude',
    engine: 'claude',
    model: 'claude-a',
    approvalMode: 'auto',
  },
  {
    configuration: 'baseline',
    label: 'Codex',
    engine: 'codex',
    model: 'codex-a',
    approvalMode: 'ask',
  },
];

function plan(
  overrides: Partial<Parameters<typeof planTaskBenchmarkReplay>[0]> = {},
) {
  return planTaskBenchmarkReplay({
    task: TASK,
    files: renderedFiles(benchmark()),
    arms: ARMS,
    startingPoint: PINNED,
    engines: ENGINES,
    historyVisible: false,
    ...overrides,
  });
}

function refused(outcome: ReturnType<typeof plan>) {
  if (outcome.kind !== 'refused') throw new Error('expected a refusal');
  return outcome;
}

describe('planTaskBenchmarkReplay (#6583)', () => {
  test('plans the exported case: the prompt only, digests, isolation and cost', () => {
    const outcome = plan();
    if (outcome.kind !== 'plan') throw new Error(JSON.stringify(outcome));
    expect(outcome.prompt).toBe(PROMPT);
    expect(JSON.stringify(outcome.view)).not.toContain(CRITERIA);
    expect(outcome.view).toMatchObject({
      case: {
        startingRef: REF,
        commit: COMMIT,
        promptChars: PROMPT.length,
        taskSlug: 'fix-retry',
      },
      isolation: {
        workspace: 'fresh-worktree-per-arm',
        fetch: 'never',
        hostAccess: 'never',
      },
      cost: { estimate: 'unavailable', chats: 2 },
      warnings: ['engine-user-settings'],
    });
    expect(outcome.view.arms.map((arm) => arm.label)).toEqual([
      'Claude',
      'Codex',
    ]);
    expect(outcome.view.planDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  test('refuses unsafe uploads without echoing the offending text', () => {
    for (const prompt of [
      'Open /Users/operator/solution',
      '-----BEGIN PRIVATE KEY-----',
      `Do it. ${CRITERIA}`,
    ]) {
      const outcome = plan({
        localRoots: ['/Users/operator'],
        files: renderedFiles(
          benchmark((b) => {
            b.tasks[0]!.task.prompt = prompt;
          }),
        ),
      });
      expect(outcome.kind).toBe('refused');
      expect(refused(outcome).issues[0]?.path).toBe('prompt');
      expect(JSON.stringify(outcome)).not.toContain(prompt);
    }
  });

  test('the plan digest changes with any reviewed input', () => {
    const digest = (o: ReturnType<typeof plan>) =>
      o.kind === 'plan' ? o.view.planDigest : 'refused';
    const original = digest(plan());
    expect(digest(plan())).toBe(original);
    expect(
      digest(plan({ arms: [ARMS[0]!, { ...ARMS[1]!, approvalMode: 'auto' }] })),
    ).not.toBe(original);
    expect(digest(plan({ historyVisible: true }))).not.toBe(original);
    expect(
      digest(
        plan({ task: { ...TASK, createdAt: '2026-12-02T00:00:00.000Z' } }),
      ),
    ).not.toBe(original);
    expect(
      digest(
        plan({
          files: renderedFiles(
            benchmark((b) => {
              b.tasks[0]!.task.prompt = `${PROMPT} Quickly.`;
            }),
          ),
        }),
      ),
    ).not.toBe(original);
  });

  test('warns when later history is visible or the commit was not seen on the remote', () => {
    const outcome = plan({
      historyVisible: true,
      startingPoint: {
        state: 'pinned',
        ref: { ...PINNED_REF, seenOnRemote: 'no' },
      },
    });
    expect(outcome.kind === 'plan' && outcome.view.warnings).toEqual([
      'engine-user-settings',
      'task-history-visible',
      'starting-ref-not-seen-on-remote',
    ]);
  });

  test.each([
    [
      'a worker target',
      (b: OpenFactoryBenchmark) => {
        b.suite.target = { worker: 'coder' };
      },
      'worker',
    ],
    [
      'a correctness scorer',
      (b: OpenFactoryBenchmark) => {
        b.suite.correctnessScorer = { model: 'judge', extensions: {} };
      },
      'correctnessScorer',
    ],
    [
      'an unknown extension',
      (b: OpenFactoryBenchmark) => {
        b.tasks[0]!.task.extensions['x-other'] = true;
      },
      '',
    ],
    [
      'several workers in a configuration',
      (b: OpenFactoryBenchmark) => {
        b.suite.configurations = [
          {
            name: 'baseline',
            workers: [
              { worker: 'a', model: 'm', extensions: {} },
              { worker: 'b', model: 'm', extensions: {} },
            ],
            extensions: {},
          },
        ];
      },
      'configurations[0].workers',
    ],
    [
      'harness credentials',
      (b: OpenFactoryBenchmark) => {
        b.suite.configurations = [
          {
            name: 'baseline',
            workers: [
              {
                worker: 'a',
                harness: {
                  type: 'claude',
                  model: 'm',
                  auth: { source: 'secret', secretName: 'KEY', extensions: {} },
                  extensions: {},
                },
                extensions: {},
              },
            ],
            extensions: {},
          },
        ];
      },
      'configurations[0].workers[0].harness.auth',
    ],
  ])('refuses %s as unsupported, naming where', (_label, change, path) => {
    const outcome = refused(plan({ files: renderedFiles(benchmark(change)) }));
    expect(outcome.code).toBe('task_benchmark_replay_unsupported');
    expect(outcome.issues.map((issue) => issue.path)).toContain(path);
  });

  test('refuses two tasks in one suite', () => {
    const files = renderedFiles(
      benchmark((b) => {
        b.suite.tasks = ['fix-retry', 'second'];
        b.tasks.push({
          slug: 'second',
          task: {
            title: 'Second',
            prompt: 'p',
            successCriteria: 'c',
            startingRepoRefs: [REF],
            extensions: {},
          },
        });
      }),
    );
    expect(refused(plan({ files })).code).toBe(
      'task_benchmark_replay_unsupported',
    );
  });

  test('refuses files the codec cannot read', () => {
    const outcome = refused(
      plan({ files: [{ name: 'suite.yaml', content: 'name: [' }] }),
    );
    expect(outcome.code).toBe('task_benchmark_invalid');
  });

  test('refuses an unpinned Task, an unpinned case and another commit', () => {
    expect(
      refused(
        plan({
          startingPoint: { state: 'unpinned', reason: 'no-task-worktree' },
        }),
      ).code,
    ).toBe('task_benchmark_replay_unpinned');
    expect(
      refused(
        plan({
          files: renderedFiles(
            benchmark((b) => {
              delete b.tasks[0]!.task.startingRepoRefs;
            }),
          ),
        }),
      ).code,
    ).toBe('task_benchmark_replay_unpinned');
    for (const ref of [
      `github.com:acme/widgets@${'b'.repeat(40)}`,
      `github.com:acme/other@${COMMIT}`,
    ]) {
      const outcome = refused(
        plan({
          files: renderedFiles(
            benchmark((b) => {
              b.tasks[0]!.task.startingRepoRefs = [ref];
            }),
          ),
        }),
      );
      expect(outcome.code).toBe('task_benchmark_replay_unpinned');
      expect(outcome.issues[0]?.path).toBe('startingRepoRefs[0]');
    }
  });

  test.each([
    ['one arm', [ARMS[0]!], 'arms'],
    [
      'an engine this Station lacks',
      [ARMS[0]!, { ...ARMS[1]!, engine: 'gemini' }],
      'arms[1].engine',
    ],
    [
      'an unavailable engine',
      [ARMS[0]!, { ...ARMS[1]!, engine: 'opencode', model: 'x' }],
      'arms[1].engine',
    ],
    [
      'a model the engine does not offer',
      [ARMS[0]!, { ...ARMS[1]!, model: 'codex-z' }],
      'arms[1].model',
    ],
    [
      'an unknown configuration',
      [ARMS[0]!, { ...ARMS[1]!, configuration: 'fast' }],
      'arms[1].configuration',
    ],
    [
      'two arms with one name',
      [ARMS[0]!, { ...ARMS[1]!, label: 'Claude' }],
      'arms[1].label',
    ],
    [
      'full host access',
      [ARMS[0]!, { ...ARMS[1]!, approvalMode: 'never' as 'ask' }],
      'arms[1].approvalMode',
    ],
  ])('refuses a mapping with %s', (_label, arms, path) => {
    const outcome = refused(plan({ arms }));
    expect(outcome.code).toBe('task_benchmark_replay_mapping');
    expect(outcome.issues.map((issue) => issue.path)).toContain(path);
  });

  test('maps a configuration that names its own model once, and warns when the choice differs', () => {
    const files = renderedFiles(
      benchmark((b) => {
        b.suite.configurations = [
          {
            name: 'sonnet',
            workers: [{ worker: 'coder', model: 'claude-a', extensions: {} }],
            extensions: {},
          },
          {
            name: 'gpt',
            workers: [{ worker: 'coder', model: 'gpt-x', extensions: {} }],
            extensions: {},
          },
        ];
      }),
    );
    const arms: TaskBenchmarkReplayArmRequest[] = [
      {
        configuration: 'sonnet',
        engine: 'claude',
        model: 'claude-a',
        approvalMode: 'ask',
      },
      {
        configuration: 'gpt',
        engine: 'codex',
        model: 'codex-a',
        approvalMode: 'ask',
      },
    ];
    const outcome = plan({ files, arms });
    if (outcome.kind !== 'plan') throw new Error(JSON.stringify(outcome));
    expect(
      outcome.view.arms.map((arm) => [
        arm.label,
        arm.declared?.model,
        arm.warnings,
      ]),
    ).toEqual([
      ['sonnet', 'claude-a', []],
      ['gpt', 'gpt-x', ['declared-model-differs']],
    ]);
    const twice = refused(
      plan({
        files,
        arms: [
          arms[0]!,
          { ...arms[0]!, label: 'again', engine: 'codex', model: 'codex-a' },
        ],
      }),
    );
    expect(twice.issues[0]?.path).toBe('arms[1].configuration');
  });

  test('a suite with no configurations needs a label per arm', () => {
    const files = renderedFiles(
      benchmark((b) => {
        delete b.suite.configurations;
      }),
    );
    const outcome = refused(
      plan({
        files,
        arms: ARMS.map(({ configuration: _c, label: _l, ...arm }) => arm),
      }),
    );
    expect(outcome.issues.map((issue) => issue.path)).toEqual([
      'arms[0].label',
      'arms[1].label',
    ]);
    expect(
      plan({
        files,
        arms: ARMS.map(({ configuration: _c, ...arm }) => arm),
      }).kind,
    ).toBe('plan');
  });
});
