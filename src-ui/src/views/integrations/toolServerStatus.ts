import type { IntegrationLifecycleResult } from '@kontourai/station-sdk';

export interface ToolServerStatus {
  label: string;
  tone: 'neutral' | 'positive' | 'caution';
  action?: 'Turn on' | 'Check now' | 'Sign in' | 'Set up';
  reason?: string;
}

export function toolServerStatus(
  server: Pick<
    IntegrationLifecycleResult,
    'enabled' | 'probe' | 'restartRequired'
  >,
): ToolServerStatus {
  if (server.restartRequired)
    return { label: 'Restart Station to apply', tone: 'caution' };
  if (server.enabled === false)
    return { label: 'Off', tone: 'neutral', action: 'Turn on' };
  const { probe } = server;
  if (!probe)
    return { label: 'Not checked yet', tone: 'neutral', action: 'Check now' };
  if (probe.ok)
    return {
      label: `Connected · ${probe.toolCount} ${probe.toolCount === 1 ? 'tool' : 'tools'}`,
      tone: 'positive',
    };
  const state = probe.authorization?.state;
  const reason =
    probe.error ??
    (probe.authorization && 'reason' in probe.authorization
      ? probe.authorization.reason
      : undefined);
  if (state === 'client-id-required')
    return { label: 'Needs setup', tone: 'caution', action: 'Set up', reason };
  if (
    state === 'never-authorized' ||
    state === 'awaiting-operator-consent' ||
    state === 'authorization-failed' ||
    state === 'token-expired-refresh-failed'
  )
    return {
      label: 'Needs sign-in',
      tone: 'caution',
      action: 'Sign in',
      reason,
    };
  return {
    label: 'Needs attention',
    tone: 'caution',
    action: 'Check now',
    reason,
  };
}
