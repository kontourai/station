import { describe, expect, test } from 'vitest';
import {
  inspectOpenFactoryBenchmark,
  type OpenFactoryBenchmark,
  readOpenFactoryBenchmark,
  renderOpenFactoryBenchmark,
  sameOpenFactoryBenchmark,
} from '../open-factory-benchmark.js';

const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// The example in docs/benchmarks.md of the pinned Open Factory revision.
const UPSTREAM_SUITE = `name: Implementation Bench
description: Compares worker model and harness configurations on backend and storefront tasks.
stage: implement
configurations:
  - name: opus-claude-code
    workers:
      - worker: implementer
        harness:
          type: claude-code
          model: claude-opus-4-6
          auth:
            source: environment
  - name: sonnet-default-harness
    workers:
      - worker: implementer
        model: claude-sonnet-4-6
tasks:
  - fix-webhook-idempotency
`;

const UPSTREAM_TASK = `title: Fix duplicate charge on retried payment webhook
prompt: >-
  Retried \`payment_intent.succeeded\` deliveries in \`payments-api\` can record duplicate
  ledger entries when two workers process the same event concurrently. Make webhook
  ingestion idempotent and add regression tests.
successCriteria: >-
  Deduplicates concurrent webhook deliveries by event ID at the database boundary,
  preserves existing response status codes, and adds an automated concurrency test
  that passes cleanly.
startingRepoRefs:
  - github.com:acme-eng/payments-api@${SHA}
`;

const upstreamFiles = [
  {
    name: 'benchmarks/implementation-bench/suite.yaml',
    content: UPSTREAM_SUITE,
  },
  {
    name: 'benchmarks/implementation-bench/tasks/fix-webhook-idempotency.yaml',
    content: UPSTREAM_TASK,
  },
];

const stationBenchmark: OpenFactoryBenchmark = {
  suiteSlug: 'billing',
  suite: {
    name: 'Billing',
    target: { scopeMode: 'task' },
    tasks: ['retry-safe'],
    extensions: {},
  },
  tasks: [
    {
      slug: 'retry-safe',
      task: {
        title: 'Make retries safe',
        prompt: 'Line one\nLine two: with a colon\n- not a list',
        successCriteria: 'yes',
        tags: ['true', '1.0', 'null'],
        startingRepoRefs: [`github.com:acme/billing@${SHA}`],
        extensions: {
          'x-station': {
            generator: 'Station',
            exportedAt: '2026-12-16T00:00:00.000Z',
          },
        },
      },
    },
  ],
};

function filesOf(benchmark: OpenFactoryBenchmark) {
  return renderOpenFactoryBenchmark(benchmark).map((file) => ({
    name: file.path,
    content: file.content,
  }));
}

