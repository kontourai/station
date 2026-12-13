import { describe, expect, test } from 'vitest';
import { parseSetupBundle, type SetupBundle } from '../setup-bundle.js';

const bundle: SetupBundle = {
  schemaVersion: 1,
  kind: 'station.setup-bundle',
  metadata: { name: 'Team starter', createdAt: '2026-01-01T00:00:00.000Z' },
  projects: [],
  agents: [],
  skills: [],
  schedules: [],
};

describe('Setup Bundle JSON contract', () => {
  test('accepts a v1 recurring schedule with a dedicated Agent and Project target', () => {
    const schedule = {
      name: 'daily',
      prompt: 'Summarize the queue',
      schedule: { kind: 'cron', expr: '0 12 * * *', timezone: 'UTC' },
      target: {
        kind: 'dedicated',
        agent: 'helper',
        workspace: { kind: 'project', projectSlug: 'starter' },
      },
    };
    expect(
      parseSetupBundle({ ...bundle, schedules: [schedule] }).schedules,
    ).toEqual([schedule]);
  });

  test.each([
    { schemaVersion: 2 },
    { metadata: { ...bundle.metadata, createdAt: '2026-02-31T00:00:00.000Z' } },
    { accounts: [] },
    { projects: [{ slug: 'starter', name: 'Starter', conversations: [] }] },
    {
      agents: [
        {
          slug: 'helper',
          name: 'Helper',
          prompt: 'Help',
          execution: { apiKey: 'fixture' },
        },
      ],
    },
    { skills: [{ name: 'guide', body: 'Example', token: 'fixture' }] },
    {
      schedules: [
        {
          name: 'daily',
          prompt: 'Help',
          schedule: { kind: 'every', everyMs: 60000, enabled: true },
        },
      ],
    },
    {
      schedules: [
        {
          name: 'daily',
          prompt: 'Help',
          schedule: { kind: 'every', everyMs: 60000 },
          target: {
            kind: 'dedicated',
            agent: 'helper',
            conversationId: 'private-id',
          },
        },
      ],
    },
  ])('refuses an incompatible envelope or nested declaration %#', (patch) => {
    expect(() => parseSetupBundle({ ...bundle, ...patch })).toThrow(
      'Invalid Setup Bundle',
    );
  });
});
