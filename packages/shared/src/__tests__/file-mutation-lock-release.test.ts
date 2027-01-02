/**
 * A lock names a live owner, so nobody may clear it while that process runs.
 * These pin that a release which fails part-way (a full disk, a permission, a
 * damaged file) is finished by the process that owns it, and that nothing
 * else's lock is ever taken on the way.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';

type Step =
  | 'openSync'
  | 'writeFileSync'
  | 'fsyncSync'
  | 'closeSync'
  | 'linkSync'
  | 'renameSync';
/** The step that fails, the file it fails on, and how. */
let fault: { step: Step; file: RegExp; code: string } | undefined;
let faulted = 0;

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const paths = new Map<number, string>();
  const check = (step: Step, path: string) => {
    if (fault?.step !== step || !fault.file.test(path)) return;
    faulted += 1;
    throw Object.assign(new Error(`${fault.code}: injected`), {
      code: fault.code,
    });
  };
  const name = (target: unknown) =>
    typeof target === 'number' ? (paths.get(target) ?? '') : String(target);
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      check('openSync', String(args[0]));
      const fd = actual.openSync(...args);
      paths.set(fd, String(args[0]));
      return fd;
    },
    closeSync: (fd: number) => {
      const path = name(fd);
      actual.closeSync(fd);
      paths.delete(fd);
      check('closeSync', path);
    },
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      check('writeFileSync', name(args[0]));
      actual.writeFileSync(...args);
    },
    fsyncSync: (fd: number) => {
      check('fsyncSync', name(fd));
      actual.fsyncSync(fd);
    },
    linkSync: (...args: Parameters<typeof actual.linkSync>) => {
      check('linkSync', String(args[1]));
      actual.linkSync(...args);
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      check('renameSync', String(args[0]));
      actual.renameSync(...args);
    },
  };
});

const { acquireFileMutationLock, acquireFileMutationLockAsync } = await import(
  '../lifecycle-events.js'
);

const makeTempDir = trackTempDirs();
const warn = vi.spyOn(console, 'warn');
beforeEach(() => {
  faulted = 0;
  warn.mockReset().mockImplementation(() => {});
});
afterEach(() => {
  fault = undefined;
});

const lockIn = (root: string) => join(root, 'store.json.mutation');
/** Every way of taking the lock, since both write the same files. */
const DRIVERS = {
  async: (lock: string, timeoutMs = 2_000) =>
    acquireFileMutationLockAsync(lock, { timeoutMs }),
  sync: async (lock: string, timeoutMs = 2_000) =>
    acquireFileMutationLock(lock, { timeoutMs }),
};

const GUARD_TEMPORARY = /\.mutation\.guard\.[0-9a-f-]{36}\.tmp$/;
const GUARD = /\.mutation\.guard$/;
const LOCK = /\.mutation$/;
const RELEASE_FAULTS: Array<[string, NonNullable<typeof fault>]> = [
  [
    'cannot create the guard',
    { step: 'openSync', file: GUARD_TEMPORARY, code: 'EACCES' },
  ],
  [
    'the disk is full',
    { step: 'writeFileSync', file: GUARD_TEMPORARY, code: 'ENOSPC' },
  ],
  [
    'the disk quota is used up',
    { step: 'writeFileSync', file: GUARD_TEMPORARY, code: 'EDQUOT' },
  ],
  [
    'the guard cannot be flushed',
    { step: 'fsyncSync', file: GUARD_TEMPORARY, code: 'EIO' },
  ],
  [
    'the guard cannot be closed',
    { step: 'closeSync', file: GUARD_TEMPORARY, code: 'EIO' },
  ],
  [
    'the guard cannot be published',
    { step: 'linkSync', file: GUARD, code: 'ENOSPC' },
  ],
  [
    'the published guard cannot be read',
    { step: 'openSync', file: GUARD, code: 'EMFILE' },
  ],
  [
    'the lock cannot be moved',
    { step: 'renameSync', file: LOCK, code: 'EACCES' },
  ],
  [
    'the guard cannot be moved',
    { step: 'renameSync', file: GUARD, code: 'EACCES' },
  ],
];

