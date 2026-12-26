import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.ts';
import { processFingerprint } from '../generation-registry.ts';
import { HOME_LOCK_FILE, homeIsLocked, lockHome } from '../home-lock.ts';
import { supervisorRunDir } from '../protocol.ts';
import { makeShortHome, startSupervisor } from './harness.ts';

const makeTempDir = trackTempDirs();
const HOLDER = fileURLToPath(
  new URL('./__fixtures__/home-holder.mjs', import.meta.url),
);
const children = new Set<ChildProcess>();
const survivors = new Set<number>();
afterEach(() => {
  for (const child of children) child.kill('SIGKILL');
  children.clear();
  for (const pid of survivors) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone.
    }
  }
  survivors.clear();
});

async function holder(home: string, withChild = false) {
  const child = spawn(
    process.execPath,
    [HOLDER, home, ...(withChild ? ['child'] : [])],
    { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
  );
  children.add(child);
  const [said] = await once(child.stdout, 'data');
  const survivor = Number(/held (\d+)/.exec(String(said))?.[1] ?? 0);
  if (survivor) survivors.add(survivor);
  return { child, said: String(said).trim(), survivor };
}

async function kill(child: ChildProcess) {
  child.kill('SIGKILL');
  if (child.exitCode === null && child.signalCode === null)
    await once(child, 'exit');
}

describe('one data folder, one running Station', () => {
  it('a second one is refused while the first lives, and goes on at once when it was killed', async () => {
    const home = makeTempDir('home-lock-');
    const first = await holder(home);
    expect(first.said).toBe('held 0');
    expect(homeIsLocked(home)).toBe(true);
    expect((await holder(home)).said).toBe('refused');
    await kill(first.child);
    const mine = lockHome(home, 0);
    expect(mine).not.toBeNull();
    expect(readdirSync(home)).toEqual([HOME_LOCK_FILE]);
    mine?.release();
    // Looking is no holding, and the file alone means nothing.
    expect(homeIsLocked(home)).toBe(false);
    expect(readdirSync(home)).toEqual([HOME_LOCK_FILE]);
  }, 30_000);

  it.skipIf(process.platform === 'win32')(
    'one that is only paused still has it',
    async () => {
      const home = makeTempDir('home-lock-paused-');
      const { child } = await holder(home);
      child.kill('SIGSTOP');
      expect(lockHome(home, 500)).toBeNull();
      child.kill('SIGCONT');
    },
    30_000,
  );

  it('a child that outlives it does not keep the lock', async () => {
    const home = makeTempDir('home-lock-child-');
    const { child, survivor } = await holder(home, true);
    await kill(child);
    expect(() => process.kill(survivor, 0)).not.toThrow();
    const mine = lockHome(home, 0);
    expect(mine).not.toBeNull();
    mine?.release();
  }, 30_000);

  it('waits a moment for one that is just ending', async () => {
    const home = makeTempDir('home-lock-ending-');
    const { child } = await holder(home);
    // Another process ends it: waiting blocks this one, as it may at a start.
    const killer = spawn(
      process.execPath,
      ['-e', `setTimeout(() => process.kill(${child.pid}, 'SIGKILL'), 300)`],
      { stdio: 'ignore', windowsHide: true },
    );
    children.add(killer);
    const mine = lockHome(home);
    expect(mine).not.toBeNull();
    mine?.release();
  }, 30_000);

  it('looking leaves a home alone that nobody has set up', () => {
    const home = makeTempDir('home-lock-new-');
    expect(homeIsLocked(home)).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  });

  it('knows when the home was replaced as a whole', () => {
    const home = join(makeTempDir('home-lock-replaced-'), 'home');
    mkdirSync(home);
    const mine = lockHome(home, 0);
    expect(mine?.intact()).toBe(true);
    cpSync(home, `${home}.new`, { recursive: true });
    renameSync(home, `${home}.old`);
    renameSync(`${home}.new`, home);
    expect(mine?.intact()).toBe(false);
    mine?.release();
  });
});

describe('the supervisor', () => {
  it('refuses a second one on the same home, whatever its instance, and leaves everything as it is', async () => {
    const home = makeShortHome();
    const first = await startSupervisor({ home, instance: 'one' });
    const second = await startSupervisor({
      home,
      instance: 'two',
      waitForServing: false,
    });
    expect(await second.exited).toMatchObject({ code: 1 });
    expect(second.output()).toContain(
      `station-supervisor: Station is already running with this data (${home}).`,
    );
    expect((await first.status()).state).toBe('serving');
  }, 60_000);

  it('starts nothing while the owner of an earlier version’s lock file runs', async () => {
    const home = makeShortHome();
    const first = await startSupervisor({ home });
    await kill(first.child);
    await first.exited;
    const now = await processFingerprint(process.pid);
    const old = join(supervisorRunDir(home), 'instance-test.lock.7');
    writeFileSync(
      old,
      JSON.stringify({
        pid: process.pid,
        nonce: 'x',
        startFingerprint: now.status === 'ok' ? now.value : '',
      }),
    );
    const refused = await startSupervisor({ home, waitForServing: false });
    expect(await refused.exited).toMatchObject({ code: 1 });
    expect(refused.output()).toContain('Station is already running');
    expect(readFileSync(old, 'utf8')).toContain('"nonce":"x"');
  }, 60_000);

  // Linux and Windows don't ask `ps`.
  it.skipIf(process.platform !== 'darwin')(
    'leaves an earlier version’s lock file to its owner while `ps` can’t say who that is',
    async () => {
      const home = makeShortHome();
      const first = await startSupervisor({ home });
      await kill(first.child);
      await first.exited;
      const old = join(supervisorRunDir(home), 'instance-test.lock.7');
      writeFileSync(
        old,
        JSON.stringify({ pid: process.pid, startFingerprint: 'ps:its start' }),
      );
      const bin = makeTempDir('no-ps-');
      writeFileSync(join(bin, 'ps'), '#!/bin/sh\nexit 2\n', { mode: 0o755 });
      const refused = await startSupervisor({
        home,
        waitForServing: false,
        env: { PATH: `${bin}:${process.env.PATH}` },
      });
      expect(await refused.exited).toMatchObject({ code: 1 });
      expect(refused.output()).toContain('Station is already running');
      expect(readFileSync(old, 'utf8')).toContain('its start');
      // The next start gets an answer: that number is somebody else's now.
      const second = await startSupervisor({ home });
      expect((await second.status()).state).toBe('serving');
    },
    60_000,
  );

  it('starts at once after a hard stop, over whatever lock files lie there', async () => {
    const home = makeShortHome();
    const first = await startSupervisor({ home });
    await kill(first.child);
    await first.exited;
    // From an earlier version, naming a process that lives: this one.
    const old = join(supervisorRunDir(home), 'instance-test.lock.7');
    writeFileSync(old, JSON.stringify({ pid: process.pid, nonce: 'x' }));
    // Nothing else goes, however much it looks like one.
    const beside = ['instance-test.lock', 'instance-a.lock.7.txt', 'a.lock.7'];
    for (const name of beside)
      writeFileSync(join(supervisorRunDir(home), name), name);
    const second = await startSupervisor({ home });
    expect((await second.status()).state).toBe('serving');
    expect(() => readFileSync(old)).toThrow();
    for (const name of beside)
      expect(
        readFileSync(join(supervisorRunDir(home), name), 'utf8'),
        name,
      ).toBe(name);
  }, 60_000);
});
