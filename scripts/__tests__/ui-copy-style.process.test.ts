import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import { sanitizedGitEnvironment } from '../lib/git-environment.mjs';

const makeTempDir = trackTempDirs();
const entry = resolve('scripts/ui-copy-style.mjs');

test('the CLI passes inherited and shrinking findings, refuses growth and new files, and rewrites with --update', () => {
  const cwd = makeTempDir('station-ui-copy-style-cli-');
  const env = sanitizedGitEnvironment();
  const git = spawnSyncBounded('git', ['init', '--quiet'], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
  });
  expect(git.error).toBeUndefined();
  expect(git.status, git.stderr).toBe(0);
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'src-ui/src/views'), { recursive: true });
  mkdirSync(join(cwd, 'src-ui/src/components/status'), { recursive: true });
  const baseline = join(cwd, 'scripts/ui-copy-style-baseline.json');
  const view = join(cwd, 'src-ui/src/views/Sync.tsx');
  const run = (...args: string[]) =>
    spawnSyncBounded(process.execPath, [entry, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    });
  writeFileSync(
    view,
    'export const V = () => <p>Station reconciled the run. Loading...</p>; export const Control = () => <><span>running</span><button>Done</button></>;',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/views/EngineHealth.tsx'),
    'export const Health = () => <span>Needs attention</span>;',
  );
  // The test file is excluded even though it holds the same copy.
  writeFileSync(
    join(cwd, 'src-ui/src/views/Sync.test.tsx'),
    'const f = <p>Station reconciled the authority — again!</p>;',
  );
  writeFileSync(
    baseline,
    JSON.stringify({
      version: 1,
      files: {
        'src-ui/src/views/Sync.tsx': {
          'jargon:reconcile': 2,
          'ascii-ellipsis': 1,
        },
      },
    }),
  );

  const inherited = run();
  expect(inherited.error).toBeUndefined();
  expect(inherited.status, inherited.stderr).toBe(0);
  expect(inherited.stdout).toContain('0 new');
  // One reconcile finding against a baseline of two is shrinkage.
  expect(inherited.stdout).toContain('below the baseline');
  expect(inherited.stdout).toContain('--update');

  // The injected violation: visible copy gains a jargon word and an em-dash
  // aside, and a new file gains an issue reference.
  writeFileSync(
    view,
    'export const V = () => <p>Station reconciled the authority — again. Loading...</p>;',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/components/status/New.tsx'),
    'export const N = () => <><Row description="Fixed in station#1234." /><span aria-label="Stopped" /></>;',
  );
  const grown = run();
  expect(grown.error).toBeUndefined();
  expect(grown.status, grown.stdout).toBe(1);
  for (const expected of [
    'src-ui/src/views/Sync.tsx: jargon:authority (+1)',
    'src-ui/src/views/Sync.tsx: em-dash (+1)',
    'src-ui/src/components/status/New.tsx: issue-ref (+1)',
    'src-ui/src/components/status/New.tsx: retired-work-status (+1)',
    '"Station reconciled the authority — again. Loading..."',
    'do not widen the baseline. See docs/guides/ui-copy.md.',
  ]) {
    expect(grown.stderr).toContain(expected);
  }
  expect(grown.stderr).not.toContain('jargon:reconcile');
  expect(grown.stderr).not.toContain('Sync.test.tsx');

  // A rewrite may tighten a baseline but not quietly accept new findings.
  const refused = run('--update');
  expect(refused.status, refused.stdout).toBe(1);
  expect(refused.stderr).toContain('Refusing to write a baseline that grows');
  expect(refused.stderr).toContain(
    'src-ui/src/components/status/New.tsx: issue-ref (+1)',
  );
  expect(
    JSON.parse(readFileSync(baseline, 'utf8')).files[
      'src-ui/src/components/status/New.tsx'
    ],
  ).toBeUndefined();

  const updated = run('--update', '--allow-growth');
  expect(updated.status, updated.stderr).toBe(0);
  expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual({
    version: 1,
    files: {
      'src-ui/src/components/status/New.tsx': {
        'issue-ref': 1,
        'retired-work-status': 1,
      },
      'src-ui/src/views/Sync.tsx': {
        'ascii-ellipsis': 1,
        'em-dash': 1,
        'jargon:authority': 1,
        'jargon:reconcile': 1,
      },
    },
  });
  expect(run().status).toBe(0);

  writeFileSync(baseline, JSON.stringify({ version: 1, files: null }));
  const malformed = run();
  expect(malformed.status).toBe(1);
  expect(malformed.stderr).toContain(
    'UI copy style inventory must be an object',
  );

  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(
    view,
    'export const V = () => <button title="Agent & model" />;',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/components/status/New.tsx'),
    'export {};',
  );
  expect(run().status).toBe(0);

  const hook = 'src-ui/src/hooks/useAgentModelLabel.ts';
  mkdirSync(join(cwd, 'src-ui/src/hooks'));
  for (const [file, source, phrase, replacement] of [
    [
      hook,
      'export const CURRENT_AGENT_LABEL = "Current Agent";',
      'Current Agent',
      'Agent & model',
    ],
    [
      'src-ui/src/views/Sync.tsx',
      'export const V = () => <button title="Engine & model" />;',
      'Engine & model',
      'Agent & model',
    ],
    [
      'src-ui/src/views/Sync.test.tsx',
      'const label = "Run setup";',
      'Run setup',
      'Run settings',
    ],
  ]) {
    const target = join(cwd, file);
    writeFileSync(target, source);
    const retired = run('--update', '--allow-growth');
    expect(retired.status, retired.stdout).toBe(1);
    expect(retired.stderr).toContain(
      `${file}: retired agent and model copy "${phrase}". Use "${replacement}".`,
    );
    writeFileSync(target, 'export {};');
  }
  const deleted = 'src-ui/src/views/Deleted.tsx';
  writeFileSync(join(cwd, deleted), 'const label = "Current Agent";');
  expect(
    spawnSyncBounded('git', ['add', deleted], { cwd, env, windowsHide: true })
      .status,
  ).toBe(0);
  unlinkSync(join(cwd, deleted));
  writeFileSync(view, '// Falls back to the current agent.\nexport {};');
  const afterDeletion = run();
  expect(afterDeletion.status, afterDeletion.stderr).toBe(0);
}, 60_000);

