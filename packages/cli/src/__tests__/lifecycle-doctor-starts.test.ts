import { mkdirSync } from 'node:fs';
import { supervisorRunDir } from '@kontourai/station-supervisor/protocol';
import {
  clearStartRecord,
  recordFailedStart,
} from '@kontourai/station-supervisor/start-record';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { collectDoctorReport } from '../commands/lifecycle-doctor.js';

const makeTempDir = trackTempDirs();

test('station doctor says why the last starts failed, until one succeeds', async () => {
  const projectHome = makeTempDir('doctor-starts-');
  const row = async () =>
    (
      await collectDoctorReport({
        exec: vi.fn(() => null),
        checkOllama: vi.fn(async () => false),
        readJson: <T>(_path: string, fallback: T) => fallback,
        exists: vi.fn(() => false),
        env: {},
        projectHome,
        repoRoot: '/nonexistent/repo-root',
        inspectKontourDependencies: vi.fn(() => ({
          exactPins: [],
          mismatches: [],
        })),
        inspectSupervisorWedges: vi.fn(async () => []),
        inspectShellHosts: vi.fn(() => []),
        probeTerminalPty: vi.fn(() => ({ state: 'available' as const })),
        loadManagedPolicy: () => null,
      })
    ).checks.find((check) => check.label === 'Last starts');
  expect(await row()).toBeUndefined();

  const runDir = supervisorRunDir(projectHome);
  mkdirSync(runDir, { recursive: true });
  const record = recordFailedStart(
    runDir,
    'here',
    { reason: 'stood-still', step: 'tasks', done: 40, total: 125 },
    Date.parse('2026-12-24T10:00:00.000Z'),
  );
  expect(await row()).toEqual({
    label: 'Last starts',
    status: 'fail',
    detail: `${record.says} (2026-12-24T10:00:00.000Z) Your data is left as it is.`,
  });

  clearStartRecord(runDir, 'here');
  expect(await row()).toBeUndefined();
});
