import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import {
  acquireTypecheckSlot,
  CORRUPT_RECORD_STALE_MS,
  describeSlotSource,
  holderIsLive,
  isTransientContention,
  ownBirthFingerprint,
  prepareSlotDirectory,
  reclaimStaleSlot,
  resolveSlotCount,
  resolveSlotDirectory,
  SLOT_HELD_ENV,
  slotPath,
  UNVERIFIED_HOLDER_STALE_MS,
} from '../lib/typecheck-host-slots.mjs';
import { compileProject } from '../scripts-typecheck-coverage.mjs';
import {
  DEFAULT_COMPILERS,
  needsSlot,
  planTscArgs,
  projectConfigPath,
  selectCompiler,
} from '../tsc-slot.mjs';
import {
  TYPECHECK_LANES,
  typecheckConcurrency,
} from '../typecheck-aggregate.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Whether tsc-ts ships a build for this host (its own platform table). */
const TSC_TS_HAS_BUILD = Boolean(
  (
    await import(
      pathToFileURL(
        join(
          dirname(
            createRequire(join(REPO_ROOT, 'package.json')).resolve(
              'tsc-ts/package.json',
            ),
          ),
          'bin',
          'platforms.js',
        ),
      ).href
    )
  ).hostPlatform(),
);
const LIB_URL = pathToFileURL(
  join(REPO_ROOT, 'scripts', 'lib', 'typecheck-host-slots.mjs'),
).href;
const GIB = 1024 ** 3;

const temps: string[] = [];
const children: ChildProcess[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A pid that certainly belonged to a process which has exited. */
function deadPid(): number {
  const result = spawnSync(process.execPath, ['-e', ''], {
    windowsHide: true,
  });
  expect(result.status).toBe(0);
  return result.pid as number;
}

function writeRecord(dir: string, index: number, record: object): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(slotPath(dir, index), `${JSON.stringify(record)}\n`);
}

const noEnv = {} as NodeJS.ProcessEnv;

describe('resolveSlotCount', () => {
  test('defaults to one slot per 8 GiB, rounded, between 1 and 4', () => {
    // A hosted "16 GB" runner reports ~15.6 GiB. Flooring gave it 1 slot
    // and serialized CI's typecheck lane; it must get 2.
    expect(resolveSlotCount({ env: noEnv, totalmem: 15.6 * GIB })).toBe(2);
    expect(resolveSlotCount({ env: noEnv, totalmem: 8 * GIB })).toBe(1);
    expect(resolveSlotCount({ env: noEnv, totalmem: 48 * GIB })).toBe(4);
    expect(resolveSlotCount({ env: noEnv, totalmem: 11 * GIB })).toBe(1);
    expect(resolveSlotCount({ env: noEnv, totalmem: 4 * GIB })).toBe(1);
    expect(resolveSlotCount({ env: noEnv, totalmem: 512 * GIB })).toBe(4);
  });

  test('the aggregate log names the resolved count and where it came from', () => {
    expect(describeSlotSource({ env: noEnv, totalmem: 15.6 * GIB })).toBe(
      '15.6 GiB RAM, one per 8 GiB rounded, max 4',
    );
    expect(describeSlotSource({ env: { STATION_TYPECHECK_SLOTS: '3' } })).toBe(
      'STATION_TYPECHECK_SLOTS=3',
    );
  });

  test('honours a valid override and refuses an invalid one', () => {
    expect(
      resolveSlotCount({
        env: { STATION_TYPECHECK_SLOTS: '7' },
        totalmem: 4 * GIB,
      }),
    ).toBe(7);
    for (const bad of ['0', '-1', '2.5', 'four', '65'])
      expect(() =>
        resolveSlotCount({
          env: { STATION_TYPECHECK_SLOTS: bad },
          totalmem: 48 * GIB,
        }),
      ).toThrow(/STATION_TYPECHECK_SLOTS/);
  });
});

describe('slot directory', () => {
  test('on POSIX it is a fixed uid-scoped /tmp path, whatever TMPDIR says', () => {
    // Every caller must resolve the SAME directory: a sandbox or sudo with
    // its own TMPDIR would otherwise form a second pool with its own N.
    for (const tmp of [
      '/var/folders/xy/T',
      '/tmp/codex-sandbox',
      '/run/private',
    ])
      expect(
        resolveSlotDirectory({
          env: { TMPDIR: tmp },
          platform: 'darwin',
          uid: 501,
          tmpdir: tmp,
        }),
      ).toBe('/tmp/station-typecheck-slots-501');
    expect(
      resolveSlotDirectory({ env: noEnv, platform: 'linux', uid: 1001 }),
    ).toBe('/tmp/station-typecheck-slots-1001');
  });

  test('Windows uses its per-user temp dir, and the override wins everywhere', () => {
    expect(
      resolveSlotDirectory({
        env: noEnv,
        platform: 'win32',
        tmpdir: 'C:\\Users\\u\\AppData\\Local\\Temp',
      }),
    ).toBe(
      join('C:\\Users\\u\\AppData\\Local\\Temp', 'station-typecheck-slots'),
    );
    for (const platform of ['darwin', 'win32'])
      expect(
        resolveSlotDirectory({
          env: { STATION_TYPECHECK_SLOT_DIR: '/shared/slots' },
          platform,
          uid: 501,
        }),
      ).toBe('/shared/slots');
  });

  test.skipIf(process.platform === 'win32')(
    'is created private, tightened if loose, and refused when owned by another user or a symlink',
    () => {
      const uid = process.getuid?.() as number;
      const parent = tempDir('tc-slots-dir-');
      const dir = join(parent, 'slots');
      prepareSlotDirectory(dir, { platform: 'darwin', uid });
      expect(statSync(dir).mode & 0o777).toBe(0o700);

      const loose = join(parent, 'loose');
      mkdirSync(loose, { mode: 0o777 });
      prepareSlotDirectory(loose, { platform: 'darwin', uid });
      expect(statSync(loose).mode & 0o077).toBe(0);

      expect(() =>
        prepareSlotDirectory(dir, { platform: 'darwin', uid: uid + 1 }),
      ).toThrow(/owned by uid \d+, not \d+/);

      const link = join(parent, 'link');
      symlinkSync(dir, link, 'dir');
      expect(() =>
        prepareSlotDirectory(link, { platform: 'darwin', uid }),
      ).toThrow(/is not a real directory/);
    },
  );
});

