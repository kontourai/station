import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';

const makeTempDir = trackTempDirs();
const SCRIPT = resolve('scripts/e2e-public-log.mjs');
const SECRET = 'SECRET-stranger-reads-the-chat';

/**
 * Stands in for the E2E runner after a failed `expect`: the list reporter's
 * lines, Station's log on stderr, the runner's own error and the report.
 */
const RUNNER = `
const { mkdirSync, writeFileSync } = require('node:fs');
const [failures, exit] = JSON.parse(process.env.STAND_IN);
console.log('  \\u2718  1 [chromium] \\u203a tests/x.spec.ts ${SECRET} (3.2s)');
console.log('    Error: expect(locator).toBeVisible() failed ${SECRET}');
console.error('[e2e] Station server failure ${SECRET}');
if (process.argv.includes('--lane=native-relay-key-prepare')) {
  console.log('[relay-proof] preparing key');
  console.log('[relay-proof] process started');
  console.log('[relay-proof] driver connected');
  console.log('[relay-proof] WebView hidden');
  console.log('[relay-proof] WebView visible');
  console.log('[relay-proof] waiting for Home');
  console.log('[relay-proof] local server answered');
  console.log('[relay-proof] sidecar exited');
  console.log('[relay-proof] sidecar exited ${SECRET}');
  console.log('[relay-proof] sidecar ${SECRET}');
  console.log('[relay-proof] page preparing');
  console.log('[relay-proof] page home');
  console.log('[relay-proof] page preparing ${SECRET}');
  console.log('[relay-proof] WebView hidden ${SECRET}');
  console.log('[relay-proof] requesting metadata ${SECRET}');
  console.log('[relay-proof] ${SECRET}');
}
if (failures) {
  const dir = 'test-results/e2e-product-2/shared';
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/report.json', JSON.stringify({ suites: [{ specs:
    failures.map(([file, title, message]) => ({ file, title, tests: [{
      status: 'unexpected', results: [{ error: { message }, attachments: [] }] }] })) }] }));
}
console.log('  ' + (failures?.length ?? 0) + ' failed');
console.log('  7 passed (1.0m)');
if (exit) throw new Error('npx playwright test exited with 1 ${SECRET}');
`;

function run(
  failures: [string, string, string][] | null,
  { exit = true, specs = [] as string[], shell = '', lane = '' } = {},
) {
  const cwd = makeTempDir('e2e-public-log-');
  writeFileSync(join(cwd, 'runner.cjs'), RUNNER);
  // Left by an earlier check of the same job.
  const earlier = join(cwd, 'test-results/e2e-product-1');
  mkdirSync(earlier, { recursive: true });
  writeFileSync(
    join(earlier, 'report.json'),
    JSON.stringify({
      suites: [
        {
          specs: [
            {
              file: 'skills.spec.ts',
              title: 'earlier',
              tests: [{ status: 'unexpected', results: [{}] }],
            },
          ],
        },
      ],
    }),
  );
  const call = [
    SCRIPT,
    process.execPath,
    'runner.cjs',
    ...(lane ? [`--lane=${lane}`] : []),
    ...specs.map((spec) => `--spec=tests/${spec}.spec.ts`),
  ];
  const result = shell
    ? spawnSync(
        'bash',
        [
          '-eo',
          'pipefail',
          '-c',
          `"$@" ${shell}`,
          'bash',
          process.execPath,
          ...call,
        ],
        {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, STAND_IN: JSON.stringify([failures, exit]) },
        },
      )
    : spawnSync(process.execPath, call, {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, STAND_IN: JSON.stringify([failures, exit]) },
      });
  return { cwd, status: result.status, out: result.stdout + result.stderr };
}

const PRIVATE: [string, string, string] = [
  'connections-crud.spec.ts',
  SECRET,
  SECRET,
];

it('prints nothing of a private failure but that it is red and how to run it', () => {
  const { status, out } = run([PRIVATE], { specs: ['connections-crud'] });
  expect(status).toBe(1);
  expect(out).not.toContain('SECRET');
  expect(out).toContain(
    '`tests/connections-crud.spec.ts`: red, details with the owner; run `npm run test:e2e:product -- --spec=tests/connections-crud.spec.ts`',
  );
  expect(out).toContain('1 failed, 7 passed');
  // Another check's failure is not this one's.
  expect(out).not.toContain('earlier');
});

it('gives a pipe nothing else either', () => {
  const { cwd, status, out } = run([PRIVATE], {
    specs: ['connections-crud'],
    shell: '2>&1 | tee kept.log',
  });
  expect(status).toBe(1);
  expect(out).not.toContain('SECRET');
  const kept = readFileSync(join(cwd, 'kept.log'), 'utf8');
  expect(kept).toContain('red, details with the owner');
  expect(kept).not.toContain('SECRET');
});

it('still names what a public spec of the same run failed on', () => {
  const { out } = run(
    [PRIVATE, ['skills.spec.ts', 'lists skills', 'row missing']],
    { specs: ['connections-crud', 'skills'] },
  );
  expect(out).toContain('`tests/skills.spec.ts` › lists skills: row missing');
  expect(out).not.toContain('SECRET');
});

it('keeps quiet about a crash, and about a command that names no spec', () => {
  for (const specs of [[], ['connections-crud'], ['not-in-the-manifest']]) {
    const { status, out } = run(null, { specs });
    expect(status).toBe(1);
    expect(out).not.toContain('SECRET');
    expect(out).toContain('It failed without naming a test.');
  }
});

it('only names known stages of the private packaged WebView check', () => {
  const { status, out } = run(null, { lane: 'native-relay-key-prepare' });
  expect(status).toBe(1);
  expect(
    out.split('\n').filter((line) => line.startsWith('Packaged WebView:')),
  ).toEqual([
    'Packaged WebView: preparing key',
    'Packaged WebView: process started',
    'Packaged WebView: driver connected',
    'Packaged WebView: WebView hidden',
    'Packaged WebView: WebView visible',
    'Packaged WebView: waiting for Home',
    'Packaged WebView: local server answered',
    'Packaged WebView: sidecar exited',
    'Packaged WebView: page preparing',
    'Packaged WebView: page home',
  ]);
  expect(out).not.toContain('requesting metadata');
  expect(out).not.toContain('SECRET');
});

it('passes on a green result, and the whole output when every spec is public', () => {
  const green = run([], { exit: false, specs: ['connections-crud'] });
  expect(green.status).toBe(0);
  expect(green.out).toContain('7 passed');
  expect(green.out).not.toContain('SECRET');
  const open = run([['skills.spec.ts', 'x', 'y']], { specs: ['skills'] });
  expect(open.status).toBe(1);
  expect(open.out).toContain(SECRET);
});
