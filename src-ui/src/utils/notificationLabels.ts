import type { AttentionItem } from '@kontourai/station-contracts/attention';

/**
 * Human labels for notification categories and attention kinds.  Categories
 * arrive from distinct server projections, so this is deliberately the one
 * presentation map rather than two almost-identical local switches.
 */
const NOTIFICATION_LABELS: Readonly<Record<string, string>> = {
  approval: 'Needs approval',
  'approval-request': 'Needs approval',
  needs_input: 'Needs input',
  review_pending: 'Waiting on you',
  'turn-completed': 'Done',
  'turn-failed': 'Failed',
  'turn-stopped': 'Stopped',
  'session-failed': 'Failed',
  'gate-route-back': 'Route back',
  'gate-blocked': 'Gate blocked',
  'gate-exception': 'Needs a decision',
  // The attention kind and the notification category for the same fact
  // (#765 D5) — one map so the two surfaces cannot drift.
  'device-pairing': 'Needs approval',
  'pairing-request': 'Needs approval',
  // #1536 D8: Station's own Agent cannot run yet.
  'setup-incomplete': 'Blocked',
  'automations-held': "Won't run",
  'access-tokens-waiting': 'Access tokens',
  'login-owner': 'Your sign-ins',
  'device-owner': 'Your devices',
  // #2064 D4: the two kinds Review used to own alone. Verdict vocabulary
  // applies here too — a proposed change is DECIDED (approve/reject), a gate
  // review is READ, and neither is an "approval request".
  'proposed-change': 'Needs approval',
  'gate-review': 'Gate review',
  // #2323 S5: an agent asked a person to install, update or remove a plugin.
  'plugin-lifecycle-proposal': 'Needs approval',
  'tool-request': 'Needs approval',
  // Each of its runs stops until its owner moves or changes it.
  'automation-stopped': 'Needs a decision',
  // The attention kind and the notification category for the same fact:
  // pull request feedback paused, or its chat's agent stopped with it
  // waiting.
  'pull-request-feedback': 'Agent feedback',
  // The scheduler's own notices speak of automations, never the scheduler.
  'scheduler-unhealthy': 'Automations',
  'job-failure': 'Failed',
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
