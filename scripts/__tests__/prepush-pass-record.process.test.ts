import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { sanitizedGitEnvironment } from '../lib/git-environment.mjs';
import {
  resolveVerifiedChecksForPush,
  VERITAS_RECEIPT_FILE,
  VERITAS_RECEIPT_MAX_AGE_MS,
  writeVerifiedShaReceipt,
} from '../lib/local-verified-sha.mjs';
import {
  isSshRemote,
  PASS_RECORD_MAX_AGE_MS,
  recordPush,
  SSH_IDLE_WARNING_SECONDS,
} from '../lib/prepush-pass-record.mjs';
import { spawnSync } from './helpers/test-process.js';

/**
 * #6676. The real pre-push hook, run by a real `git push` over an SSH remote
 * address. `ssh` is a stand-in that runs the remote command locally and, like
 * GitHub, closes a session whose client has sent nothing for a while (GitHub:
 * 361 s measured on 2026-12-18; here the limit is set per push). The hook's
 * pass-record steps and the pure-merge and main-conflict steps are the real
 * scripts; the checks are recorders, and one of them can be told to take
 * time, the way a check queued for the heavy-check slot does.
 *
 * Each case asserts on which checks ran AND on whether the remote ref moved.
 */

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const makeTempDir = trackTempDirs();

const REAL_SCRIPTS = ['prepush-pure-merge.mjs', 'prepush-main-conflict.mjs'];
const SLOW_GATE = 'scripts/check-prepush-static-gates.mjs';
const RECORDED_GATES = [
  'scripts/check-prepush-push-range.mjs',
  'scripts/check-prepush-docs-freshness.mjs',
  'scripts/check-prepush-orchestration-transfer.mjs',
  SLOW_GATE,
  'scripts/check-prepush-sdk-barrel.mjs',
];
const EVERY_CHECK = [
  'lint:check',
  'proof:repo-governance',
  ...RECORDED_GATES,
  'scripts/commit-message-gate.mjs',
];

interface PushOptions {
  refspec?: string;
  dryRun?: boolean;
  /** How long the stand-in remote tolerates a client that sends nothing. */
  idleLimitMs?: number;
  allowedSignal?: 'SIGPIPE';
  env?: Record<string, string>;
}