test('the CLI ratchets title case in JSX and labels while accepting sentence case and product names', () => {
  const cwd = makeTempDir('station-ui-title-case-');
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'src-ui/src'), { recursive: true });
  const env = sanitizedGitEnvironment();
  const git = spawnSyncBounded('git', ['init', '--quiet'], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  expect(git.status, git.stderr).toBe(0);
  const baseline = join(cwd, 'scripts/ui-copy-style-baseline.json');
  const file = 'src-ui/src/View.tsx';
  const write = (source: string) => writeFileSync(join(cwd, file), source);
  const run = (...args: string[]) =>
    spawnSyncBounded(process.execPath, [entry, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15_000,
    });
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  write(
    'const title = "Chat settings"; const view = <p>Connect to Claude Code or GitHub. Open Task. Choose a Project. Do Not Track. Chat inventory. Ask a Viewer. Ask a Contributor. Ask an Admin. Ask an Owner. Manage Viewers. Manage Contributors. Manage Admins. Manage Owners. Wi-Fi. Live Activities. Visual Studio. Google Drive. Press Enter to send. Press Esc to close. Shift+Return adds a line. Ctrl/Cmd+Return sends. Search Tasks. Recent Tasks. All Projects. Shared Projects. No Kontour destination is configured.</p>;',
  );
  const packages = ['basis-pane', 'board-pane', 'connect', 'sdk'];
  for (const name of packages) {
    mkdirSync(join(cwd, 'packages', name, 'src'), { recursive: true });
    writeFileSync(
      join(cwd, 'packages', name, 'src/View.tsx'),
      '<button>Chat Settings</button>',
    );
  }
  const packageGrowth = run();
  expect(packageGrowth.status, packageGrowth.stderr).toBe(1);
  for (const name of packages) {
    expect(packageGrowth.stderr).toContain(
      `packages/${name}/src/View.tsx: title-case (+1)`,
    );
    unlinkSync(join(cwd, 'packages', name, 'src/View.tsx'));
  }
  const clean = run();
  expect(clean.status, clean.stderr).toBe(0);

  write(
    'const title = "Chat Settings"; const view = <><p>Open Project Settings</p><p>macOS Settings</p><p>Claude Code Settings</p></>;',
  );
  const growth = run('--update');
  expect(growth.status, growth.stderr).toBe(1);
  expect(growth.stderr).toContain(`${file}: title-case (+4)`);
  const blocked = run();
  expect(blocked.status, blocked.stderr).toBe(1);
  expect(blocked.stderr).toContain('"Chat Settings"');
  expect(blocked.stderr).toContain('"Open Project Settings"');
  expect(blocked.stderr).toContain('"macOS Settings"');
  expect(blocked.stderr).toContain('"Claude Code Settings"');

  const ordinaryWords = [
    'Session History',
    'Close Chat inventory',
    'Loading Chat inventory',
    'Workspace Pane',
    'Basis App',
    'Model Provider',
    'Whole Session',
    'Per-Model Breakdown',
    'Default Model:',
    'Choose a Model to continue.',
  ];
  write(`<>${ordinaryWords.map((label) => `<p>${label}</p>`).join('')}</>`);
  const genericLabels = run();
  expect(genericLabels.status, genericLabels.stderr).toBe(1);
  expect(genericLabels.stderr).toContain(
    `${file}: title-case (+${ordinaryWords.length})`,
  );
  for (const label of ordinaryWords)
    expect(genericLabels.stderr).toContain(`"${label}"`);
  write(
    '<><p>Chat Settings</p><p>Open Project Settings</p><p>macOS Settings</p><p>Claude Code Settings</p></>',
  );

  writeFileSync(
    baseline,
    JSON.stringify({ version: 1, files: { [file]: { 'title-case': 4 } } }),
  );
  expect(run().status).toBe(0);
  write(
    'const title = "Chat settings"; const view = <p>Open project settings</p>;',
  );
  const shrunk = run('--update');
  expect(shrunk.status, shrunk.stderr).toBe(0);
  expect(JSON.parse(readFileSync(baseline, 'utf8')).files).toEqual({});
});