/** Runs `source` in another process that imports the real module. */
function child(source: string, env: Record<string, string>) {
  const tsx = resolve(
    import.meta.dirname,
    '../../../../node_modules/tsx/dist/cli.mjs',
  );
  const modulePath = resolve(import.meta.dirname, '../lifecycle-events.ts');
  const process_ = spawn(
    process.execPath,
    [
      tsx,
      '-e',
      `import {acquireFileMutationLockAsync} from ${JSON.stringify(modulePath)}; import * as fs from 'node:fs'; (async()=>{${source}})().catch((error)=>{console.error(error);process.exit(1)});`,
    ],
    { env: { ...process.env, ...env }, windowsHide: true },
  );
  let output = '';
  process_.stdout.on('data', (chunk) => {
    output += chunk;
  });
  process_.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const exit = new Promise<{ code: number | null; output: string }>((done) =>
    process_.once('exit', (code) => done({ code, output })),
  );
  return { exit, kill: () => process_.kill('SIGKILL') };
}

describe.each(Object.entries(DRIVERS))('a failed %s release', (_name, take) => {
  it.each(RELEASE_FAULTS)(
    '%s: the next attempt gets the lock',
    async (_case, next) => {
      const root = makeTempDir('station-lock-release-');
      const lock = lockIn(root);
      const release = await take(lock);
      fault = next;
      await release();
      expect(faulted).toBeGreaterThan(0);
      fault = undefined;

      const again = await take(lock, 200);
      await again();
      expect(
        fs.readdirSync(root).filter((name) => !/\.stale-/.test(name)),
      ).toEqual([]);
      // Said once, naming the file and the reason but not where it is.
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toContain('store.json.mutation');
      expect(warn.mock.calls[0]?.[0]).toContain(next.code);
      expect(warn.mock.calls[0]?.[0]).not.toContain(root);
    },
  );
});