function fixture() {
  const root = realpathSync(makeTempDir('station-prepush-pass-'));
  const remote = join(root, 'remote.git');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  const report = join(root, 'gates.log');
  const env: NodeJS.ProcessEnv = {
    ...sanitizedGitEnvironment(process.env),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    STATION_HEAVY_CHECK_SLOT_DIR: join(root, 'heavy-check-slots'),
    FAKE_SSH_IDLE_MS: '60000',
  };
  for (const key of [
    'CI',
    'GITHUB_ACTIONS',
    'GIT_SSH',
    'GIT_SSH_COMMAND',
    'STATION_BASE_REF',
    'STATION_HEAVY_CHECK_SLOT_HELD',
  ])
    delete env[key];
  const git = (args: string[]) => {
    const result = spawnSync(
      'git',
      ['-c', 'core.hooksPath=/dev/null', ...args],
      { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 },
    );
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const commit = (path: string, text: string, message: string) => {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
    git(['add', '-A']);
    git(['commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']);
  };

  mkdirSync(bin);
  // `ssh [options] <host> <command>`: run the command here, and hang up on a
  // client that has sent nothing for FAKE_SSH_IDLE_MS. A pushing git sends
  // nothing until its pre-push hook has exited.
  writeFileSync(
    join(bin, 'ssh'),
    `#!${process.execPath}
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
if (args.includes('-G')) process.exit(0);
const command = args.at(-1).replace(/^git-(receive|upload)-pack /, 'git $1-pack ');
const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'inherit'] });
const idle = setTimeout(() => {
  process.stderr.write('Connection to fixture.invalid closed by remote host.\\n');
  child.kill('SIGKILL');
  process.exit(255);
}, Number(process.env.FAKE_SSH_IDLE_MS));
child.stdin.on('error', () => {});
process.stdin.on('data', (chunk) => {
  clearTimeout(idle);
  child.stdin.write(chunk);
});
process.stdin.on('end', () => {
  clearTimeout(idle);
  child.stdin.end();
});
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.on('close', (code) => process.exit(code ?? 1));
`,
    { mode: 0o755 },
  );
  const record = `require('node:fs').appendFileSync(${JSON.stringify(report)}, gate + '\\n');`;
  writeFileSync(
    join(bin, 'npm'),
    `#!${process.execPath}\nconst gate = process.argv.at(-1);\n${record}\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, 'node'),
    `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'scripts/commit-message-gate.mjs') {
  const gate = args[0];
  ${record}
  require('node:fs').readFileSync(0);
} else {
  const result = spawnSync(${JSON.stringify(process.execPath)}, args, { stdio: 'inherit', env: process.env, windowsHide: true });
  if (result.signal) process.kill(process.pid, result.signal);
  process.exit(result.status ?? 1);
}
`,
    { mode: 0o755 },
  );

  spawnSync('git', ['init', '--bare', '-q', '-b', 'main', remote], {
    env,
    windowsHide: true,
  });
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main']);
  git(['remote', 'add', 'origin', `ssh://git@fixture.invalid${remote}`]);

  // The hook and the scripts it runs, untracked and ignored so they are
  // never part of a pushed range and never make the working tree dirty.
  mkdirSync(join(repo, '.githooks'));
  writeFileSync(
    join(repo, '.githooks', 'pre-push'),
    readFileSync(join(REPO_ROOT, '.githooks/pre-push')),
    { mode: 0o755 },
  );
  cpSync(join(REPO_ROOT, 'scripts/lib'), join(repo, 'scripts/lib'), {
    recursive: true,
  });
  for (const script of REAL_SCRIPTS)
    writeFileSync(
      join(repo, 'scripts', script),
      readFileSync(join(REPO_ROOT, 'scripts', script)),
    );
  for (const shared of [
    'packages/shared/src/process-identity.mjs',
    'packages/shared/src/windows-system-utility.mjs',
  ]) {
    mkdirSync(join(repo, shared, '..'), { recursive: true });
    writeFileSync(join(repo, shared), readFileSync(join(REPO_ROOT, shared)));
  }
  // Recorders. The slow one stands for a check that queued for the
  // heavy-check slot, and can also refuse, or change the checkout under the
  // hook.
  for (const gate of RECORDED_GATES)
    writeFileSync(
      join(repo, gate),
      `import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
${/push-range|docs-freshness/.test(gate) ? 'readFileSync(0);' : ''}
appendFileSync(${JSON.stringify(report)}, ${JSON.stringify(`${gate}\n`)});
if (${JSON.stringify(gate === SLOW_GATE)}) {
  const ms = Number(process.env.FIXTURE_SLOW_GATE_MS ?? 0);
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  if (process.env.FIXTURE_GATE_MOVES_BASE)
    execFileSync('git', ['update-ref', 'refs/remotes/origin/main', process.env.FIXTURE_GATE_MOVES_BASE], { windowsHide: true });
  if (process.env.FIXTURE_GATE_REFUSES) process.exit(40);
}
`,
    );
  writeFileSync(
    join(repo, '.git', 'info', 'exclude'),
    ['.githooks/', '/scripts/', '/packages/'].join('\n'),
  );

  commit('README.md', 'fixture\n', 'chore: root');
  git(['push', '-q', 'origin', 'main']);
  git(['fetch', '-q', 'origin']);
  git(['checkout', '-q', '-b', 'feat']);

  const push = ({
    refspec = 'feat',
    dryRun = false,
    idleLimitMs = 60_000,
    allowedSignal,
    env: extraEnv = {},
  }: PushOptions = {}) => {
    writeFileSync(report, '');
    const result = spawnSync(
      'git',
      [
        '-c',
        'core.hooksPath=.githooks',
        'push',
        ...(dryRun ? ['--dry-run'] : []),
        'origin',
        refspec,
      ],
      {
        cwd: repo,
        env: { ...env, FAKE_SSH_IDLE_MS: String(idleLimitMs), ...extraEnv },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 90_000,
      },
      allowedSignal,
    );
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
      gates: readFileSync(report, 'utf8').trim().split('\n').filter(Boolean),
    };
  };
  const remoteHas = (branch: string) =>
    spawnSync(
      'git',
      ['--git-dir', remote, 'rev-parse', '--verify', `refs/heads/${branch}`],
      { env, encoding: 'utf8', windowsHide: true },
    ).stdout.trim();
  // The hook's own two steps, run where the hook runs them, for a push whose
  // elapsed time the test chooses.
  const passRecordStep = (args: string[], refLines: string) =>
    spawnSync(
      process.execPath,
      ['scripts/lib/prepush-pass-record.mjs', ...args],
      { cwd: repo, env, input: refLines, encoding: 'utf8', windowsHide: true },
    );
  const recordPath = () =>
    resolve(
      repo,
      git(['rev-parse', '--git-path', 'station-prepush-pass.json']),
    );
  return {
    repo,
    git,
    commit,
    push,
    remoteHas,
    recordPath,
    passRecordStep,
  };
}

