import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../../orchestration/event-store.js';
import { localPluginInstallationState } from '../plugin-installation-local.js';
import { PluginInstallationConflict } from '../plugin-installation-service.js';
import { logRefusedPluginChange } from '../plugin-refusal-log.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const NEXT = {
  reference: '5e0a3c1a-6f0e-4b3e-9f0f-0d6f0f6d5a11',
  dataScope: '7d9f4c52-1f3b-4a52-8f64-2f8a5d1c9b22',
  artifact: { digest: `sha256:${'a'.repeat(64)}` },
};
const known = {
  exact: (pid: number) => ({ pid, start: 'began' }),
  probe: (pid: number) => ({
    state: 'exact' as const,
    identity: { pid, start: 'began' },
  }),
};
const unknown = {
  exact: () => null,
  probe: () => ({ state: 'unavailable' as const }),
};

function open(identity: typeof known | typeof unknown, busy = false) {
  const store = new EventStore(
    join(makeTempDir('station-refusal-'), 'events.sqlite'),
    undefined,
    identity as never,
    busy
      ? {
          packageMcpCommit: () => {
            throw Object.assign(new Error('/home/me/notes is locked'), {
              errcode: 5,
            });
          },
        }
      : {},
  );
  stores.push(store);
  return store.createPackageMcpAdmissionJournal();
}

/** What the log says after `change` was refused. */
async function logged(
  journal: ReturnType<typeof open>,
  change: () => Promise<unknown>,
) {
  const warn = vi.fn();
  const error = await change().then(
    () => expect.unreachable('the change was not refused'),
    (refusal: unknown) => refusal,
  );
  logRefusedPluginChange({ warn }, 'install', error, journal);
  expect(warn).toHaveBeenCalledOnce();
  const [message, context] = warn.mock.calls[0]!;
  expect(message).toBe('Plugin change refused');
  // Nothing about the app or this computer.
  expect(JSON.stringify(context)).not.toMatch(
    /reading-list|[\\/]|[0-9a-f]{8}-/,
  );
  return context;
}

test('says that Station does not know when it began', async () => {
  const journal = open(unknown);
  const state = localPluginInstallationState(journal);
  expect(
    await logged(journal, () => state.create('reading-list', NEXT)),
  ).toEqual({
    change: 'install',
    reason: 'record-unavailable',
    ownStartTimeKnown: false,
    recordReadable: true,
  });
});

test('says that the app was already there', async () => {
  const journal = open(known);
  const state = localPluginInstallationState(journal);
  await state.create('reading-list', NEXT);
  expect(
    await logged(journal, () => state.create('reading-list', NEXT)),
  ).toEqual({
    change: 'install',
    reason: 'record-stale',
    ownStartTimeKnown: true,
    recordReadable: true,
  });
});

test('says why the record was not written, by its code alone', async () => {
  const journal = open(known, true);
  const state = localPluginInstallationState(journal);
  expect(
    await logged(journal, () => state.create('reading-list', NEXT)),
  ).toMatchObject({
    reason: 'record-unavailable',
    ownStartTimeKnown: true,
    lastFailure: 'SQLite 5',
  });
});

test('finds the refusal among the errors of a failed rollback', () => {
  const warn = vi.fn();
  const refusal = new PluginInstallationConflict('files-changed');
  const collected = new AggregateError(
    [new Error('no space'), new Error('outer', { cause: refusal })],
    'rollback failed',
  );
  logRefusedPluginChange({ warn }, 'removal', collected, undefined);
  expect(warn).toHaveBeenCalledExactlyOnceWith('Plugin change refused', {
    change: 'removal',
    reason: 'files-changed',
  });
});

test('any other failure is not called a refusal', () => {
  const warn = vi.fn();
  logRefusedPluginChange({ warn }, 'install', new Error('no space'), undefined);
  expect(warn).not.toHaveBeenCalled();
});
