import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Leaves `home` as a launcher service does whose update failed and whose
 * restore then failed too. Returns the copy from before the update.
 */
export function leaveUpdateUnfinished(
  home: string,
  installRoot: string,
  registration: object = {},
): string {
  const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const runtime = join(installRoot, 'runtime');
  const backup = join(runtime, 'update-backups', id);
  mkdirSync(backup, { recursive: true });
  mkdirSync(join(home, 'service'), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, 'service', 'service-test.json'),
    JSON.stringify({
      host: '127.0.0.1',
      installedAt: '2026-09-01T00:00:00.000Z',
      instanceId: 'service-test',
      kind: 'archive',
      baseDir: home,
      installRoot,
      nodePath: join(installRoot, 'current', 'runtime', 'bin', 'node'),
      platform: process.platform,
      repoPath: join(installRoot, 'current'),
      serverPort: 3242,
      uiPort: 5274,
      unitPath: join(home, 'unused'),
      ...registration,
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(runtime, 'service-state.json'),
    JSON.stringify({
      protocol: 1,
      activeVersion: '1.0.0',
      update: {
        id,
        fromVersion: '1.0.0',
        targetVersion: '1.1.0',
        status: 'needs-operator',
        reason: 'candidate-exited:3',
        attempts: 1,
        restoreAttempts: 3,
        finishedAt: '2026-09-27T12:00:00.000Z',
      },
    }),
  );
  return backup;
}
