import { join } from 'node:path';
import {
  createStationHomeBackup,
  readStationHomeRecovery,
  restoreStationHomeBackup,
} from '@kontourai/station-shared/station-home-archive';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import { stationHomeRecoveryId } from '../stream-epoch-recovery.js';

/**
 * The orchestration event stream's epoch is what a client compares host
 * sequences within. A supported home restore copies an older event store back
 * (keeping its stored identity) and lowers its sequences, so the epoch must
 * change on a restore, and stay put across ordinary restarts.
 */
const makeTempDir = trackTempDirs();
const stores = new Set<EventStore>();
afterEach(() => {
  for (const store of stores) store.close();
  stores.clear();
});

function open(home: string): EventStore {
  const store = new EventStore(join(home, 'data', 'orchestration.sqlite'));
  stores.add(store);
  store.bindStreamRecoveryId(stationHomeRecoveryId(home));
  return store;
}
function close(store: EventStore): void {
  store.close();
  stores.delete(store);
}

test('the stream epoch is the stored identity for a home that was never restored, across restarts', () => {
  const home = join(makeTempDir('stream-epoch-plain-'), 'home');
  ensureStationHomeSchemaSync(home);
  let store = open(home);
  const epoch = store.eventStreamEpoch();
  expect(epoch).toBe(store.streamEpoch());
  close(store);
  store = open(home);
  expect(store.eventStreamEpoch()).toBe(epoch);
});

test('a home restore changes the stream epoch although the stored identity is kept, and ordinary restarts after it keep the new one', () => {
  const root = makeTempDir('stream-epoch-restore-');
  const home = join(root, 'home');
  ensureStationHomeSchemaSync(home);
  let store = open(home);
  const before = store.eventStreamEpoch();
  const stored = store.streamEpoch();
  close(store);
  const backup = createStationHomeBackup({
    homeDir: home,
    outputDir: join(root, 'backup'),
  });
  restoreStationHomeBackup({
    homeDir: home,
    backupDir: backup.backupDir,
    confirm: true,
  });
  expect(readStationHomeRecovery(home).kind).toBe('recovered');
  store = open(home);
  // The restored database still carries its old identity ...
  expect(store.streamEpoch()).toBe(stored);
  // ... but the stream no longer reports it as the same store.
  const restored = store.eventStreamEpoch();
  expect(restored).not.toBe(before);
  close(store);
  // Ordinary restarts keep the restored epoch.
  for (let restart = 0; restart < 2; restart += 1) {
    store = open(home);
    expect(store.eventStreamEpoch()).toBe(restored);
    close(store);
  }
});

test('a second restore changes the epoch again', () => {
  const root = makeTempDir('stream-epoch-restore-twice-');
  const home = join(root, 'home');
  ensureStationHomeSchemaSync(home);
  let store = open(home);
  close(store);
  const restore = (name: string) => {
    const backup = createStationHomeBackup({
      homeDir: home,
      outputDir: join(root, name),
    });
    restoreStationHomeBackup({
      homeDir: home,
      backupDir: backup.backupDir,
      confirm: true,
    });
    store = open(home);
    const epoch = store.eventStreamEpoch();
    close(store);
    return epoch;
  };
  const first = restore('backup-1');
  const second = restore('backup-2');
  expect(second).not.toBe(first);
});
