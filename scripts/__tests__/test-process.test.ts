import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  execFileSync,
  spawnSync,
  testProcessLimit,
  waitForTestChild,
} from './helpers/test-process.js';

const tempDir = trackTempDirs();
const timeout = 1_500;

function stubbornChild() {
  const dir = tempDir('stubborn-child-');
  const marker = join(dir, 'state');
  const script = join(dir, 'stubborn.cjs');
  // Self-expire if the timeout regresses, so the proof cannot hang the suite.
  writeFileSync(
    script,
    `
    const mark = state => require('node:fs').writeFileSync(process.argv[2], state);
    process.on('SIGTERM', () => {});
    mark('ready');
    setTimeout(() => mark('survived'), 4000);
  `,
  );
  return { args: [script, marker], state: () => readFileSync(marker, 'utf8') };
}

test.each(['spawnSync', 'execFileSync'])(
  '%s stops a command that ignores SIGTERM and names it',
  (api) => {
    const { args, state } = stubbornChild();
    const run = () =>
      api === 'spawnSync'
        ? spawnSync(process.execPath, args, { timeout })
        : execFileSync(process.execPath, args, { timeout });
    expect(run).toThrow(
      `${basename(process.execPath)} stubborn.cjs timed out after ${timeout}ms`,
    );
    expect(state()).toBe('ready');
  },
);

test('a stalled close fails the wait and kills the child', async () => {
  const { args, state } = stubbornChild();
  const child = spawn(process.execPath, args, {
    stdio: 'ignore',
    windowsHide: true,
  });
  const closed = once(child, 'close');
  await expect(
    waitForTestChild(child, 'stubborn.cjs', timeout),
  ).rejects.toThrow(`stubborn.cjs timed out after ${timeout}ms`);
  await closed;
  expect(state()).toBe('ready');
});

test('times out after the leader exits while a grandchild holds its pipes open', async () => {
  const cwd = tempDir('inherited-pipes-');
  const lease = join(cwd, 'lease');
  const done = join(cwd, 'done');
  writeFileSync(lease, '');
  const holder = `
    const fs = require('node:fs');
    process.on('exit', code => fs.writeFileSync('done', String(code)));
    setTimeout(() => process.exit(1), 15000);
    setInterval(() => { if (!fs.existsSync('lease')) process.exit(0); }, 50);
    process.stdout.write('ready');
  `;
  const launcher = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(holder)}],
      {
        // On Windows libuv ends attached children when the launcher exits.
        // Keep the pipes inherited and let the lease end the holder instead.
        detached: process.platform === 'win32',
        stdio: ['ignore', 'inherit', 'inherit'],
        windowsHide: true,
      }).unref();
    process.stdin.once('data', () => process.exit(0));
  `;
  const leader = spawn(process.execPath, ['-e', launcher], {
    cwd,
    windowsHide: true,
    ...testProcessLimit(15_000),
  });
  let closed = false;
  leader.once('close', () => {
    closed = true;
  });
  try {
    // Start the short deadline only once the grandchild owns both pipes.
    const [ready] = await once(leader.stdout, 'data', {
      signal: AbortSignal.timeout(10_000),
    });
    expect(String(ready)).toBe('ready');
    const waiting = waitForTestChild(leader, 'pipe-holder', timeout);
    leader.stdin.end('exit');
    await expect(waiting).rejects.toThrow(
      `pipe-holder timed out after ${timeout}ms`,
    );
    expect(leader.exitCode).toBe(0);
    expect(leader.stdout.destroyed).toBe(true);
    expect(leader.stderr.destroyed).toBe(true);
    await expect.poll(() => closed, { timeout: 2_000 }).toBe(true);
    expect(existsSync(done)).toBe(false);
  } finally {
    leader.kill('SIGKILL');
    rmSync(lease, { force: true });
    await expect
      .poll(() => existsSync(done) && readFileSync(done, 'utf8'), {
        timeout: 5_000,
      })
      .toBe('0');
  }
});

test.skipIf(process.platform === 'win32')(
  'only a caller that allows SIGPIPE gets the signalled result',
  () => {
    const args = ['-c', 'kill -s PIPE "$$"'];
    expect(() => spawnSync('/bin/sh', args, {})).toThrow('sh died by SIGPIPE');
    expect(spawnSync('/bin/sh', args, {}, 'SIGPIPE')).toMatchObject({
      status: null,
      signal: 'SIGPIPE',
    });
    expect(() =>
      spawnSync('/bin/sh', ['-c', 'kill -s TERM "$$"'], {}, 'SIGPIPE'),
    ).toThrow('sh died by SIGTERM');
  },
);

test('a normal refusal still returns its status and output', () => {
  const result = spawnSync(
    process.execPath,
    ['-e', "console.log('refused'); process.exitCode = 1"],
    { encoding: 'utf8' },
  );
  expect(result.status).toBe(1);
  expect(result.stdout.trim()).toBe('refused');
  expect(testProcessLimit()).toEqual({
    timeout: 120_000,
    killSignal: 'SIGKILL',
  });
  expect(testProcessLimit(0).timeout).toBe(120_000);
  // Preserve an explicit liveness limit scaled up for a busy host.
  expect(testProcessLimit(240_000).timeout).toBe(240_000);
});