describe('a release that failed', () => {
  it('frees the lock for another process without being asked again', async () => {
    const root = makeTempDir('station-lock-release-other-');
    const lock = lockIn(root);
    const release = await acquireFileMutationLockAsync(lock);
    fault = { step: 'writeFileSync', file: GUARD_TEMPORARY, code: 'ENOSPC' };
    await release();
    // Still full: the retries fail too, and the lock stands.
    await vi.waitFor(() => expect(faulted).toBeGreaterThan(2));
    expect(fs.existsSync(lock)).toBe(true);
    const waiting = child(
      `const release=await acquireFileMutationLockAsync(process.env.LOCK,{timeoutMs:20000}); await release();`,
      { LOCK: lock },
    );
    fault = undefined;
    expect(await waiting.exit).toEqual({ code: 0, output: '' });
    expect(fs.readdirSync(root)).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  }, 40_000);

  it('never takes a lock this process did not give back, even with its id and start time', async () => {
    const root = makeTempDir('station-lock-release-reused-');
    const lock = lockIn(root);
    const release = await acquireFileMutationLockAsync(lock);
    const mine = JSON.parse(fs.readFileSync(lock, 'utf8'));
    fault = { step: 'writeFileSync', file: GUARD_TEMPORARY, code: 'ENOSPC' };
    await release();
    fs.rmSync(lock);
    fault = undefined;
    const theirs = JSON.stringify({ ...mine, token: 'somebody-else' });
    fs.writeFileSync(lock, theirs);
    await expect(
      acquireFileMutationLockAsync(lock, { timeoutMs: 300 }),
    ).rejects.toThrow('held by a live process');
    expect(fs.readFileSync(lock, 'utf8')).toBe(theirs);
  });

  it('never breaks a lock another live process holds', async () => {
    const root = makeTempDir('station-lock-release-live-');
    const lock = lockIn(root);
    const done = join(root, 'done');
    const release = await acquireFileMutationLockAsync(lock);
    fault = { step: 'renameSync', file: GUARD, code: 'EACCES' };
    await release();
    fault = undefined;
    const holder = child(
      `const release=await acquireFileMutationLockAsync(process.env.LOCK,{timeoutMs:20000}); fs.writeFileSync(process.env.DONE+'.held',''); while(!fs.existsSync(process.env.DONE)) await new Promise((r)=>setTimeout(r,10)); await release();`,
      { LOCK: lock, DONE: done },
    );
    try {
      await vi.waitFor(() => expect(fs.existsSync(`${done}.held`)).toBe(true), {
        timeout: 20_000,
      });
      const held = fs.readFileSync(lock, 'utf8');
      await expect(
        acquireFileMutationLockAsync(lock, { timeoutMs: 500 }),
      ).rejects.toThrow('held by a live process');
      expect(fs.readFileSync(lock, 'utf8')).toBe(held);
      fs.writeFileSync(done, '');
      expect(await holder.exit).toEqual({ code: 0, output: '' });
    } finally {
      holder.kill();
    }
    await (await acquireFileMutationLockAsync(lock, { timeoutMs: 500 }))();
  }, 40_000);

  it('has nothing left to do when the lock file or its folder is already gone', async () => {
    for (const remove of [
      (root: string) => fs.rmSync(lockIn(root)),
      (root: string) => fs.rmSync(root, { recursive: true }),
    ]) {
      const root = makeTempDir('station-lock-release-gone-');
      const release = await acquireFileMutationLockAsync(lockIn(root));
      remove(root);
      await release();
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('is recovered by others when the process dies between the steps', async () => {
    const root = makeTempDir('station-lock-release-crash-');
    const lock = lockIn(root);
    const crashed = child(
      `const release=await acquireFileMutationLockAsync(process.env.LOCK,{hooks:{afterGuardAcquired:()=>process.exit(17)}}); await release();`,
      { LOCK: lock },
    );
    expect((await crashed.exit).code).toBe(17);
    expect(fs.existsSync(`${lock}.guard`)).toBe(true);
    await (await acquireFileMutationLockAsync(lock, { timeoutMs: 5_000 }))();
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.existsSync(`${lock}.guard`)).toBe(false);
  }, 40_000);
});

describe('a failed acquisition', () => {
  it.each([
    [
      'the disk is full',
      { step: 'writeFileSync', file: /\.tmp$/, code: 'ENOSPC' },
    ],
    [
      'the lock cannot be published',
      { step: 'linkSync', file: LOCK, code: 'EACCES' },
    ],
    [
      'the published lock cannot be read',
      { step: 'openSync', file: LOCK, code: 'EMFILE' },
    ],
  ] satisfies Array<[string, NonNullable<typeof fault>]>)(
    '%s: fails at once with the reason and holds nothing',
    async (_case, next) => {
      const root = makeTempDir('station-lock-acquire-');
      const lock = lockIn(root);
      fault = next;
      await expect(
        acquireFileMutationLockAsync(lock, { timeoutMs: 2_000 }),
      ).rejects.toMatchObject({ code: next.code });
      fault = undefined;
      await (await acquireFileMutationLockAsync(lock, { timeoutMs: 200 }))();
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );
});

it('serves every waiter exactly once under load, with releases failing among them', async () => {
  const root = makeTempDir('station-lock-load-');
  const lock = lockIn(root);
  const total = join(root, 'total');
  fs.writeFileSync(total, '0');
  const others = [1, 2].map(() =>
    child(
      `for(let i=0;i<30;i++){const release=await acquireFileMutationLockAsync(process.env.LOCK,{timeoutMs:20000}); const n=Number(fs.readFileSync(process.env.TOTAL,'utf8')); await new Promise((r)=>setTimeout(r,1)); fs.writeFileSync(process.env.TOTAL,String(n+1)); await release();}`,
      { LOCK: lock, TOTAL: total },
    ),
  );
  const mine = Array.from({ length: 30 }, async (_, turn) => {
    const release = await acquireFileMutationLockAsync(lock, {
      timeoutMs: 20_000,
    });
    const n = Number(fs.readFileSync(total, 'utf8'));
    await new Promise((done) => setTimeout(done, 1));
    fs.writeFileSync(total, String(n + 1));
    if (turn % 5 === 0)
      fault = { step: 'writeFileSync', file: GUARD_TEMPORARY, code: 'ENOSPC' };
    await release();
    fault = undefined;
  });
  await Promise.all(mine);
  for (const other of others)
    expect(await other.exit).toEqual({ code: 0, output: '' });
  expect(fs.readFileSync(total, 'utf8')).toBe('90');
  expect(fs.readdirSync(root)).toEqual(['total']);
}, 60_000);