describe('holderIsLive', () => {
  const alive = () => true;
  const dead = () => false;

  test('a dead pid is stale; a live pid with a matching birth is held', () => {
    const record = { pid: 4242, start: 'birth-a', acquiredAt: Date.now() };
    expect(holderIsLive(record, { pidAlive: dead })).toBe(false);
    expect(
      holderIsLive(record, { pidAlive: alive, lookupBirth: () => 'birth-a' }),
    ).toBe(true);
  });

  test('a recycled pid (live, different birth) is stale; an unreadable birth is not proof', () => {
    const record = { pid: 4242, start: 'birth-a', acquiredAt: Date.now() };
    expect(
      holderIsLive(record, { pidAlive: alive, lookupBirth: () => 'birth-b' }),
    ).toBe(false);
    expect(
      holderIsLive(record, { pidAlive: alive, lookupBirth: () => null }),
    ).toBe(true);
  });

  test('a record without a birth is trusted only within the unverified bound', () => {
    const now = Date.now();
    expect(
      holderIsLive(
        { pid: 4242, start: null, acquiredAt: now - 1000 },
        { now, pidAlive: alive },
      ),
    ).toBe(true);
    expect(
      holderIsLive(
        {
          pid: 4242,
          start: null,
          acquiredAt: now - UNVERIFIED_HOLDER_STALE_MS - 1,
        },
        { now, pidAlive: alive },
      ),
    ).toBe(false);
  });

  test('an unverified holder is not trusted past about one bounded wait (61 minutes, a literal)', () => {
    // Pinned to a literal, not the constant: widening the constant must fail
    // here. A recycled pid must not pin a slot longer than a waiter's 45-minute
    // wait plus margin.
    const now = Date.now();
    expect(
      holderIsLive(
        { pid: 4242, start: null, acquiredAt: now - 61 * 60_000 },
        { now, pidAlive: () => true },
      ),
    ).toBe(false);
    expect(
      holderIsLive(
        { pid: 4242, start: null, acquiredAt: now - 50 * 60_000 },
        { now, pidAlive: () => true },
      ),
    ).toBe(true);
  });

  test('Windows records carry no birth fingerprint (no PowerShell per compile)', () => {
    let called = false;
    expect(
      ownBirthFingerprint({
        platform: 'win32',
        lookup: () => {
          called = true;
          return 'x';
        },
      }),
    ).toBeNull();
    expect(called).toBe(false);
  });
});

describe('acquireTypecheckSlot (in-process)', () => {
  test('grants at most N slots, then times out naming the holders', async () => {
    const dir = tempDir('tc-slots-cap-');
    const first = await acquireTypecheckSlot({ env: noEnv, dir, slots: 2 });
    const second = await acquireTypecheckSlot({ env: noEnv, dir, slots: 2 });
    expect(new Set([first.index, second.index])).toEqual(new Set([0, 1]));
    const logs: string[] = [];
    await expect(
      acquireTypecheckSlot({
        env: noEnv,
        dir,
        slots: 2,
        waitMs: 0,
        label: 'third',
        log: (message) => logs.push(message),
      }),
    ).rejects.toThrow(
      new RegExp(
        `^FAIL: waited 0s for a host typecheck slot for third; all 2 are held: pid ${process.pid}`,
      ),
    );
    first.release();
    const third = await acquireTypecheckSlot({
      env: noEnv,
      dir,
      slots: 2,
      waitMs: 0,
    });
    expect(third.index).toBe(first.index);
    second.release();
    third.release();
    expect(readdirSync(dir).filter((name) => name.endsWith('.lock'))).toEqual(
      [],
    );
  });

  test('reclaims a slot whose holder is dead', async () => {
    const dir = tempDir('tc-slots-dead-');
    writeRecord(dir, 0, {
      pid: deadPid(),
      start: 'long-gone',
      nonce: 'stale',
      acquiredAt: Date.now(),
    });
    const slot = await acquireTypecheckSlot({
      env: noEnv,
      dir,
      slots: 1,
      waitMs: 0,
    });
    expect(slot.index).toBe(0);
    const record = JSON.parse(readFileSync(slotPath(dir, 0), 'utf8'));
    expect(record.pid).toBe(process.pid);
    slot.release();
  });

  test('reclaims a slot whose pid was recycled, and keeps one whose holder is live', async () => {
    const dir = tempDir('tc-slots-reuse-');
    writeRecord(dir, 0, {
      pid: process.pid,
      start: 'an-earlier-process',
      nonce: 'recycled',
      acquiredAt: Date.now(),
    });
    const slot = await acquireTypecheckSlot({
      env: noEnv,
      dir,
      slots: 1,
      waitMs: 0,
      lookupBirth: () => 'this-process',
    });
    expect(slot.index).toBe(0);
    // The same record shape with a MATCHING birth is a live holder.
    await expect(
      acquireTypecheckSlot({
        env: noEnv,
        dir,
        slots: 1,
        waitMs: 0,
        lookupBirth: () =>
          JSON.parse(readFileSync(slotPath(dir, 0), 'utf8')).start,
      }),
    ).rejects.toThrow(/all 1 are held/);
    slot.release();
  });

  test('treats a fresh unparseable record as held and an old one as stale', async () => {
    const dir = tempDir('tc-slots-corrupt-');
    mkdirSync(dir, { recursive: true });
    writeFileSync(slotPath(dir, 0), '{"pid": 12');
    await expect(
      acquireTypecheckSlot({ env: noEnv, dir, slots: 1, waitMs: 0 }),
    ).rejects.toThrow(/all 1 are held/);
    const old = (Date.now() - CORRUPT_RECORD_STALE_MS - 5_000) / 1000;
    utimesSync(slotPath(dir, 0), old, old);
    const slot = await acquireTypecheckSlot({
      env: noEnv,
      dir,
      slots: 1,
      waitMs: 0,
    });
    expect(slot.index).toBe(0);
    slot.release();
  });

  test('a nested acquisition under a held slot does not wait (no self-deadlock at N=1)', async () => {
    const dir = tempDir('tc-slots-nested-');
    const outer = await acquireTypecheckSlot({ env: noEnv, dir, slots: 1 });
    const inner = await acquireTypecheckSlot({
      env: { [SLOT_HELD_ENV]: `${dir}#${outer.index}` },
      dir,
      slots: 1,
      waitMs: 0,
    });
    expect(inner.reentrant).toBe(true);
    inner.release();
    // The nested release must not free the outer holder's slot.
    expect(existsSync(slotPath(dir, outer.index))).toBe(true);
    outer.release();
    expect(existsSync(slotPath(dir, outer.index))).toBe(false);
  });

  test('release removes only its own record', async () => {
    const dir = tempDir('tc-slots-release-');
    const slot = await acquireTypecheckSlot({ env: noEnv, dir, slots: 1 });
    writeRecord(dir, slot.index, {
      pid: process.pid,
      nonce: 'someone-else',
      acquiredAt: Date.now(),
    });
    slot.release();
    expect(
      JSON.parse(readFileSync(slotPath(dir, slot.index), 'utf8')).nonce,
    ).toBe('someone-else');
  });
});

