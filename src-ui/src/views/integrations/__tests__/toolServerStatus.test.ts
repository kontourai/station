import type { ToolServerProbeResult } from '@kontourai/station-contracts/tool';
import { expect, test } from 'vitest';
import { toolServerStatus } from '../toolServerStatus';

const failed = {
  ok: false,
  toolCount: 0,
  checkedAt: '2026-01-01T00:00:00Z',
};

test('names connected, sign-in, setup, attention, unchecked and off states from probe evidence', () => {
  const statuses = [
    toolServerStatus({ probe: { ...failed, ok: true, toolCount: 3 } }),
    ...(
      [
        { state: 'never-authorized' },
        { state: 'awaiting-operator-consent' },
        { state: 'authorization-failed', reason: 'Authorization was denied' },
        { state: 'token-expired-refresh-failed', reason: 'The sign-in ended' },
        { state: 'client-id-required', reason: 'Client ID required' },
      ] satisfies NonNullable<ToolServerProbeResult['authorization']>[]
    ).map((authorization) =>
      toolServerStatus({ probe: { ...failed, authorization } }),
    ),
    toolServerStatus({ probe: { ...failed, error: 'Connection failed' } }),
    toolServerStatus({}),
    toolServerStatus({ enabled: false, probe: failed }),
    toolServerStatus({ enabled: false, restartRequired: true }),
  ];
  expect(statuses.map(({ label, action }) => [label, action])).toEqual([
    ['Connected · 3 tools', undefined],
    ['Needs sign-in', 'Sign in'],
    ['Needs sign-in', 'Sign in'],
    ['Needs sign-in', 'Sign in'],
    ['Needs sign-in', 'Sign in'],
    ['Needs setup', 'Set up'],
    ['Needs attention', 'Check now'],
    ['Not checked yet', 'Check now'],
    ['Off', 'Turn on'],
    ['Restart Station to apply', undefined],
  ]);
  expect(statuses[6].reason).toBe('Connection failed');
});
