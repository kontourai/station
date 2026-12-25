/**
 * The lock module in-process: epochs never go backwards, and garbage
 * collection never touches the current top.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.ts';
import {
  acquireInstanceLock,
  breakInstanceLock,
  collectOlderEpochs,
  releaseInstanceLock,
} from '../instance-lock.ts';

const makeTempDir = trackTempDirs();

function setup() {
  const runDir = join(makeTempDir('sup-lock-module-'), 'run');
  mkdirSync(runDir, { mode: 0o700 });
  const acquire = (control: string) =>
    acquireInstanceLock({
      runDir,
      instance: 't',
      control,
      description: 'instance t',
      log: () => {},
    });
  return { runDir, acquire };
}

/** A lock as an earlier start left it when it was killed. */
function leftBehind(
  runDir: string,
  content: { pid: number; control: string; startFingerprint?: string },
) {
  writeFileSync(
    join(runDir, 'instance-t.lock.1'),
    JSON.stringify({
      nonce: 'ab'.repeat(16),
      startFingerprint: 'an earlier start',
      createdAt: Date.now() - 60_000,
      ...content,
    }),
    { mode: 0o600 },
  );
}

describe('after a hard stop where every start has the same pid (a container)', () => {
  it.each([
    ['a recorded start time', 'an earlier start'],
    ['no recorded start time', ''],
  ])('starts again, with %s', async (_what, startFingerprint) => {
    const { runDir, acquire } = setup();
    leftBehind(runDir, {
      pid: process.pid,
      control: '/nowhere/gone.sock',
      startFingerprint,
    });
    expect((await acquire('/a.sock')).epoch).toBe(2);
  });

  it.runIf(process.platform !== 'win32').each([
    ['the same pid', process.pid],
    // Another container's pids are not in this one's process table.
    ['a pid that is not here', 999_999_999],
  ])(
    'refuses while another Station answers on the same data folder, under %s',
    async (_what, pid) => {
      const { runDir, acquire } = setup();
      // Its own short folder: macOS allows a socket path 104 bytes.
      const control = join(makeTempDir('s-'), 'c');
      const server = createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.listen(control, resolve));
      try {
        leftBehind(runDir, { pid, control });
        await expect(acquire('/b.sock')).rejects.toThrow(
          /maybe in another container/,
        );
        // Taking an epoch would make the running one step down.
        expect(existsSync(join(runDir, 'instance-t.lock.2'))).toBe(false);
        // Nor may the way out of a stuck lock end it.
        const broken = await breakInstanceLock({
          runDir,
          instance: 't',
          force: true,
          reason: 'test',
          breakLockCommand: 'x',
        });
        expect(broken.code).toBe(1);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      // It ended: the next start goes ahead.
      expect((await acquire('/b.sock')).epoch).toBe(2);
    },
  );
});

describe('lock epochs (in-process)', () => {
  it('never reuses a released top epoch, so epochs cannot go backwards', async () => {
    const { runDir, acquire } = setup();
    const first = await acquire('/a.sock');
    expect(first.epoch).toBe(1);
    releaseInstanceLock(first);
    // The released top epoch stays on disk, marked released.
    const released = JSON.parse(
      readFileSync(join(runDir, 'instance-t.lock.1'), 'utf8'),
    );
    expect(released.releasedAt).toBeTypeOf('number');
    // A starter with a different control socket takes the next epoch, not epoch 1 again.
    const second = await acquire('/b.sock');
    expect(second.epoch).toBe(2);
    collectOlderEpochs(second, runDir, 't');
    expect(existsSync(join(runDir, 'instance-t.lock.1'))).toBe(false);
    expect(existsSync(join(runDir, 'instance-t.lock.2'))).toBe(true);
    // The live holder (this process, epoch 2) refuses a third acquisition.
    await expect(acquire('/c.sock')).rejects.toThrow(
      /holds instance t \(epoch 2, live: held by this process\)/,
    );
    // Garbage collection by an older lock never removes the current top.
    collectOlderEpochs(first, runDir, 't');
    expect(existsSync(join(runDir, 'instance-t.lock.2'))).toBe(true);
  });

  it('removes its temporary file when marking a lock released fails', async () => {
    const { runDir } = setup();
    // The top "epoch" is a non-empty directory, so the final rename fails.
    mkdirSync(join(runDir, 'instance-t.lock.1', 'inside'), { recursive: true });
    await expect(
      breakInstanceLock({
        runDir,
        instance: 't',
        force: true,
        reason: 'test',
        breakLockCommand: 'x',
      }),
    ).rejects.toThrow();
    expect(
      readdirSync(runDir).filter((name) => name.endsWith('.break')),
    ).toEqual([]);
  });
});