describe('isTransientContention', () => {
  test('Windows sharing violations are contention; the same codes on POSIX are real errors', () => {
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      expect(isTransientContention({ code }, 'win32')).toBe(true);
      expect(isTransientContention({ code }, 'darwin')).toBe(false);
      expect(isTransientContention({ code }, 'linux')).toBe(false);
    }
    expect(isTransientContention({ code: 'ENOSPC' }, 'win32')).toBe(false);
  });
});

describe('reclaimStaleSlot', () => {
  test('removes the judged record', () => {
    const dir = tempDir('tc-slots-reclaim-');
    writeRecord(dir, 0, { pid: 1, nonce: 'judged' });
    expect(reclaimStaleSlot(dir, 0, 'judged')).toBe('reclaimed');
    expect(existsSync(slotPath(dir, 0))).toBe(false);
  });

  test('puts back a fresh record that replaced the judged one', () => {
    // Another waiter reclaimed the stale slot and claimed it between this
    // waiter's verdict and its removal; removing it would admit N+1.
    const dir = tempDir('tc-slots-restore-');
    writeRecord(dir, 0, { pid: process.pid, nonce: 'fresh-holder' });
    expect(reclaimStaleSlot(dir, 0, 'judged')).toBe('restored');
    expect(JSON.parse(readFileSync(slotPath(dir, 0), 'utf8')).nonce).toBe(
      'fresh-holder',
    );
    expect(readdirSync(dir)).toEqual(['slot-0.lock']);
  });

  test('reports an already-removed record as gone', () => {
    const dir = tempDir('tc-slots-gone-');
    expect(reclaimStaleSlot(dir, 0, 'judged')).toBe('gone');
  });
});

/**
 * A stand-in compiler: takes (or, for the control, skips) a slot, marks
 * itself active, holds until it either sees more than N active peers or its
 * hold time passes, then records the peak it saw and exits.
 */
const FAKE_CHILD = `
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { acquireTypecheckSlot } = await import(process.env.SLOT_LIB_URL);
const [mode, logDir, slotsText, holdText, action] = process.argv.slice(2);
const slots = Number(slotsText);
const id = String(process.pid);
if (mode === 'slotted') {
  const slot = await acquireTypecheckSlot({ slots, pollMs: 40, waitMs: 120000, label: id });
  process.once('exit', slot.release);
}
const active = join(logDir, 'active-' + id);
writeFileSync(active, '');
if (action === 'hold-forever') {
  process.stdout.write('HELD\\n');
  setInterval(() => {}, 1000);
} else if (action === 'exit') {
  process.exit(3);
} else {
  const deadline = Date.now() + Number(holdText);
  let peak = 0;
  while (Date.now() < deadline) {
    const count = readdirSync(logDir).filter((n) => n.startsWith('active-')).length;
    peak = Math.max(peak, count);
    if (count > slots) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  rmSync(active);
  writeFileSync(join(logDir, 'peak-' + id), String(peak));
}
`;

function fakeChildScript(): string {
  const dir = tempDir('tc-slots-fake-');
  const path = join(dir, 'fake-tsc.mjs');
  writeFileSync(path, FAKE_CHILD);
  return path;
}

function startFake(
  script: string,
  slotDir: string,
  args: string[],
): ChildProcess {
  const child = spawn(process.execPath, [script, ...args], {
    env: {
      ...process.env,
      SLOT_LIB_URL: LIB_URL,
      STATION_TYPECHECK_SLOT_DIR: slotDir,
      [SLOT_HELD_ENV]: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push(child);
  return child;
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolveExit) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolveExit(child.exitCode);
      return;
    }
    child.once('exit', (code) => resolveExit(code));
  });
}