const TIMEOUT = 180_000;
const REUSED = 'these exact refs passed every check';
const RECORDED = 'and are recorded for these exact refs';

describe.skipIf(process.platform === 'win32')(
  'pre-push pass record (#6676)',
  () => {
    it(
      'lands a push the remote dropped while its checks waited, without repeating them',
      () => {
        const f = fixture();
        const head = f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');

        // The checks outlast the remote's patience: they pass, and git then
        // finds the connection gone. Writing to the closed pipe can kill
        // this push with SIGPIPE before Git reports a nonzero exit code.
        const dropped = f.push({
          idleLimitMs: 1_000,
          allowedSignal: 'SIGPIPE',
          env: { FIXTURE_SLOW_GATE_MS: '3000' },
        });
        expect(dropped.gates).toEqual(EVERY_CHECK);
        expect(dropped.output).toContain(
          'Connection to fixture.invalid closed by remote host.',
        );
        expect(dropped.status).not.toBe(0);
        expect(f.remoteHas('feat')).toBe('');
        // The hook reports its own elapsed time, the slow check included.
        const passed =
          /\[station pre-push\] checks passed in (\d+)s and are recorded for these exact refs: pushing them again from this unchanged checkout does not repeat the checks\./.exec(
            dropped.output,
          );
        expect(passed, dropped.output).not.toBeNull();
        expect(Number(passed?.[1])).toBeGreaterThanOrEqual(3);

        // The same push again. Were the checks repeated, the slow one would
        // outlast this remote too and the push would be dropped again.
        const retried = f.push({
          idleLimitMs: 15_000,
          env: { FIXTURE_SLOW_GATE_MS: '25000' },
        });
        expect(retried.output).toContain(REUSED);
        expect(retried.gates).toEqual([]);
        expect(retried.status, retried.output).toBe(0);
        expect(f.remoteHas('feat')).toBe(head);
      },
      TIMEOUT,
    );

    it(
      'runs the checks on a dry run, and the real push that follows reuses that pass',
      () => {
        const f = fixture();
        const head = f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');

        const rehearsal = f.push({ dryRun: true });
        expect(rehearsal.status, rehearsal.output).toBe(0);
        expect(rehearsal.gates).toEqual(EVERY_CHECK);
        expect(rehearsal.output).toContain(RECORDED);
        expect(f.remoteHas('feat')).toBe('');

        const real = f.push();
        expect(real.status, real.output).toBe(0);
        expect(real.gates).toEqual([]);
        expect(f.remoteHas('feat')).toBe(head);

        // Landing moved the remote ref, so the record is for a push that can
        // no longer be made: the next commit is checked in full.
        const next = f.commit('src/b.ts', 'export const b = 2;\n', 'feat: b');
        const second = f.push();
        expect(second.gates).toEqual(EVERY_CHECK);
        expect(second.output).not.toContain(REUSED);
        expect(f.remoteHas('feat')).toBe(next);
      },
      TIMEOUT,
    );

    it(
      'repeats every check when the commit, the working tree, the destination or the base differs',
      () => {
        const f = fixture();
        f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');
        const rehearse = (refspec = 'feat') =>
          f.push({ dryRun: true, refspec });
        expect(rehearse().gates).toEqual(EVERY_CHECK);
        expect(rehearse().gates).toEqual([]);

        // An untracked file: HEAD no longer names everything a check reads.
        writeFileSync(join(f.repo, 'scratch.txt'), 'not committed\n');
        const dirty = rehearse();
        expect(dirty.gates).toEqual(EVERY_CHECK);
        expect(dirty.output).toMatch(
          /checks passed in \d+s\. Not recorded: the working tree has uncommitted or untracked changes, so pushing again repeats every check\./,
        );
        expect(rehearse().gates).toEqual(EVERY_CHECK);
        // Removing it restores the recorded state; the dirty runs did not
        // replace or poison the record.
        rmSync(join(f.repo, 'scratch.txt'));
        expect(rehearse().gates).toEqual([]);

        // A modified tracked file.
        writeFileSync(join(f.repo, 'src/a.ts'), 'export const a = 2;\n');
        expect(rehearse().gates).toEqual(EVERY_CHECK);
        f.git(['checkout', '-q', '--', 'src/a.ts']);
        expect(rehearse().gates).toEqual([]);

        // The same commit to another remote branch.
        expect(rehearse('feat:refs/heads/other').gates).toEqual(EVERY_CHECK);
        expect(rehearse('feat:refs/heads/other').gates).toEqual([]);

        // The base the scoped checks compare against moved.
        f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
        expect(rehearse('feat:refs/heads/other').gates).toEqual(EVERY_CHECK);
        expect(rehearse('feat:refs/heads/other').gates).toEqual([]);

        // A new commit.
        f.commit('src/b.ts', 'export const b = 2;\n', 'feat: b');
        expect(rehearse('feat:refs/heads/other').gates).toEqual(EVERY_CHECK);
      },
      TIMEOUT,
    );

    it(
      'leaves no record for a refused push, or for a checkout that changed while the checks ran',
      () => {
        const f = fixture();
        f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');

        const refused = f.push({ env: { FIXTURE_GATE_REFUSES: '1' } });
        expect(refused.status).not.toBe(0);
        expect(refused.output).not.toContain('checks passed');
        expect(f.remoteHas('feat')).toBe('');
        // The checks after the refusing one never ran, and nothing was
        // recorded: the retry is checked from the start and refused again.
        const again = f.push({ env: { FIXTURE_GATE_REFUSES: '1' } });
        expect(again.gates).toEqual(refused.gates);
        expect(again.gates).toContain(SLOW_GATE);
        expect(again.status).not.toBe(0);
        expect(f.remoteHas('feat')).toBe('');

        // The base ref moves under the running hook: what passed was neither
        // the state at the start nor the state at the end.
        const moved = f.push({
          dryRun: true,
          env: { FIXTURE_GATE_MOVES_BASE: f.git(['rev-parse', 'HEAD']) },
        });
        expect(moved.status, moved.output).toBe(0);
        expect(moved.output).toMatch(
          /checks passed in \d+s\. Not recorded: HEAD, the working tree or the base ref changed while the checks ran, so pushing again repeats every check\./,
        );
        expect(f.push({ dryRun: true }).gates).toEqual(EVERY_CHECK);
      },
      TIMEOUT,
    );

    it(
      'ignores a record that is too old, dated in the future, for another push, or unreadable',
      () => {
        const f = fixture();
        f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');
        const rehearse = () => f.push({ dryRun: true });
        expect(rehearse().gates).toEqual(EVERY_CHECK);
        const path = f.recordPath();
        const fresh = JSON.parse(readFileSync(path, 'utf8'));
        const rewrite = (record: unknown) =>
          writeFileSync(
            path,
            typeof record === 'string' ? record : JSON.stringify(record),
          );

        // Control: rewriting the record as it was is still a reuse.
        rewrite(fresh);
        expect(rehearse().gates).toEqual([]);

        for (const stale of [
          { ...fresh, recordedAt: fresh.recordedAt - PASS_RECORD_MAX_AGE_MS },
          { ...fresh, recordedAt: fresh.recordedAt + PASS_RECORD_MAX_AGE_MS },
          { ...fresh, recordedAt: String(fresh.recordedAt) },
          {
            ...fresh,
            key: fresh.key.replace(/^./, (c: string) =>
              c === '0' ? '1' : '0',
            ),
          },
          { ...fresh, version: fresh.version + 1 },
          '{ not json',
        ]) {
          rewrite(stale);
          const run = rehearse();
          expect(run.gates, JSON.stringify(stale)).toEqual(EVERY_CHECK);
          expect(run.output).not.toContain(REUSED);
        }
      },
      TIMEOUT,
    );
  },
);

