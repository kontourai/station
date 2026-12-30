import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { collectDoctorReport } from '../commands/lifecycle-doctor.js';

test.each<[string, object, string | undefined, object?]>([
  ['nothing noted yet', {}, undefined],
  ['none', { forgottenDevices: {} }, undefined],
  ['only work an agent handed on', { forgottenDevices: { a: 0 } }, undefined],
  [
    'the list of devices was lost',
    { forgottenDevices: { a: 7 } },
    'Station lost its list of devices once. 7 chats started on a device Station no longer knows.',
    { deviceListLost: true },
  ],
  [
    'one chat',
    { forgottenDevices: { a: 1 } },
    '1 chat started on a device Station no longer knows.',
  ],
  [
    'several devices',
    { forgottenDevices: { a: 2, b: 3, c: 0 } },
    '5 chats started on 2 devices Station no longer knows.',
  ],
])(
  'station doctor says how many older chats belong to devices Station no longer knows: %s',
  async (_case, review, says, provenance = {}) => {
    const report = await collectDoctorReport({
      exec: vi.fn(() => null),
      checkOllama: vi.fn(async () => false),
      readJson: <T>(path: string, fallback: T) =>
        path === join('/a-home', 'security', 'device-owner-review.json')
          ? (review as T)
          : path === join('/a-home', 'security', 'device-provenance.json')
            ? (provenance as T)
            : fallback,
      exists: vi.fn(() => false),
      env: {},
      projectHome: '/a-home',
      repoRoot: '/nonexistent/repo-root',
      inspectKontourDependencies: vi.fn(() => ({
        exactPins: [],
        mismatches: [],
      })),
      inspectSupervisorWedges: vi.fn(async () => []),
      inspectShellHosts: vi.fn(() => []),
      probeTerminalPty: vi.fn(() => ({ state: 'available' as const })),
      loadManagedPolicy: () => null,
    });
    const row = report.checks.find(({ label }) => label === 'Older chats');
    if (says === undefined) expect(row).toBeUndefined();
    else {
      expect(row?.status).toBe('pass');
      expect(row?.detail).toContain(says);
    }
  },
);
