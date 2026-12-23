import { expect, test } from 'vitest';
import {
  type AttentionItem,
  attentionProjectCounts,
  canMarkAttentionItemDone,
  isAttentionRequest,
  isKnownAttentionKind,
  isNeedsYouAttentionItem,
} from '../attention';

/** Whether each kind counts, and whether it asks for an answer. */
const rules = {
  approval: { counts: true, asks: true },
  'device-pairing': { counts: true, asks: true },
  // Counts until it is done or moved; opening it is not enough.
  'follow-up-due': { counts: true, asks: false },
  'gate-blocked': { counts: true, asks: false },
  'gate-exception': { counts: true, asks: true },
  'gate-review': { counts: true, asks: true },
  'gate-route-back': { counts: true, asks: false },
  needs_input: { counts: true, asks: true },
  'plugin-lifecycle-proposal': { counts: true, asks: true },
  'proposed-change': { counts: true, asks: true },
  'pull-request-feedback': { counts: true, asks: false },
  review_pending: { counts: true, asks: true },
  'session-failed': { counts: true, asks: false },
  // Still true after any press here, so it would never leave the number.
  'setup-incomplete': { counts: false, asks: false },
  // Counts until the Task is answered, moved on or finished.
  'task-waiting': { counts: true, asks: false },
  'tool-request': { counts: true, asks: true },
} satisfies Record<AttentionItem['kind'], { counts: boolean; asks: boolean }>;

const kinds = Object.keys(rules) as AttentionItem['kind'][];
const item = (
  kind: AttentionItem['kind'],
  extra: Record<string, unknown> = {},
) => ({ kind, ...extra }) as AttentionItem;

test.each(kinds)('%s counts and asks as listed', (kind) => {
  expect(isNeedsYouAttentionItem(item(kind))).toBe(rules[kind].counts);
  expect(isAttentionRequest(item(kind))).toBe(rules[kind].asks);
});

test.each([
  { acknowledgedAt: '2026-12-08T00:00:00Z' },
  { snoozedUntil: '2026-12-09T00:00:00Z' },
])('nothing counts or asks once it is dealt with: %j', (state) => {
  for (const kind of kinds) {
    expect(isNeedsYouAttentionItem(item(kind, state)), kind).toBe(false);
    expect(isAttentionRequest(item(kind, state)), kind).toBe(false);
  }
});

test('a failure from before the counting began is listed but not counted', () => {
  const earlier = item('session-failed', { earlier: true });
  expect(isNeedsYouAttentionItem(earlier)).toBe(false);
  expect(canMarkAttentionItemDone(earlier)).toBe(true);
});

test('what failed or was cut off can be marked done; a request cannot', () => {
  const cutOff = item('needs_input', { interrupted: { conversationId: 'c' } });
  expect(isNeedsYouAttentionItem(cutOff)).toBe(true);
  expect(isAttentionRequest(cutOff)).toBe(false);
  expect(canMarkAttentionItemDone(cutOff)).toBe(true);
  expect(canMarkAttentionItemDone(item('session-failed'))).toBe(true);
  for (const kind of kinds.filter((kind) => rules[kind].asks))
    expect(canMarkAttentionItemDone(item(kind)), kind).toBe(false);
});

test('a due follow-up or a waiting Task cannot be marked done from a list', () => {
  expect(canMarkAttentionItemDone(item('follow-up-due'))).toBe(false);
  expect(canMarkAttentionItemDone(item('task-waiting'))).toBe(false);
});

test('a kind this build does not know is recognised as such', () => {
  expect(isKnownAttentionKind('session-failed')).toBe(true);
  expect(isKnownAttentionKind('follow-up-due')).toBe(true);
  expect(isKnownAttentionKind('from-a-newer-station')).toBe(false);
  expect(isKnownAttentionKind('toString')).toBe(false);
});

test('a Project counts its failures with its requests, one per thing', () => {
  const counts = attentionProjectCounts([
    item('approval', { projectSlug: 'web' }),
    item('session-failed', { projectSlug: 'web' }),
    item('session-failed', { projectSlug: 'web' }),
    item('session-failed', { projectSlug: 'web', earlier: true }),
    item('session-failed', { projectSlug: 'docs' }),
  ]);
  expect([...counts]).toEqual([
    ['web', 3],
    ['docs', 1],
  ]);
});