describe('Open Factory 0.2.0 benchmark files', () => {
  test('reads the upstream example and keeps its configurations unmapped', () => {
    const view = inspectOpenFactoryBenchmark(upstreamFiles, {
      fallbackSuiteSlug: 'benchmark',
      thisTaskCommit: SHA.toUpperCase(),
    });
    expect(view.issues).toEqual([]);
    expect(view.valid).toBe(true);
    expect(view.suite).toMatchObject({
      slug: 'implementation-bench',
      name: 'Implementation Bench',
      target: { kind: 'stage', stage: 'implement' },
      taskSlugs: ['fix-webhook-idempotency'],
    });
    expect(view.tasks).toEqual([
      expect.objectContaining({
        slug: 'fix-webhook-idempotency',
        pinned: true,
        matchesThisTask: true,
        startingRepoRefs: [`github.com:acme-eng/payments-api@${SHA}`],
      }),
    ]);
    expect(view.configurations).toEqual([
      {
        name: 'opus-claude-code',
        workers: [
          {
            worker: 'implementer',
            harness: { type: 'claude-code', model: 'claude-opus-4-6' },
          },
        ],
        mapping: 'required',
      },
      {
        name: 'sonnet-default-harness',
        workers: [{ worker: 'implementer', model: 'claude-sonnet-4-6' }],
        mapping: 'required',
      },
    ]);
    // The suite is already in Station's layout. The task's folded scalars are
    // layout, not content: its rewrite differs in bytes and reads back the same.
    expect(view.roundTrip?.stable).toBe(true);
    expect(view.roundTrip?.canonicalFiles).toEqual([
      'benchmarks/implementation-bench/suite.yaml',
    ]);
  });

  test('renders Station files byte-for-byte again after reading them back', () => {
    const rendered = renderOpenFactoryBenchmark(stationBenchmark);
    expect(rendered.map((file) => file.path)).toEqual([
      'benchmarks/billing/suite.yaml',
      'benchmarks/billing/tasks/retry-safe.yaml',
    ]);
    const read = readOpenFactoryBenchmark(filesOf(stationBenchmark), 'unused');
    expect(read.issues).toEqual([]);
    expect(read.benchmark).toBeDefined();
    if (!read.benchmark) return;
    expect(sameOpenFactoryBenchmark(read.benchmark, stationBenchmark)).toBe(
      true,
    );
    // Strings that look like YAML booleans, numbers or nulls stay strings.
    expect(read.benchmark.tasks[0]?.task.tags).toEqual(['true', '1.0', 'null']);
    expect(renderOpenFactoryBenchmark(read.benchmark)).toEqual(rendered);
    const view = inspectOpenFactoryBenchmark(filesOf(stationBenchmark), {
      fallbackSuiteSlug: 'unused',
    });
    expect(view.roundTrip).toMatchObject({
      stable: true,
      canonicalFiles: rendered.map((file) => file.path),
    });
  });

  test('keeps x- extensions and the object form of a starting reference', () => {
    const suite = `name: Ext
scopeMode: task
x-team: { owner: platform }
tasks: [t]
`;
    const task = `title: T
prompt: P
successCriteria: S
startingRepoRefs:
  - codeForge: gitlab
    owner: group/sub
    repo: app
    ref: ${SHA}
    x-note: pinned by hand
x-origin: imported
`;
    const read = readOpenFactoryBenchmark(
      [
        { name: 'suite.yaml', content: suite },
        { name: 't.yaml', content: task },
      ],
      'ext',
    );
    expect(read.issues).toEqual([]);
    expect(read.benchmark?.suiteSlug).toBe('ext');
    expect(read.benchmark?.suite.extensions).toEqual({
      'x-team': { owner: 'platform' },
    });
    const again = readOpenFactoryBenchmark(
      filesOf(read.benchmark as OpenFactoryBenchmark),
      'ext',
    );
    expect(again.benchmark?.tasks[0]?.task).toEqual({
      title: 'T',
      prompt: 'P',
      successCriteria: 'S',
      startingRepoRefs: [
        {
          codeForge: 'gitlab',
          owner: 'group/sub',
          repo: 'app',
          ref: SHA,
          extensions: { 'x-note': 'pinned by hand' },
        },
      ],
      extensions: { 'x-origin': 'imported' },
    });
    const view = inspectOpenFactoryBenchmark(
      [
        { name: 'suite.yaml', content: suite },
        { name: 't.yaml', content: task },
      ],
      { fallbackSuiteSlug: 'ext' },
    );
    expect(view.tasks[0]?.startingRepoRefs).toEqual([
      `gitlab:group/sub/app@${SHA}`,
    ]);
  });

  test('marks a task without starting references as unpinned, not invalid', () => {
    const view = inspectOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: U\nscopeMode: task\ntasks: [u]\n',
        },
        {
          name: 'u.yaml',
          content: 'title: U\nprompt: P\nsuccessCriteria: S\n',
        },
      ],
      { fallbackSuiteSlug: 'u' },
    );
    expect(view.valid).toBe(true);
    expect(view.tasks[0]).toMatchObject({
      pinned: false,
      matchesThisTask: false,
    });
  });

  test.each([
    [
      'an unknown suite field',
      'name: S\nscopeMode: task\nowner: me\ntasks: [t]\n',
      'owner',
      'is not a known field',
    ],
    [
      'two targets',
      'name: S\nworker: a\nstage: b\ntasks: [t]\n',
      '',
      'must name exactly one of worker, stage or scopeMode',
    ],
    [
      'a scope other than task',
      'name: S\nscopeMode: worker\ntasks: [t]\n',
      'scopeMode',
      'must be task',
    ],
    [
      'a blank name',
      'name: "  "\nscopeMode: task\ntasks: [t]\n',
      'name',
      'must be text with at least one non-space character',
    ],
    [
      'both a model and a harness',
      'name: S\nscopeMode: task\nconfigurations:\n  - name: c\n    workers:\n      - worker: w\n        model: m\n        harness: { type: h, model: m }\ntasks: [t]\n',
      'configurations[0].workers[0]',
      'must declare exactly one of model or harness',
    ],
    [
      'a secret source without its name',
      'name: S\nscopeMode: task\nconfigurations:\n  - name: c\n    workers:\n      - worker: w\n        harness: { type: h, model: m, auth: { source: secret } }\ntasks: [t]\n',
      'configurations[0].workers[0].harness.auth.secretName',
      'is required when source is secret',
    ],
    [
      'repeated configuration names',
      'name: S\nscopeMode: task\nconfigurations:\n  - name: c\n  - name: c\ntasks: [t]\n',
      'configurations[1].name',
      'must be unique within the suite',
    ],
    [
      'an empty configuration list',
      'name: S\nscopeMode: task\nconfigurations: []\ntasks: [t]\n',
      'configurations',
      'must be a list with at least one entry',
    ],
  ])('refuses a suite with %s', (_label, suite, path, message) => {
    const view = inspectOpenFactoryBenchmark(
      [
        { name: 'suite.yaml', content: suite },
        {
          name: 't.yaml',
          content: 'title: T\nprompt: P\nsuccessCriteria: S\n',
        },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(view.valid).toBe(false);
    expect(view.roundTrip).toBeUndefined();
    expect(view.issues).toContainEqual({ file: 'suite.yaml', path, message });
  });

  test.each([
    [
      'a missing success criteria',
      'title: T\nprompt: P\n',
      'successCriteria',
      'is required',
    ],
    [
      'a short commit',
      `title: T\nprompt: P\nsuccessCriteria: S\nstartingRepoRefs: ["github.com:o/r@${SHA.slice(0, 12)}"]\n`,
      'startingRepoRefs[0]',
      'must be <host>:<owner>/<repo>@<full 40-character commit>',
    ],
    [
      'an object reference with a branch name',
      'title: T\nprompt: P\nsuccessCriteria: S\nstartingRepoRefs:\n  - { codeForge: github, owner: o, repo: r, ref: main }\n',
      'startingRepoRefs[0].ref',
      'must be a full 40-character commit',
    ],
    [
      'a numeric title',
      'title: 42\nprompt: P\nsuccessCriteria: S\n',
      'title',
      'must be text with at least one non-space character',
    ],
    [
      'a non-text tag',
      'title: T\nprompt: P\nsuccessCriteria: S\ntags: [1]\n',
      'tags',
      'must be a list of text',
    ],
  ])('refuses a task with %s', (_label, task, path, message) => {
    const view = inspectOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: S\nscopeMode: task\ntasks: [t]\n',
        },
        { name: 't.yaml', content: task },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(view.valid).toBe(false);
    expect(view.issues).toContainEqual({ file: 't.yaml', path, message });
  });

  test('requires the task list and task files to match one to one', () => {
    const view = inspectOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: S\nscopeMode: task\ntasks: [a, b]\n',
        },
        {
          name: 'a.yaml',
          content: 'title: A\nprompt: P\nsuccessCriteria: S\n',
        },
        {
          name: 'c.yaml',
          content: 'title: C\nprompt: P\nsuccessCriteria: S\n',
        },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(view.valid).toBe(false);
    expect(view.issues).toEqual(
      expect.arrayContaining([
        { file: 'request', path: 'files', message: 'has no task file for b' },
        {
          file: 'c.yaml',
          path: '',
          message: 'is not listed in the suite tasks',
        },
      ]),
    );
  });

  test('refuses a repeated slug, a second suite and a misnamed task file', () => {
    const repeated = inspectOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: S\nscopeMode: task\ntasks: [a, a]\n',
        },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(repeated.issues).toContainEqual({
      file: 'suite.yaml',
      path: 'tasks[1]',
      message: 'is listed more than once',
    });
    const twoSuites = inspectOpenFactoryBenchmark(
      [
        { name: 'a/suite.yaml', content: 'name: S\nscopeMode: task\n' },
        { name: 'b/suite.yaml', content: 'name: S\nscopeMode: task\n' },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(twoSuites.issues).toContainEqual({
      file: 'request',
      path: 'files',
      message: 'must include only one suite.yaml',
    });
    const misnamed = inspectOpenFactoryBenchmark(
      [
        { name: 'suite.yaml', content: 'name: S\nscopeMode: task\n' },
        {
          name: 'task.yml',
          content: 'title: T\nprompt: P\nsuccessCriteria: S\n',
        },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(misnamed.issues[0]).toMatchObject({ file: 'task.yml', path: '' });
  });

  test('reads YAML inertly: no aliases and no tags beyond the core schema', () => {
    const aliased = inspectOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: S\nscopeMode: task\ntasks: [t]\n',
        },
        {
          name: 't.yaml',
          content: 'title: &t T\nprompt: *t\nsuccessCriteria: S\n',
        },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(aliased.valid).toBe(false);
    expect(aliased.issues[0]?.message).toMatch(/^is not readable YAML/);
    const tagged = inspectOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: !!js/function "() => 1"\nscopeMode: task\n',
        },
      ],
      { fallbackSuiteSlug: 's' },
    );
    expect(tagged.valid).toBe(false);
    expect(tagged.issues[0]?.message).toMatch(/^is not readable YAML/);
  });

  test('treats a null description as omitted', () => {
    const read = readOpenFactoryBenchmark(
      [
        {
          name: 'suite.yaml',
          content: 'name: S\ndescription: null\nscopeMode: task\ntasks: []\n',
        },
      ],
      's',
    );
    expect(read.issues).toEqual([]);
    expect(read.benchmark?.suite.description).toBeUndefined();
  });

  test('refuses more files than the limit before parsing any', () => {
    const files = Array.from({ length: 52 }, (_, index) => ({
      name: `t${index}.yaml`,
      content: 'title: T\nprompt: P\nsuccessCriteria: S\n',
    }));
    const view = inspectOpenFactoryBenchmark(files, { fallbackSuiteSlug: 's' });
    expect(view.issues).toEqual([
      { file: 'request', path: 'files', message: 'must hold at most 51 files' },
    ]);
    expect(view.tasks).toEqual([]);
  });
});