describe.skipIf(process.platform === 'win32')(
  'what the hook says after a pass (#6676)',
  () => {
    const ZERO = '0'.repeat(40);
    const SLOW = String(SSH_IDLE_WARNING_SECONDS + 160);
    const DROP_WARNING =
      "checks passed in 7m 40s and are recorded for these exact refs. That is long enough for the remote to have closed this push's idle SSH connection (GitHub does after about 6 minutes): if git reports that next, push again and the checks are not repeated.";

    it(
      'warns that a long wait on an SSH remote has probably cost the connection, and only then',
      () => {
        const f = fixture();
        const head = f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');
        const refLines = `refs/heads/feat ${head} refs/heads/feat ${ZERO}\n`;
        const run = (seconds: string, url: string) => {
          const begin = f.passRecordStep(['--begin', 'origin', url], refLines);
          expect(begin.status, begin.stderr).toBe(0);
          const key = begin.stdout.trim();
          expect(key).toMatch(/^[0-9a-f]{64}$/);
          const record = f.passRecordStep(
            ['--record', key, seconds, 'origin', url],
            refLines,
          );
          expect(record.status, record.stderr).toBe(0);
          rmSync(f.recordPath());
          return record.stdout.trim();
        };
        const ssh = 'git@github.com:kontourai/station.git';
        expect(run(SLOW, ssh)).toBe(`[station pre-push] ${DROP_WARNING}`);
        const short =
          'and are recorded for these exact refs: pushing them again from this unchanged checkout does not repeat the checks.';
        expect(run(String(SSH_IDLE_WARNING_SECONDS - 1), ssh)).toBe(
          `[station pre-push] checks passed in 4m 59s ${short}`,
        );
        // HTTPS has no session held open under the hook.
        expect(run(SLOW, 'https://github.com/kontourai/station.git')).toBe(
          `[station pre-push] checks passed in 7m 40s ${short}`,
        );
      },
      TIMEOUT,
    );

    it('says so, and writes nothing, when the pass cannot be recorded', () => {
      const written: string[] = [];
      const git = (args: string[]) => {
        if (args[0] === 'status') return null;
        if (args.includes('--git-path')) {
          written.push(args.join(' '));
          return null;
        }
        return `${'a'.repeat(40)}\n`;
      };
      expect(
        recordPush(
          {
            key: 'k',
            elapsedSeconds: 5,
            remoteName: 'origin',
            remoteUrl: 'git@github.com:kontourai/station.git',
            refLines: [`refs/heads/x ${'a'.repeat(40)} refs/heads/x ${ZERO}`],
          },
          { git },
        ),
      ).toBe(
        "[station pre-push] checks passed in 5s. Not recorded: git could not report this checkout's state, so pushing again repeats every check.",
      );
      expect(written).toEqual([]);
    });
  },
);