async function runFleet(mode: 'slotted' | 'unslotted', holdMs: number) {
  const script = fakeChildScript();
  const slotDir = tempDir('tc-slots-fleet-');
  const logDir = tempDir('tc-slots-log-');
  const slots = 2;
  const fleet = Array.from({ length: 6 }, () =>
    startFake(script, slotDir, [mode, logDir, String(slots), String(holdMs)]),
  );
  const codes = await Promise.all(fleet.map(exited));
  const peaks = readdirSync(logDir)
    .filter((name) => name.startsWith('peak-'))
    .map((name) => Number(readFileSync(join(logDir, name), 'utf8')));
  return { slots, codes, peaks, slotDir };
}

describe('host-wide cap across processes', { timeout: 90_000 }, () => {
  test('six slotted compilers never exceed two slots, and all finish', async () => {
    const { slots, codes, peaks, slotDir } = await runFleet('slotted', 400);
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    expect(peaks).toHaveLength(6);
    expect(Math.max(...peaks)).toBeLessThanOrEqual(slots);
    expect(readdirSync(slotDir).filter((n) => n.endsWith('.lock'))).toEqual([]);
  });

  test('known-bad control: the same fleet without slots exceeds two', async () => {
    // Proves the measurement above can see over-admission: with the slot
    // acquisition removed and nothing else changed, peers overlap.
    const { slots, codes, peaks } = await runFleet('unslotted', 15_000);
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    expect(Math.max(...peaks)).toBeGreaterThan(slots);
  });

  test('a killed holder releases its slot to the next waiter', async () => {
    const script = fakeChildScript();
    const slotDir = tempDir('tc-slots-kill-');
    const logDir = tempDir('tc-slots-kill-log-');
    const holder = startFake(script, slotDir, [
      'slotted',
      logDir,
      '1',
      '0',
      'hold-forever',
    ]);
    await new Promise<void>((resolveHeld, rejectHeld) => {
      holder.stdout?.on('data', (chunk) => {
        if (String(chunk).includes('HELD')) resolveHeld();
      });
      holder.once('exit', () => rejectHeld(new Error('holder exited early')));
    });
    // With the holder alive, the only slot is taken.
    await expect(
      acquireTypecheckSlot({ env: noEnv, dir: slotDir, slots: 1, waitMs: 0 }),
    ).rejects.toThrow(/all 1 are held/);
    holder.kill('SIGKILL');
    await exited(holder);
    // SIGKILL runs no exit hook: the record is still on disk, and the waiter
    // must reclaim it from the dead pid.
    expect(existsSync(slotPath(slotDir, 0))).toBe(true);
    const slot = await acquireTypecheckSlot({
      env: noEnv,
      dir: slotDir,
      slots: 1,
      waitMs: 10_000,
      pollMs: 50,
    });
    expect(slot.index).toBe(0);
    slot.release();
  });

  test('process.exit releases the slot through the exit hook', async () => {
    const script = fakeChildScript();
    const slotDir = tempDir('tc-slots-exit-');
    const logDir = tempDir('tc-slots-exit-log-');
    const child = startFake(script, slotDir, [
      'slotted',
      logDir,
      '1',
      '0',
      'exit',
    ]);
    expect(await exited(child)).toBe(3);
    expect(existsSync(slotPath(slotDir, 0))).toBe(false);
  });
});

