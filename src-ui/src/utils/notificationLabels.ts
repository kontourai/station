import type { AttentionItem } from '@kontourai/station-contracts/attention';

/**
 * Human labels for notification categories and attention kinds.  Categories
 * arrive from distinct server projections, so this is deliberately the one
 * presentation map rather than two almost-identical local switches.
 */
const NOTIFICATION_LABELS: Readonly<Record<string, string>> = {
  approval: 'Approval request',
  'approval-request': 'Approval request',
  needs_input: 'Input needed',
  review_pending: 'Review pending',
  'turn-completed': 'Turn completed',
  'turn-failed': 'Turn failed',
  'turn-stopped': 'Turn stopped',
  'session-failed': 'Session failed',
  'gate-route-back': 'Route back',
  'gate-blocked': 'Gate blocked',
  'gate-exception': 'Exception pending',
  // The attention kind and the notification category for the same fact
  // (#765 D5) — one map so the two surfaces cannot drift.
  'device-pairing': 'Device pairing',
  'pairing-request': 'Device pairing',
  // #1536 D8: Station's own Agent cannot run yet.
  'setup-incomplete': 'Setup incomplete',
  // #2064 D4: the two kinds Review used to own alone. Verdict vocabulary
  // applies here too — a proposed change is DECIDED (approve/reject), a gate
  // review is READ, and neither is an "approval request".
  'proposed-change': 'Change pending',
  'gate-review': 'Gate review',
  // #2323 S5: an agent asked a person to install, update or remove a plugin.
  'plugin-lifecycle-proposal': 'Plugin proposal',
  'tool-request': 'Tool request',
  // The attention kind and the notification category for the same fact:
  // pull request feedback paused, or its chat's agent stopped with it
  // waiting.
  'pull-request-feedback': 'Agent feedback',
  // The scheduler's own notices speak of automations, never the scheduler.
  'scheduler-unhealthy': 'Automations',
  'job-failure': 'Automation failed',
};

export function notificationCategoryLabel(category: string): string {
  // An unknown kind reads as a sentence ("Some new kind"), never a slug or a
  // string of capitalised words ("Scheduler Unhealthy").
  const words = category.replaceAll(/[-_]+/g, ' ').trim().toLowerCase();
  return (
    NOTIFICATION_LABELS[category] ??
    `${words.charAt(0).toUpperCase()}${words.slice(1)}`
  );
}

export function attentionKindLabel(kind: AttentionItem['kind']): string {
  return notificationCategoryLabel(kind);
}