describe('which remote addresses are SSH', () => {
  it.each([
    'git@github.com:kontourai/station.git',
    'ssh://git@github.com/kontourai/station.git',
    'ssh://git@github.com:22/kontourai/station.git',
    'git+ssh://git@example.invalid/x.git',
    'example.invalid:x.git',
  ])('%s is', (url) => {
    expect(isSshRemote(url)).toBe(true);
  });

  it.each([
    'https://github.com/kontourai/station.git',
    'file:///srv/git/station.git',
    '/srv/git/station.git',
    '../station.git',
    './a:b/station.git',
    'C:/git/station.git',
    'C:\\git\\station.git',
    '',
  ])('%s is not', (url) => {
    expect(isSshRemote(url)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')(
  'exact-SHA Veritas readiness receipt sharing in pre-push',
  () => {
    const NON_VERITAS_GATES = [
      'scripts/check-prepush-push-range.mjs',
      'scripts/check-prepush-orchestration-transfer.mjs',
      SLOW_GATE,
      'scripts/check-prepush-sdk-barrel.mjs',
      'scripts/commit-message-gate.mjs',
    ];

    it(
      'skips duplicate Veritas-proved checks on matching clean HEAD and fails closed on every mismatch',
      () => {
        const f = fixture();
        const head = f.commit('src/a.ts', 'export const a = 1;\n', 'feat: a');
        const receiptPath = resolve(
          f.repo,
          f.git(['rev-parse', '--git-dir']),
          VERITAS_RECEIPT_FILE,
        );

        const wrote = writeVerifiedShaReceipt({
          cwd: f.repo,
          checks: [
            'lint:check',
            'proof:repo-governance',
            'docs:freshness:check',
          ],
        });
        expect(wrote.written).toBe(true);

        // Matching exact HEAD, tree, base, and clean working tree -> reuses receipt.
        const reused = f.push({ dryRun: true });
        expect(reused.status, reused.output).toBe(0);
        expect(reused.output).toContain(
          `[pre-push] reusing verified Veritas receipt for ${head.slice(0, 12)}`,
        );
        expect(reused.gates).toEqual(NON_VERITAS_GATES);
        rmSync(f.recordPath(), { force: true });

        // Escape hatch: STATION_PREPUSH_NO_REUSE=1 runs the full hook.
        const noReuse = f.push({
          dryRun: true,
          env: { STATION_PREPUSH_NO_REUSE: '1' },
        });
        expect(noReuse.status, noReuse.output).toBe(0);
        expect(noReuse.gates).toEqual(EVERY_CHECK);
        expect(noReuse.output).not.toContain(
          'reusing verified Veritas receipt',
        );
        rmSync(f.recordPath(), { force: true });

        // Advisory docs freshness mode never skips docs:freshness:check.
        const advisory = f.push({
          dryRun: true,
          env: { STATION_DOCS_FRESHNESS: 'advisory' },
        });
        expect(advisory.status, advisory.output).toBe(0);
        expect(advisory.gates).toContain(
          'scripts/check-prepush-docs-freshness.mjs',
        );
        expect(advisory.gates).not.toContain('lint:check');
        rmSync(f.recordPath(), { force: true });

        // Dirty tracked file -> fails closed (full hook).
        writeFileSync(join(f.repo, 'src/a.ts'), 'export const a = 2;\n');
        expect(f.push({ dryRun: true }).gates).toEqual(EVERY_CHECK);
        f.git(['checkout', '-q', '--', 'src/a.ts']);

        // Untracked file -> fails closed (full hook).
        writeFileSync(join(f.repo, 'untracked.txt'), 'dirty\n');
        expect(f.push({ dryRun: true }).gates).toEqual(EVERY_CHECK);
        rmSync(join(f.repo, 'untracked.txt'));

        // Corrupt, stale, future, or mismatched receipts -> fail closed.
        const fresh = JSON.parse(readFileSync(receiptPath, 'utf8'));
        for (const bad of [
          {
            ...fresh,
            verifiedAt: fresh.verifiedAt - VERITAS_RECEIPT_MAX_AGE_MS,
          },
          {
            ...fresh,
            verifiedAt: fresh.verifiedAt + VERITAS_RECEIPT_MAX_AGE_MS,
          },
          { ...fresh, treeSha: '0'.repeat(40) },
          { ...fresh, baseSha: '0'.repeat(40) },
          { ...fresh, version: fresh.version + 1 },
          '{ bad json',
        ]) {
          writeFileSync(
            receiptPath,
            typeof bad === 'string' ? bad : JSON.stringify(bad),
          );
          const run = f.push({ dryRun: true });
          expect(run.gates, JSON.stringify(bad)).toEqual(EVERY_CHECK);
          rmSync(f.recordPath(), { force: true });
        }

        // Restoring receipt then pushing a non-HEAD commit fails closed.
        writeFileSync(receiptPath, JSON.stringify(fresh));
        const headTwo = f.commit(
          'src/b.ts',
          'export const b = 2;\n',
          'feat: b',
        );
        // Receipt is for `head`, not `headTwo`.
        expect(f.push({ dryRun: true }).gates).toEqual(EVERY_CHECK);
        rmSync(f.recordPath(), { force: true });

        // Receipt for `headTwo`, pushing `head` (non-HEAD) -> fails closed.
        expect(
          writeVerifiedShaReceipt({
            cwd: f.repo,
            checks: ['lint:check', 'proof:repo-governance'],
          }).written,
        ).toBe(true);
        const nonHead = resolveVerifiedChecksForPush({
          cwd: f.repo,
          refLines: [
            `refs/heads/other ${head} refs/heads/other ${'0'.repeat(40)}`,
          ],
          checkVeritasArtifact: false,
        });
        expect(nonHead.reuse).toBe(false);
        expect(nonHead.checks).toEqual([]);
        expect(headTwo).not.toBe(head);
      },
      TIMEOUT,
    );

    it(
      'combines clean-tree check confirmations with a passing Veritas evidence artifact and rejects tampered file hashes',
      () => {
        const f = fixture();
        const fileContent = 'export const a = 1;\n';
        f.commit('src/a.ts', fileContent, 'feat: a');
        // Simulate clean-tree check confirmations written by proof-family-lane
        // and docs-truth-gate during `npx --no @kontourai/veritas readiness`.
        expect(
          writeVerifiedShaReceipt({
            cwd: f.repo,
            checks: ['proof:repo-governance', 'docs:freshness:check'],
          }).written,
        ).toBe(true);

        const evidenceDir = join(f.repo, '.kontourai', 'veritas', 'evidence');
        mkdirSync(evidenceDir, { recursive: true });
        writeFileSync(
          join(f.repo, '.git', 'info', 'exclude'),
          ['.githooks/', '/scripts/', '/packages/', '/.kontourai/'].join('\n'),
        );
        const artifactPath = join(evidenceDir, 'veritas-latest.json');
        const sha256 = createHash('sha256').update(fileContent).digest('hex');
        const baseArtifact = {
          timestamp: new Date().toISOString(),
          source_kind: 'branch-diff',
          baseline_ci_fast_passed: true,
          selected_evidence_checks: [
            { id: 'style-standard', passed: true },
            { id: 'repo-governance', passed: true },
            { id: 'documentation-truth', passed: true },
            { id: 'component-style-hygiene', passed: true },
          ],
          policy_results: [{ enforcement: 'deny', passed: true }],
          integrity: {
            fileRefs: [{ path: 'src/a.ts', hash: `sha256:${sha256}` }],
          },
        };
        writeFileSync(artifactPath, JSON.stringify(baseArtifact, null, 2));

        const matched = resolveVerifiedChecksForPush({ cwd: f.repo });
        expect(matched.reuse).toBe(true);
        expect(matched.checks).toEqual(
          expect.arrayContaining([
            'lint:check',
            'proof:repo-governance',
            'docs:freshness:check',
            'component-style-hygiene',
          ]),
        );

        // Tampered file hash -> artifact is rejected, so `lint:check` is NOT reused.
        writeFileSync(
          artifactPath,
          JSON.stringify({
            ...baseArtifact,
            integrity: {
              fileRefs: [
                { path: 'src/a.ts', hash: `sha256:${'f'.repeat(64)}` },
              ],
            },
          }),
        );
        const tampered = resolveVerifiedChecksForPush({ cwd: f.repo });
        expect(tampered.checks).not.toContain('lint:check');

        // Failing required evidence -> artifact is rejected.
        writeFileSync(
          artifactPath,
          JSON.stringify({
            ...baseArtifact,
            baseline_ci_fast_passed: false,
          }),
        );
        const failed = resolveVerifiedChecksForPush({ cwd: f.repo });
        expect(failed.checks).not.toContain('lint:check');
      },
      TIMEOUT,
    );
  },
);
