import { isObjectRecord } from './record-guard.js';

export const INTERRUPTION_KINDS = [
  'approval',
  'access-request',
  'mention',
  'agent-message',
  'chat-finished',
  'chat-failed',
  'automation-failed',
  'monitor-result',
  'pull-request',
  'app-update',
  'other',
] as const;

export type InterruptionKind = (typeof INTERRUPTION_KINDS)[number];

export const INTERRUPTION_CHOICES = ['popup', 'bell', 'off'] as const;
export type InterruptionChoice = (typeof INTERRUPTION_CHOICES)[number];
export type InterruptionChoices = Partial<Record<string, InterruptionChoice>>;

export const BLOCKING_INTERRUPTION_KINDS = [
  'approval',
  'access-request',
] as const;

export const INTERRUPTION_DEFAULTS: Readonly<
  Record<InterruptionKind, InterruptionChoice>
> = {
  approval: 'popup',
  'access-request': 'popup',
  mention: 'popup',
  'agent-message': 'popup',
  'chat-finished': 'bell',
  'chat-failed': 'popup',
  'automation-failed': 'popup',
  'monitor-result': 'bell',
  'pull-request': 'bell',
  'app-update': 'popup',
  other: 'popup',
};

const CATEGORY_KINDS = new Map<string, InterruptionKind>([
  ['approval-request', 'approval'],
  ['pairing-request', 'access-request'],
  ['room-mention', 'mention'],
  ['agent-info', 'agent-message'],
  ['agent-attention', 'agent-message'],
  ['agent-done', 'agent-message'],
  ['agent-failed', 'agent-message'],
  ['turn-completed', 'chat-finished'],
  ['turn-failed', 'chat-failed'],
  ['turn-stopped', 'chat-failed'],
  ['job-failure', 'automation-failed'],
  ['scheduler-unhealthy', 'automation-failed'],
  ['job-missed', 'automation-failed'],
  ['external-monitor', 'monitor-result'],
  ['failing-checks', 'pull-request'],
  ['review-findings', 'pull-request'],
  ['review-threads', 'pull-request'],
]);

export function interruptionKindForCategory(
  category: string,
): InterruptionKind {
  return CATEGORY_KINDS.get(category) ?? 'other';
}

export const SNOOZE_SHORTCUT_IDS = [
  'in-1-hour',
  'in-3-hours',
  'this-evening',
  'tomorrow-morning',
  'this-weekend',
  'next-week',
] as const;

export const DEFAULT_SNOOZE_SHORTCUTS: readonly (typeof SNOOZE_SHORTCUT_IDS)[number][] =
  ['in-1-hour', 'this-evening', 'tomorrow-morning', 'next-week'];

export const INTERRUPTION_PREFERENCE_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_INTERRUPTION_CHOICES = 32;

export function validInterruptionChoice(
  kind: string,
  choice: unknown,
): boolean {
  return (
    INTERRUPTION_PREFERENCE_ID.test(kind) &&
    INTERRUPTION_CHOICES.some((candidate) => candidate === choice) &&
    (choice !== 'off' ||
      !BLOCKING_INTERRUPTION_KINDS.some((blocking) => blocking === kind))
  );
}

export function isInterruptionChoices(
  value: unknown,
): value is InterruptionChoices {
  if (!isObjectRecord(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= MAX_INTERRUPTION_CHOICES &&
    entries.every(([kind, choice]) => validInterruptionChoice(kind, choice))
  );
}

export function isSnoozeShortcuts(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 4 &&
    new Set(value).size === value.length &&
    value.every(
      (id) => typeof id === 'string' && INTERRUPTION_PREFERENCE_ID.test(id),
    )
  );
}

export function mergeInterruptionChoices(
  current: InterruptionChoices | undefined,
  patch: Readonly<Record<string, InterruptionChoice | null>>,
): InterruptionChoices {
  const choices = { ...current };
  for (const [kind, choice] of Object.entries(patch)) {
    if (choice === null) delete choices[kind];
    else choices[kind] = choice;
  }
  return choices;
}