describe('tsc-slot runner', () => {
  test('Bun diagnostics refuse a check script inherited from a parent directory', () => {
    const parent = tempDir('tc-bun-shadow-');
    const nested = join(parent, 'nested');
    mkdirSync(nested);
    writeFileSync(
      join(parent, 'package.json'),
      JSON.stringify({
        scripts: { check: 'echo WRONG_CHECK' },
      }),
    );
    writeFileSync(
      join(nested, 'tsconfig.json'),
      JSON.stringify({ files: ['bad.ts'] }),
    );
    writeFileSync(join(nested, 'bad.ts'), 'export const bad: string = 42;\n');
    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
        '--bun',
        '--noEmit',
        '-p',
        'tsconfig.json',
      ],
      {
        cwd: nested,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
        env: {
          ...process.env,
          STATION_BUN_EXECUTABLE: join(parent, 'missing-bun'),
        },
      },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('package check script shadows the checker');
    expect(result.stdout).toBe('');
  });

  test.each([
    ['--bun', '--noEmit'],
    ['--bun', '-p', 'tsconfig.json'],
  ])('Bun diagnostics refuse incomplete project arguments: %j', (...args) => {
    const result = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'), ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      'require --noEmit and an explicit -p project',
    );
    expect(result.stdout).toBe('');
  });

  test('Bun diagnostics refuse an installed runtime with the wrong checker version', () => {
    const project = tempDir('tc-bun-version-');
    const probe = join(project, 'probe.cjs');
    writeFileSync(probe, "global.Bun = { version: '1.3.14' };\n");
    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
        '--bun',
        '--noEmit',
        '-p',
        'tsconfig.json',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
        env: {
          ...process.env,
          STATION_BUN_EXECUTABLE: process.execPath,
          NODE_OPTIONS: `--require ${JSON.stringify(probe)}`,
        },
      },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('require Bun 1.4.3 with TypeScript 7.0.2');
    expect(result.stdout).toBe('');
  });

  test('adds incremental flags with a per-project build info file', () => {
    const env = { STATION_TSBUILDINFO_DIR: '/cache' } as NodeJS.ProcessEnv;
    const plan = planTscArgs(
      ['-p', 'packages/shared/tsconfig.json', '--noEmit'],
      {
        cwd: REPO_ROOT,
        env,
        repoRoot: REPO_ROOT,
      },
    );
    expect(plan.args.slice(0, 3)).toEqual([
      '-p',
      'packages/shared/tsconfig.json',
      '--noEmit',
    ]);
    expect(plan.args.slice(3)).toEqual([
      '--incremental',
      '--tsBuildInfoFile',
      join('/cache', 'packages__shared__tsconfig.json.tsbuildinfo'),
    ]);
  });

  test('keeps a separate build info file per non-reference compiler', () => {
    const env = { STATION_TSBUILDINFO_DIR: '/cache' } as NodeJS.ProcessEnv;
    const args = ['-p', 'packages/shared/tsconfig.json', '--noEmit'];
    const options = { cwd: REPO_ROOT, env, repoRoot: REPO_ROOT };
    expect(planTscArgs(args, options).buildInfoFile).toBe(
      join('/cache', 'packages__shared__tsconfig.json.tsbuildinfo'),
    );
    expect(
      planTscArgs(args, { ...options, compiler: 'tsc-ts' }).buildInfoFile,
    ).toBe(
      join('/cache', 'packages__shared__tsconfig.json.tsc-ts.tsbuildinfo'),
    );
  });

  test('selects the compiler by flag, then environment, then the local or CI default', () => {
    const args = ['-p', 'x.json', '--noEmit'];
    // Hosted CI owns the merge gate and must stay on the reference compiler.
    // The local default is meant to be flipped freely, so it is not pinned.
    expect(DEFAULT_COMPILERS.ci).toBe('tsc');
    expect(selectCompiler(args, {})).toEqual({
      compiler: DEFAULT_COMPILERS.local,
      explicit: false,
      args,
    });
    for (const CI of ['false', '0', ''])
      expect(selectCompiler(args, { CI }).compiler).toBe(
        DEFAULT_COMPILERS.local,
      );
    expect(selectCompiler(args, { CI: 'true' })).toEqual({
      compiler: 'tsc',
      explicit: false,
      args,
    });
    expect(
      selectCompiler(args, {
        CI: 'true',
        STATION_TYPECHECK_COMPILER: 'tsc-ts',
      }),
    ).toEqual({ compiler: 'tsc-ts', explicit: true, args });
    expect(
      selectCompiler(['--compiler=bun', ...args], {
        STATION_TYPECHECK_COMPILER: 'tsc-ts',
      }),
    ).toEqual({ compiler: 'bun', explicit: true, args });
    expect(selectCompiler(['--bun', ...args], {})).toEqual({
      compiler: 'bun',
      explicit: true,
      args,
    });
    expect(() => selectCompiler(['--compiler=tsgo', ...args], {})).toThrow(
      'Unknown typecheck compiler "tsgo"; expected one of: tsc, tsc-ts, bun.',
    );
    expect(() =>
      selectCompiler(args, { STATION_TYPECHECK_COMPILER: 'swc' }),
    ).toThrow('Unknown typecheck compiler "swc"');
  });

  /**
   * Each compiler lists the default library from its own package directory,
   * so `--listFiles` shows which binary actually ran; the diagnostics alone
   * are identical by design.
   */
  function runSelected(args: string[], env: NodeJS.ProcessEnv) {
    const project = tempDir('tc-compiler-select-');
    writeFileSync(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { lib: ['es2020'], types: [] },
        files: ['bad.ts'],
      }),
    );
    writeFileSync(join(project, 'bad.ts'), 'export const bad: string = 42;\n');
    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
        ...args,
        '-p',
        'tsconfig.json',
        '--noEmit',
        '--listFiles',
        '--pretty',
        'false',
      ],
      {
        cwd: project,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60_000,
        env: {
          ...process.env,
          CI: '',
          STATION_TYPECHECK_COMPILER: '',
          STATION_TSBUILDINFO_DIR: join(project, 'cache'),
          STATION_TYPECHECK_SLOT_DIR: tempDir('tc-compiler-select-slots-'),
          ...env,
        },
      },
    );
    expect(result.stdout).toContain(
      "bad.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'.",
    );
    expect(result.status, result.stderr).toBe(1);
    const lib = result.stdout
      .split('\n')
      .find((line) => /lib\.es2020\.d\.ts$/.test(line.trim()));
    return {
      lib: lib?.replaceAll('\\', '/') ?? '',
      cache: readdirSync(join(project, 'cache')),
    };
  }

  test('runs the tsc-ts binary when selected, with its own build info', () => {
    const viaFlag = runSelected(['--compiler=tsc-ts'], {});
    expect(viaFlag.lib).toContain('/@tsc-ts/');
    // A project outside the repository gets a digest name; the suffix matters.
    expect(viaFlag.cache).toEqual([
      expect.stringMatching(/^external-[0-9a-f]{16}\.tsc-ts\.tsbuildinfo$/),
    ]);
    expect(
      runSelected([], { STATION_TYPECHECK_COMPILER: 'tsc-ts' }).lib,
    ).toContain('/@tsc-ts/');
  });

  test('CI and an explicit tsc selection run TypeScript 7', () => {
    for (const run of [
      runSelected([], { CI: 'true' }),
      runSelected(['--compiler=tsc'], {}),
    ]) {
      expect(run.lib).toContain('/@typescript/typescript-');
      expect(run.cache).toEqual([
        expect.stringMatching(/^external-[0-9a-f]{16}\.tsbuildinfo$/),
      ]);
    }
  });

  test('the local default runs its compiler, or TypeScript 7 where it cannot', () => {
    // Bun refuses --listFiles, so a Bun default falls back here too.
    const expected =
      DEFAULT_COMPILERS.local === 'tsc-ts' && TSC_TS_HAS_BUILD
        ? '/@tsc-ts/'
        : '/@typescript/typescript-';
    expect(runSelected([], {}).lib).toContain(expected);
  });

  // Where tsc-ts has no build, an explicit selection fails for that reason
  // rather than for version drift.
  test.skipIf(!TSC_TS_HAS_BUILD)(
    'installed tsc-ts implements the installed TypeScript version',
    () => {
      // tsc-ts ports one TypeScript release; a bump of either package alone
      // would leave local checks on a different checker than hosted CI.
      const version = (compiler: string) =>
        spawnSync(
          process.execPath,
          [
            join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
            `--compiler=${compiler}`,
            '--version',
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 30_000 },
        ).stdout.trim();
      const typescript = JSON.parse(
        readFileSync(
          join(REPO_ROOT, 'node_modules', 'typescript', 'package.json'),
          'utf8',
        ),
      ).version;
      expect(version('tsc')).toBe(`Version ${typescript}`);
      expect(version('tsc-ts')).toBe(`Version ${typescript}`);
    },
  );

  // The runner copy loads owned-process (and its Windows helpers) only on
  // Windows; the guardrail scratch-repo tests cover that wiring. With another
  // local default there is no tsc-ts fallback to prove.
  test.skipIf(
    process.platform === 'win32' || DEFAULT_COMPILERS.local !== 'tsc-ts',
  )(
    'without tsc-ts installed, the default falls back silently and an explicit choice fails',
    () => {
      const root = tempDir('tc-no-tsc-ts-');
      for (const file of [
        'scripts/tsc-slot.mjs',
        'scripts/lib/bounded-capture.mjs',
        'scripts/lib/module-entry.mjs',
        'scripts/lib/typecheck-host-slots.mjs',
        'scripts/lib/slot-holder-exec.mjs',
        'scripts/lib/liveness-scale.mjs',
        'scripts/lib/heavy-check-slots.mjs',
        'packages/shared/src/process-identity.mjs',
        'packages/shared/src/windows-system-utility.mjs',
      ]) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), readFileSync(join(REPO_ROOT, file)));
      }
      writeFileSync(join(root, 'package.json'), '{"private":true}\n');
      mkdirSync(join(root, 'node_modules'));
      symlinkSync(
        join(REPO_ROOT, 'node_modules', 'typescript'),
        join(root, 'node_modules', 'typescript'),
        'dir',
      );
      const project = join(root, 'project');
      mkdirSync(project);
      writeFileSync(
        join(project, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { types: [] }, files: ['bad.ts'] }),
      );
      writeFileSync(
        join(project, 'bad.ts'),
        'export const bad: string = 42;\n',
      );
      const run = (args: string[]) =>
        spawnSync(
          process.execPath,
          [
            join(root, 'scripts', 'tsc-slot.mjs'),
            ...args,
            '-p',
            'tsconfig.json',
            '--noEmit',
            '--pretty',
            'false',
          ],
          {
            cwd: project,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 60_000,
            env: {
              ...process.env,
              CI: '',
              STATION_TYPECHECK_COMPILER: '',
              STATION_TSBUILDINFO_DIR: join(root, 'cache'),
              STATION_TYPECHECK_SLOT_DIR: tempDir('tc-no-tsc-ts-slots-'),
            },
          },
        );

      const fallback = run([]);
      expect(fallback.stdout).toContain('bad.ts(1,14): error TS2322');
      expect(fallback.status).toBe(1);
      // The coverage gate reads runner stderr as diagnostics.
      expect(fallback.stderr).toBe('');
      expect(readdirSync(join(root, 'cache'))).toEqual([
        'project__tsconfig.json.tsbuildinfo',
      ]);

      const explicit = run(['--compiler=tsc-ts']);
      expect(explicit.status).toBe(1);
      expect(explicit.stdout).toBe('');
      expect(explicit.stderr).toContain(
        "Cannot find module 'tsc-ts/package.json'",
      );
    },
  );

  test('leaves caller-chosen incremental settings, non-compile modes and the opt-out alone', () => {
    for (const args of [
      ['-p', 'x.json', '--incremental'],
      ['-p', 'x.json', '--tsBuildInfoFile', 'y'],
      ['--build'],
      ['-b', 'x.json'],
      ['--watch'],
      ['--version'],
    ])
      expect(planTscArgs(args, { cwd: REPO_ROOT, env: noEnv }).args).toEqual(
        args,
      );
    expect(
      planTscArgs(['-p', 'x.json'], {
        cwd: REPO_ROOT,
        env: { STATION_TYPECHECK_INCREMENTAL: '0' },
      }).args,
    ).toEqual(['-p', 'x.json']);
  });

  test('a bare invocation targets ./tsconfig.json, and a directory resolves to its tsconfig', () => {
    expect(projectConfigPath(['--noEmit'], REPO_ROOT)).toBe(
      join(REPO_ROOT, 'tsconfig.json'),
    );
    expect(projectConfigPath(['-p', 'packages/shared'], REPO_ROOT)).toBe(
      join(REPO_ROOT, 'packages', 'shared', 'tsconfig.json'),
    );
    expect(projectConfigPath(['--project=tsconfig.e2e.json'], REPO_ROOT)).toBe(
      join(REPO_ROOT, 'tsconfig.e2e.json'),
    );
  });

  test('every typecheck lane compiles through the runner, and no two projects share build info', () => {
    const root = JSON.parse(
      readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'),
    );
    const buildInfo: string[] = [];
    for (const lane of TYPECHECK_LANES) {
      const command: string = root.scripts[lane.script];
      expect(command, lane.script).toBeTypeOf('string');
      if (lane.script === 'typecheck:scripts') {
        expect(command).toBe('node scripts/scripts-typecheck-coverage.mjs');
        continue;
      }
      for (const segment of command.split(' && ')) {
        // A bare `tsc` here would run outside the host cap.
        expect(segment, lane.script).toMatch(/^node scripts\/tsc-slot\.mjs /);
        const args = segment.split(/\s+/).slice(2);
        const plan = planTscArgs(args, {
          cwd: REPO_ROOT,
          env: noEnv,
          repoRoot: REPO_ROOT,
        });
        expect(plan.buildInfoFile, segment).not.toBeNull();
        buildInfo.push(plan.buildInfoFile as string);
      }
    }
    // A vacuity floor, not a project count (a count failed whoever added the
    // next example): every lane but typecheck:scripts contributes at least one
    // project. Example coverage is owned by examples-conformance.test.ts.
    expect(TYPECHECK_LANES.length).toBeGreaterThan(1);
    expect(buildInfo.length).toBeGreaterThanOrEqual(TYPECHECK_LANES.length - 1);
    expect(new Set(buildInfo).size).toBe(buildInfo.length);
  });

  test('the scripts coverage gate compiles through the runner too', () => {
    const calls: string[][] = [];
    compileProject(REPO_ROOT, {
      run: (command: string, args: string[]) => {
        calls.push([command, ...args]);
        return { status: 0, stdout: '', stderr: '' };
      },
    } as never);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe(join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'));
    expect(calls[0].slice(2)).toEqual([
      '-p',
      'tsconfig.scripts.json',
      '--noEmit',
      '--listFiles',
    ]);
  });

  test('the scripts coverage gate reads a --listFiles listing larger than 1 MiB (#2787)', () => {
    // The real spawn, against a stand-in runner that prints the listing a
    // larger program (or a deeper checkout root) would: one absolute path per
    // line, past Node's default 1 MiB capture limit.
    const root = realpathSync(tempDir('station-listfiles-'));
    const count = 6000;
    const stem = 'p'.repeat(200);
    mkdirSync(join(root, 'scripts'));
    writeFileSync(
      join(root, 'scripts', 'tsc-slot.mjs'),
      [
        "const root = process.cwd().split('\\\\').join('/');",
        "let out = '';",
        `for (let i = 0; i < ${count}; i++)`,
        `  out += root + '/scripts/generated/${stem}-' + i + '.ts\\n';`,
        'process.stdout.write(out);',
        '',
      ].join('\n'),
    );
    // The fixture is only a proof if it is past the old limit.
    expect(
      count * (stem.length + '/scripts/generated/'.length),
    ).toBeGreaterThan(1_048_576);

    const { status, compiled, diagnostics } = compileProject(root);
    expect(diagnostics).toEqual([]);
    expect(status).toBe(0);
    expect(compiled).toHaveLength(count);
    expect(compiled).toContain(`scripts/generated/${stem}-${count - 1}.ts`);
  });

  test('a listing past the capture bound fails naming the cause, not a bare spawn error (#2787)', () => {
    let requested: unknown;
    expect(() =>
      compileProject(REPO_ROOT, {
        run: (
          _command: string,
          _args: string[],
          options: { maxBuffer?: number },
        ) => {
          requested = options.maxBuffer;
          return {
            status: null,
            stdout: `${REPO_ROOT}/scripts/truncated.ts\n`,
            stderr: '',
            error: Object.assign(new Error('spawnSync node ENOBUFS'), {
              code: 'ENOBUFS',
            }),
          };
        },
      } as never),
    ).toThrow(
      /tsc-slot\.mjs -p tsconfig\.scripts\.json --noEmit --listFiles wrote more than 67108864 bytes/,
    );
    expect(requested).toBe(67_108_864);
  });

  test('the typecheck aggregate never runs more lanes at once than there are slots', () => {
    expect(
      typecheckConcurrency({ env: { STATION_TYPECHECK_SLOTS: '1' } }),
    ).toBe(1);
    expect(
      typecheckConcurrency({
        env: { STATION_TYPECHECK_SLOTS: '2' },
        concurrency: 4,
      }),
    ).toBe(2);
    expect(
      typecheckConcurrency({
        env: { STATION_TYPECHECK_SLOTS: '4' },
        concurrency: 3,
      }),
    ).toBe(3);
  });

  test('watch, help, version and other non-compiling modes take no slot', () => {
    for (const args of [
      ['--watch', '-p', 'x.json'],
      ['-w'],
      ['--help'],
      ['-h'],
      ['--version'],
      ['-v'],
      ['--init'],
      ['--showConfig', '-p', 'x.json'],
    ])
      expect(needsSlot(args), args.join(' ')).toBe(false);
    for (const args of [
      ['-p', 'x.json', '--noEmit'],
      ['--build', 'x.json'],
      ['--noEmit', '--listFiles'],
    ])
      expect(needsSlot(args), args.join(' ')).toBe(true);
  });

  test('`--version` runs even while every slot is held', {
    timeout: 60_000,
  }, () => {
    const slotDir = tempDir('tc-slots-version-');
    writeRecord(slotDir, 0, {
      pid: process.pid,
      start: null,
      nonce: 'the-test-process',
      acquiredAt: Date.now(),
    });
    const result = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'), '--version'],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          STATION_TYPECHECK_SLOT_DIR: slotDir,
          STATION_TYPECHECK_SLOTS: '1',
          STATION_TYPECHECK_SLOT_WAIT_MS: '0',
          [SLOT_HELD_ENV]: '',
        },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^Version \d+\.\d+\.\d+/);
    expect(result.stderr).not.toMatch(/typecheck slot/);
  });

  test('the runner does not start the compiler while every heavy-check slot is held', {
    timeout: 60_000,
  }, () => {
    // A compile is a heavy check: another worktree's heavy check holding the
    // only heavy-check slot keeps it from starting, typecheck slots free.
    const project = tempDir('tc-heavy-held-project-');
    const heavyDir = tempDir('tc-heavy-held-');
    const slotDir = tempDir('tc-heavy-typecheck-slots-');
    const cache = tempDir('tc-heavy-held-cache-');
    writeFileSync(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, types: [] },
        files: ['a.ts'],
      }),
    );
    writeFileSync(join(project, 'a.ts'), 'export const a: number = "x";\n');
    writeRecord(heavyDir, 0, {
      pid: process.pid,
      start: null,
      nonce: 'another-worktree',
      acquiredAt: Date.now(),
      label: 'docs:truth:gate',
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      STATION_TSBUILDINFO_DIR: cache,
      STATION_TYPECHECK_SLOT_DIR: slotDir,
      STATION_TYPECHECK_SLOTS: '1',
      STATION_HEAVY_CHECK_SLOT_DIR: heavyDir,
      STATION_HEAVY_CHECK_SLOTS: '1',
      STATION_HEAVY_CHECK_SLOT_WAIT_MS: '0',
      [SLOT_HELD_ENV]: '',
    };
    delete env.GITHUB_ACTIONS;
    delete env.STATION_HEAVY_CHECK_SLOT_HELD;
    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
        '-p',
        join(project, 'tsconfig.json'),
      ],
      { cwd: project, encoding: 'utf8', windowsHide: true, env },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      new RegExp(
        `^FAIL: waited 0s for a heavy-check slot for typecheck .*all 1 are held: pid ${process.pid} \\(docs:truth:gate\\)`,
        'm',
      ),
    );
    expect(result.stdout).not.toMatch(/error TS/);
    expect(readdirSync(cache)).toEqual([]);
    // It never reached the typecheck pool either.
    expect(readdirSync(slotDir)).toEqual([]);
  });

  test('the runner does not start the compiler while every slot is held', {
    timeout: 60_000,
  }, () => {
    // Without this, a runner that skipped acquisition would pass every other
    // runner test: they only look at what it compiled.
    const project = tempDir('tc-slots-held-project-');
    const slotDir = tempDir('tc-slots-held-');
    const cache = tempDir('tc-slots-held-cache-');
    writeFileSync(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, types: [] },
        files: ['a.ts'],
      }),
    );
    writeFileSync(join(project, 'a.ts'), 'export const a: number = "x";\n');
    writeRecord(slotDir, 0, {
      pid: process.pid,
      start: null,
      nonce: 'the-test-process',
      acquiredAt: Date.now(),
    });
    const result = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
        '-p',
        join(project, 'tsconfig.json'),
      ],
      {
        cwd: project,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          STATION_TSBUILDINFO_DIR: cache,
          STATION_TYPECHECK_SLOT_DIR: slotDir,
          STATION_TYPECHECK_SLOTS: '1',
          STATION_TYPECHECK_SLOT_WAIT_MS: '0',
          [SLOT_HELD_ENV]: '',
        },
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      new RegExp(
        `^FAIL: waited 0s for a host typecheck slot for .*all 1 are held: pid ${process.pid}`,
        'm',
      ),
    );
    // The compiler never ran: no diagnostic for the ill-typed file, and no
    // build info written.
    expect(result.stdout).not.toMatch(/error TS/);
    expect(readdirSync(cache)).toEqual([]);
    // The held record is untouched.
    expect(JSON.parse(readFileSync(slotPath(slotDir, 0), 'utf8')).nonce).toBe(
      'the-test-process',
    );
  });

  test.each(['tsc', 'tsc-ts'])(
    'a warm incremental %s run reports unchanged errors and leaves its slot reclaimable',
    {
      timeout: 90_000,
    },
    async (compiler) => {
      const project = tempDir('tc-slots-project-');
      const cache = tempDir('tc-slots-cache-');
      const slotDir = tempDir('tc-slots-runner-');
      writeFileSync(
        join(project, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, types: [] },
          files: ['a.ts', 'b.ts'],
        }),
      );
      writeFileSync(
        join(project, 'a.ts'),
        'export function f(x: number): number { return x; }\n',
      );
      writeFileSync(
        join(project, 'b.ts'),
        "import { f } from './a';\nexport const y: number = f(1);\n",
      );
      const run = () =>
        spawnSync(
          process.execPath,
          [
            join(REPO_ROOT, 'scripts', 'tsc-slot.mjs'),
            `--compiler=${compiler}`,
            '-p',
            join(project, 'tsconfig.json'),
          ],
          {
            cwd: project,
            encoding: 'utf8',
            windowsHide: true,
            env: {
              ...process.env,
              STATION_TSBUILDINFO_DIR: cache,
              STATION_TYPECHECK_SLOT_DIR: slotDir,
              STATION_TYPECHECK_SLOTS: '1',
              [SLOT_HELD_ENV]: '',
            },
          },
        );

      const clean = run();
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
      const infos = readdirSync(cache);
      expect(infos).toHaveLength(1);
      expect(infos[0]).toMatch(
        /^external-[0-9a-f]{16}(\.tsc-ts)?\.tsbuildinfo$/,
      );
      expect(infos[0].includes('.tsc-ts.')).toBe(compiler === 'tsc-ts');

      // Change a.ts's signature: the error is in b.ts, which did not change,
      // so only a correct incremental graph can find it.
      writeFileSync(
        join(project, 'a.ts'),
        'export function f(x: number): string { return String(x); }\n',
      );
      const broken = run();
      expect(broken.status).not.toBe(0);
      expect(broken.stdout).toMatch(/b\.ts\(2,14\): error TS2322/);

      // Nothing changed since the failing run: the warm run must replay the
      // stored diagnostic rather than report clean.
      const again = run();
      expect(again.status).not.toBe(0);
      expect(again.stdout).toMatch(/b\.ts\(2,14\): error TS2322/);

      const reclaimed = await acquireTypecheckSlot({
        env: noEnv,
        dir: slotDir,
        slots: 1,
        waitMs: 0,
      });
      expect(reclaimed.index).toBe(0);
      reclaimed.release();
      expect(readdirSync(slotDir).filter((n) => n.endsWith('.lock'))).toEqual(
        [],
      );
    },
  );
});
