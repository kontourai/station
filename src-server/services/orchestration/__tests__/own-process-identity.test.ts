import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';

/** The computer's answers about processes: `ps`, PowerShell or Linux's /proc. */
const computer = vi.hoisted(() => ({ silent: 0, asked: 0 }));
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return {
    ...actual,
    execFileSync: ((command: string, ...rest: unknown[]) => {
      if (/(^|[\\/])(ps|powershell|pwsh|station-windows)/i.test(command)) {
        computer.asked += 1;
        if (computer.silent > 0) {
          computer.silent -= 1;
          throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
        }
      }
      return (actual.execFileSync as (...args: unknown[]) => unknown)(
        command,
        ...rest,
      );
    }) as typeof actual.execFileSync,
  };
});
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  return {
    ...actual,
    readFileSync: ((path: unknown, ...rest: unknown[]) => {
      if (/^\/proc\/\d+\/stat$/.test(String(path))) {
        computer.asked += 1;
        if (computer.silent > 0) {
          computer.silent -= 1;
          throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
        }
      }
      return (actual.readFileSync as (...args: unknown[]) => unknown)(
        path,
        ...rest,
      );
    }) as typeof actual.readFileSync,
  };
});

const tempDir = trackTempDirs();
const closers: Array<() => void> = [];
beforeEach(() => {
  // Each case is a Station of its own, with nothing remembered.
  vi.resetModules();
  computer.silent = 0;
  computer.asked = 0;
});
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

/** What Station opens when it starts, and an app installed into it. */
async function openStores(home: string) {
  const { EventStore } = await import('../event-store.js');
  const { createSchedulerLedger } = await import(
    '../../scheduling/scheduler-ledger.js'
  );
  const { createAutomationLedger } = await import(
    '../../automation/automation-ledger.js'
  );
  const store = new EventStore(join(home, 'events.sqlite'));
  closers.push(() => store.close());
  const scheduler = createSchedulerLedger({
    directory: join(home, 'scheduler'),
  });
  closers.push(() => scheduler.close());
  const automation = createAutomationLedger({
    directory: join(home, 'automation'),
  });
  closers.push(() => automation.close());
  return store.createPackageMcpAdmissionJournal().recordInstallation({
    pluginId: 'reading-list',
    contentDigest: `sha256:${'a'.repeat(64)}`,
    previous: null,
  }).state;
}

test('what Station learned about itself at its start is not asked again, and apps can be installed', async () => {
  const home = tempDir('station-own-identity-');
  const { acquireStationHomeRuntimeLease } = await import(
    '@kontourai/station-shared/station-home-lifecycle'
  );
  const lease = acquireStationHomeRuntimeLease(home);
  closers.push(() => lease.release());
  const atStart = computer.asked;
  expect(atStart).toBeGreaterThan(0);

  computer.silent = Number.POSITIVE_INFINITY;
  expect(await openStores(home)).toBe('recorded');
  expect(computer.asked).toBe(atStart);
});

test('a first question without an answer is asked again, and installing then works without a restart', async () => {
  computer.silent = 1;
  expect(await openStores(tempDir('station-own-identity-'))).toBe('recorded');
  expect(computer.silent).toBe(0);
});
