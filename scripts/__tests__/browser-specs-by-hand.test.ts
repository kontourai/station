import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  planParts,
  renderReport,
  specResults,
  waitingRuns,
} from '../browser-specs-by-hand.mjs';
import { isPrivateSpec } from '../e2e-public-failures.mjs';

const makeTempDir = trackTempDirs();
const SCRIPT = resolve('scripts/browser-specs-by-hand.mjs');
const spec = (name: string, bucket: string, surface = 'Chat') => ({
  path: `tests/${name}.spec.ts`,
  bucket,
  surface,
});
const manifest = [
  spec('alpha', 'product'),
  spec('beta', 'product'),
  spec('gamma', 'extended'),
  spec('screenshots', 'screenshot'),
  spec('login-page', 'product', 'Sign-in'),
  spec('two-computers', 'product'),
  spec('agents-new-cli-turn', 'smoke-live'),
];
const files: Record<string, string> = {
  'tests/alpha.spec.ts': 'test('.repeat(30),
  'tests/beta.spec.ts': 'test('.repeat(30),
  'tests/two-computers.spec.ts': "from './helpers/peer-chat-stations'",
};
const read = (path: string) => files[path] ?? 'test(';

describe('the plan', () => {
  it('runs every public spec once, by suite, in parts of limited size', () => {
    expect(planParts([], manifest, read)).toEqual({
      left: 4,
      parts: [
        { part: 1, suite: 'product', specs: 'tests/alpha.spec.ts' },
        { part: 2, suite: 'product', specs: 'tests/beta.spec.ts' },
        { part: 3, suite: 'extended', specs: 'tests/gamma.spec.ts' },
      ],
    });
  });

  it('takes a name in any form, once, and only counts what it leaves out', () => {
    const plan = planParts(
      ['gamma', 'tests/gamma.spec.ts', './tests/two-computers', 'login-page'],
      manifest,
      read,
    );
    expect(plan.parts.map(({ specs }) => specs)).toEqual([
      'tests/gamma.spec.ts',
    ]);
    expect(plan.left).toBe(2);
  });

  it('refuses an unknown name by its place, without repeating it', () => {
    const attempt = () => planParts(['alpha', 'secret-area'], manifest, read);
    expect(attempt).toThrow('Name 2 is no browser spec');
    expect(attempt).not.toThrow('secret-area');
  });

  it('lets a branch sort its new specs, but not publish one main holds private', () => {
    const [added] = [spec('brand-new', 'product')];
    expect(isPrivateSpec(added.path)).toBe(true);
    expect(isPrivateSpec(added.path, [added])).toBe(false);
    const held = 'tests/device-pairing-mobile.spec.ts';
    expect(isPrivateSpec(held, [{ path: held, surface: 'Chat' }])).toBe(true);
  });
});

describe('the result', () => {
  const asked = ['alpha', 'beta', 'gamma', 'delta'].map(
    (name) => `tests/${name}.spec.ts`,
  );
  const results = () => {
    const root = makeTempDir('browser-specs-by-hand-');
    const phase = join(root, 'e2e-product-1-a/parallel-safe');
    mkdirSync(phase, { recursive: true });
    const run = (
      file: string,
      title: string,
      status: string,
      message = '',
    ) => ({
      file,
      title,
      tests: [{ status, results: [{ error: { message } }] }],
    });
    writeFileSync(
      join(phase, 'report.json'),
      JSON.stringify({
        suites: [
          {
            specs: [run('alpha.spec.ts', 'works', 'expected')],
            suites: [
              {
                specs: [
                  run('alpha.spec.ts', 'works again', 'expected'),
                  run(
                    'beta.spec.ts',
                    'opens | <b>',
                    'unexpected',
                    '\u001b[31mError: no row\u001b[39m\nsecond line',
                  ),
                  run('beta.spec.ts', 'closes', 'expected'),
                  run('gamma.spec.ts', 'later', 'skipped'),
                ],
              },
            ],
          },
        ],
      }),
    );
    return root;
  };

  it('names each file with its first failure, and what did not finish', () => {
    const { red, text } = renderReport(
      specResults(asked, results()),
      2,
      'a'.repeat(40),
    );
    expect(red).toBe(true);
    const rows = text.split('\n').filter((line) => line.includes('.spec.ts'));
    expect(rows).toEqual([
      '| beta.spec.ts | failed | 1 of 2 | opens    b: Error: no row |',
      '| delta.spec.ts | did not finish | 0 of 0 |  |',
      '| gamma.spec.ts | skipped | 0 of 0 |  |',
      '| alpha.spec.ts | passed | 2 of 2 |  |',
    ]);
    expect(text).toContain('2 not run here');
  });

  it('is green only when every asked file has passed or was skipped', () => {
    const only = (...names: string[]) =>
      renderReport(
        specResults(
          names.map((name) => `tests/${name}.spec.ts`),
          results(),
        ),
        0,
        'a'.repeat(40),
      ).red;
    expect(only('alpha', 'gamma')).toBe(false);
    expect(only('alpha', 'delta')).toBe(true);
    expect(only()).toBe(true);
  });

  it('counts a part that delivered nothing as not finished', () => {
    const { status, stdout } = spawnSync(
      process.execPath,
      [SCRIPT, 'report', `--from=${join(results(), 'none')}`],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: '',
          PARTS: JSON.stringify([{ specs: 'tests/alpha.spec.ts' }]),
          LEFT: '0',
          SHA: 'b'.repeat(40),
        },
      },
    );
    expect(status).toBe(1);
    expect(stdout).toContain('| alpha.spec.ts | did not finish |');
  });
});

it('gives way to pull requests and the merge queue, not to other runs', () => {
  const runs = ['schedule', 'push', 'workflow_dispatch'].map((event) => ({
    event,
  }));
  expect(waitingRuns(runs)).toBe(0);
  expect(
    waitingRuns([...runs, { event: 'merge_group' }, { event: 'pull_request' }]),
  ).toBe(2);
});

it('gives the branch no secret, no write access and no cache', () => {
  const workflow = readFileSync('.github/workflows/browser-specs.yml', 'utf8');
  expect(workflow).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
  expect(workflow).not.toMatch(/secrets\.|: write|actions\/cache|[^-]cache: /);
  expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
  expect(workflow).toContain('max-parallel: 3');
});
