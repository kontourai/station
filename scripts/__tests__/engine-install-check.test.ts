import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { buildInstallerEnvironment } from '../../src-server/services/engines/installer-environment.js';
import {
  annotations,
  type EngineTry,
  publicLine,
  summaryTable,
  tryOf,
  whyNot,
  withoutRunner,
  withoutVersion,
} from '../engine-install-check.js';

const temp = trackTempDirs();
const works: EngineTry = {
  id: 'kiro',
  seconds: 12,
  found: true,
  version: '3.14.0',
  connections: { kiro: null },
};

test('an engine that is found, answers and starts is all right', () => {
  expect(whyNot(works)).toBeUndefined();
  // Devin's installer ends in a question, Vibe's with an error; both work.
  expect(
    whyNot({ ...works, installer: 'waits for an answer to “Theme?”' }),
  ).toBeUndefined();
  // Pi's starts and lists its sign-ins, but knows no `--version`.
  expect(
    whyNot({ ...works, version: undefined, answered: 'no text, exit code 0' }),
  ).toBeUndefined();
});

test.each([
  [
    { ...works, found: false, installer: 'missing-tool npm' },
    'Not found after installing. The installer: missing-tool npm.',
  ],
  [
    {
      id: 'codex',
      found: true,
      answered: withoutVersion({ code: 3 }),
      installer: 'network',
    },
    'Does not answer with a version, but with: no text, exit code 3. The installer: network.',
  ],
  [
    { ...works, version: undefined, connections: { kiro: 'no answer' } },
    'kiro does not start: no answer',
  ],
  [
    { ...works, connections: { kiro: null, 'kiro-v2': 'spawn EINVAL' } },
    'kiro-v2 does not start: spawn EINVAL',
  ],
  [
    { id: 'kiro', checkFailed: 'no result (exit null)' },
    'The check stopped: no result (exit null).',
  ],
] satisfies [EngineTry, string][])(
  'says why an engine is not: %#',
  (result, reason) => {
    expect(whyNot(result)).toBe(reason);
  },
);

test('a result says the same after it has come from the engine’s own process', () => {
  for (const result of [
    { ...works, version: undefined, answered: 'no end within a minute' },
    { ...works, connections: { kiro: 'no answer' } },
  ])
    expect(whyNot(JSON.parse(JSON.stringify(result)))).toBe(whyNot(result));
});

test('an installer that ended well without its program still says why', () => {
  // `curl … | bash` without a network: bash gets nothing and ends well.
  const printed = { installer: 'network', lastLines: ['curl: (6) …'] };
  const missing = tryOf('kiro', { found: false, ...printed }, true);
  expect(missing.lastLines).toEqual(printed.lastLines);
  expect(whyNot(missing)).toBe(
    'Not found after installing. The installer: network.',
  );
  expect(tryOf('kiro', { found: true, ...printed }, true)).toEqual({
    id: 'kiro',
    found: true,
  });
  expect(tryOf('kiro', { found: true, ...printed }).installer).toBe('network');
});

test.each([
  [null, 'it could not be started'],
  [{ code: 1, timedOut: true }, 'no end within a minute'],
  [{ code: 0 }, 'no text, exit code 0'],
] as const)('says what came back instead of a version: %j', (answer, text) => {
  expect(withoutVersion(answer)).toBe(text);
});

test('the summary names failures first and leaves no engine out', () => {
  const table = summaryTable(
    [
      works,
      { ...works, id: 'pi', version: undefined },
      { id: 'vibe', found: false, installer: 'a | b' },
    ],
    ['goose'],
  );
  expect(table.split('\n').slice(2)).toEqual([
    '| vibe | **No.** Not found after installing. The installer: a / b. |  |  |',
    '| kiro | yes | 3.14.0 | 12 |',
    '| pi | yes | does not say | 12 |',
    '| goose | no install command here |  |  |',
  ]);
});

test('the ticket reads which engine failed, where, and at which step', () => {
  expect(
    annotations(
      [
        works,
        { id: 'pi', found: false, installer: '100% done\nthen: network' },
      ],
      'win32',
    ),
  ).toEqual([
    '::error::pi on Windows: Not found after installing. The installer: 100%25 done%0Athen: network.',
  ]);
});

test('what an installer printed is shortened for a public log', () => {
  expect(
    publicLine(
      'first\nOpen https://example.test/a?b=c in /home/kim/.x, code ABCD-1234\n',
      '/home/kim',
    ),
  ).toBe('Open <link> in ~/.x, code <code>');
});

test.each([[[]], [['--one', 'kiro']]])(
  'it refuses to run installers anywhere but on a throwaway machine: %j',
  (args) => {
    const env = { ...process.env };
    delete env.GITHUB_ACTIONS;
    delete env.RUNNER_ENVIRONMENT;
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/engine-install-check.ts', ...args],
      { env, encoding: 'utf8', windowsHide: true },
    );
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('only starts on a GitHub-hosted runner');
    expect(run.stdout).toBe('');
  },
);

test('no installer and no engine learns anything of GitHub’s runner', () => {
  const runner = {
    GITHUB_ENV: '/runner/env',
    GITHUB_PATH: '/runner/path',
    GITHUB_STEP_SUMMARY: '/runner/summary',
    GITHUB_TOKEN: 'fixture',
    ACTIONS_RUNTIME_TOKEN: 'fixture',
    ACTIONS_CACHE_URL: 'https://cache.example.test',
    RUNNER_TEMP: '/runner/temp',
    Runner_Environment: 'github-hosted',
  };
  const source = { ...runner, HOME: '/home/kim', USERPROFILE: 'C:\\kim' };
  // An engine, once it is installed.
  expect(withoutRunner(source)).toEqual({
    HOME: '/home/kim',
    USERPROFILE: 'C:\\kim',
  });
  // Its installer, by Station's own list.
  for (const platform of ['darwin', 'linux', 'win32'] as const)
    expect(
      Object.keys(
        buildInstallerEnvironment({
          platform,
          source,
          path: '/tools',
          configDirectory: temp('installer-env-'),
        }),
      ).filter((name) => /^(?:github|actions|runner)_/i.test(name)),
    ).toEqual([]);
});

test('the weekly job runs it on all three systems without any secret', () => {
  const source = readFileSync(
    '.github/workflows/engine-installers.yml',
    'utf8',
  );
  expect(source).not.toContain('secrets.');
  const workflow = load(source) as {
    'cache-mode'?: string;
    permissions: Record<string, string>;
    jobs: {
      installs: {
        if?: unknown;
        strategy: { 'fail-fast': boolean; matrix: { os: string[] } };
        steps: { run?: string }[];
      };
    };
  };
  const { jobs } = workflow;
  expect(workflow['cache-mode']).toBe('none');
  expect(workflow.permissions).toEqual({ contents: 'read' });
  for (const job of Object.values(jobs)) {
    expect(job).not.toHaveProperty('cache-mode');
    expect(job).not.toHaveProperty('permissions');
  }
  expect(jobs.installs.if).toBeUndefined();
  expect(jobs.installs.strategy).toEqual({
    'fail-fast': false,
    matrix: { os: ['macos-15', 'ubuntu-24.04', 'windows-latest'] },
  });
  expect(jobs.installs.steps.map((step) => step.run)).toEqual(
    expect.arrayContaining([
      'node --import tsx scripts/engine-install-check.ts',
      'node --import tsx scripts/github-tool-check.ts',
    ]),
  );
});
