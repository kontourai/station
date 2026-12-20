import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../lib/bounded-capture.mjs';
import { sanitizedGitEnvironment } from '../lib/git-environment.mjs';
import { reviewChanges } from '../lib/implementation-review.mjs';

const makeTempDir = trackTempDirs();
const root = resolve(import.meta.dirname, '../..');
const file = 'src-server/with space.ts';
const clean = 'export const value = parse(input);';
const unsafe = 'export const value = (input as unknown)! as Row;';

function fixture() {
  const cwd = realpathSync(makeTempDir('station-index-'));
  const env = sanitizedGitEnvironment();
  const options = {
    cwd,
    env,
    timeout: 15000,
    windowsHide: true,
    encoding: 'utf8' as const,
  };
  const git = (...args: string[]) => execFileSyncBounded('git', args, options);
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Fixture');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.hooksPath', join(root, '.githooks'));
  symlinkSync(
    join(root, 'scripts'),
    join(cwd, 'scripts'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  mkdirSync(join(cwd, 'src-server'));
  const write = (source: string) => writeFileSync(join(cwd, file), source);
  write(clean);
  git('add', file);
  const commit = () =>
    spawnSyncBounded(
      'git',
      ['commit', '-qm', 'test: check staged source'],
      options,
    );
  const initial = commit();
  expect(initial.status, initial.stderr).toBe(0);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const check = (...args: string[]) =>
    spawnSyncBounded(
      process.execPath,
      [join(root, 'scripts/implementation-check.mjs'), '--json', ...args],
      options,
    );
  return { cwd, git, write, commit, check, env };
}

it('refuses a staged cast even when the working file is clean', () => {
  const { write, git, commit, check } = fixture();
  write(unsafe);
  git('add', file);
  write(clean);
  const refused = commit();
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('FAIL as-unknown');
  expect(refused.stderr).toContain(file);
  const working = check();
  expect(working.status, working.stderr).toBe(0);
  write(clean + '\n');
  git('add', file);
  write(unsafe);
  const allowed = commit();
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(git('show', 'HEAD:' + file)).toBe(clean + '\n');
  const review = check();
  expect(review.status).toBe(1);
  expect(JSON.parse(review.stdout).summary.blocked).toBe(1);
}, 30000);

it('uses the selected Git index and routes the owning mutation without showing source', () => {
  const { cwd, env, git, check } = fixture();
  env.GIT_INDEX_FILE = join(cwd, '.git', 'alternate-index');
  git('read-tree', 'HEAD');
  mkdirSync(join(cwd, 'src-server/security'));
  const target = 'src-server/security/pairing-route-scopes.ts';
  writeFileSync(
    join(cwd, target),
    'logger.warn({password:"private-fixture-value"});',
  );
  const working = check();
  expect(working.status, working.stderr).toBe(0);
  expect(JSON.parse(working.stdout).findings).toEqual([
    { file: target, rule: 'sensitive-log', line: 1 },
  ]);
  expect(working.stdout).not.toContain('private-fixture-value');
  git('add', target);
  git('rm', file);
  const index = check('--staged');
  expect(index.status, index.stderr).toBe(0);
  const report = JSON.parse(index.stdout);
  expect(report.summary).toMatchObject({
    scope: 'index',
    files: 1,
    blocked: 0,
    review: 1,
  });
  expect(report.mutations).toContain('terminal-session-read-scope');
  delete env.GIT_INDEX_FILE;
  expect(JSON.parse(check('--staged').stdout).summary.files).toBe(0);
}, 30000);

it('reports malformed manifests without echoing their contents', () => {
  const { cwd, check } = fixture();
  writeFileSync(join(cwd, 'package.json'), '{"private-fixture-value":oops}');
  const result = check();
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('Invalid manifest');
  expect(result.stderr).not.toContain('private-fixture-value');
}, 30000);

const change = (file: string, after: string, before = '') => ({
  file,
  before,
  after,
});
it('distinguishes review prompts from blockers and ignores unchanged findings', () => {
  const body = '{ validate(); save(); notify(); return read(); }';
  const source = `
    try { perform(); } catch {}
    setInterval(sync,100);
    for (const id of ids) db.query(id);
    const forward = x => run(x);
    function first() ${body}
    function second() ${body}
    console.log(token);
    send(data as /* unsafe */ any);
  `;
  const pkg = JSON.stringify({
    dependencies: { one: '1' },
    scripts: { postinstall: 'private-fixture-value' },
  });
  const result = reviewChanges([
    change(file, source),
    change('package.json', pkg),
  ]);
  expect(result.filter((row) => row.blocking)).toEqual([
    expect.objectContaining({ rule: 'as-any' }),
  ]);
  expect(
    result
      .filter((row) => !row.blocking)
      .map((row) => row.rule)
      .sort(),
  ).toEqual([
    'dependency',
    'duplicate-body',
    'empty-catch',
    'forwarding-wrapper',
    'install-script',
    'loop-io',
    'sensitive-log',
    'unowned-interval',
  ]);
  expect(JSON.stringify(result)).not.toContain('private-fixture-value');
  expect(
    reviewChanges([
      change(file, '\n' + source, source),
      change('package.json', pkg, pkg),
    ]),
  ).toEqual([]);
  expect(
    reviewChanges([
      change(
        file,
        `
    try { perform(); } catch { /* optional */ }
    const timer = setInterval(sync,100);
    db.query(ids);
    const adapt = x => run(parse(x));
    logger.info(publicId);
    const description = "as any";
  `,
      ),
    ]),
  ).toEqual([]);
});

it('flags new static cycles while excluding inherited, deferred and type-only edges', () => {
  const first = "import './b.js'";
  const second = "export * from './c.js'";
  const cycle = "import './a.js'";
  const check = (after: string, before = '') =>
    reviewChanges([
      change('a.ts', first, first),
      change('b.ts', second, second),
      change('c.ts', after, before),
    ]);
  expect(check(cycle)).toEqual([
    { file: 'c.ts', rule: 'import-cycle', related: 'a.ts' },
  ]);
  expect(check(cycle, cycle)).toEqual([]);
  expect(
    check(
      "import type {A} from './a.js';export {type B} from './a.js';void import('./a.js')",
    ),
  ).toEqual([]);
});
