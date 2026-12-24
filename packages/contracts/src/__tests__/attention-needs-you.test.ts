import { expect, test } from 'vitest';
import {
  type AttentionItem,
  attentionProjectCounts,
  canMarkAttentionItemDone,
  isAttentionRequest,
  isNeedsYouAttentionItem,
  readAttentionItem,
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
  notice: { counts: true, asks: false },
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

const fromNewerStation = (extra: Record<string, unknown> = {}) =>
  readAttentionItem({
    id: 'later:1',
    kind: 'from-a-newer-station',
    title: 'Three automations are held',
    body: 'They run again once you decide.',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T11:00:00.000Z',
    projectSlug: 'web',
    source: { secret: 'not shown' },
    openHref: '/automations',
    ...extra,
  } as never);

test('a kind this build does not know is a notice that counts', () => {
  const notice = fromNewerStation();
  expect(notice).toEqual({
    id: 'later:1',
    kind: 'notice',
    title: 'Three automations are held',
    body: 'They run again once you decide.',
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T11:00:00.000Z',
    projectSlug: 'web',
    source: { kind: 'from-a-newer-station' },
    openHref: '/automations',
  });
  expect(isNeedsYouAttentionItem(notice)).toBe(true);
  expect([...attentionProjectCounts([notice])]).toEqual([['web', 1]]);
  // Nobody here knows what finishing it means, so no list offers it.
  expect(canMarkAttentionItemDone(notice)).toBe(false);
  expect(
    isNeedsYouAttentionItem(
      fromNewerStation({ snoozedUntil: '2099-01-01T00:00:00.000Z' }),
    ),
  ).toBe(false);
});

test.each(['toString', '__proto__', 7, undefined])(
  'an unreadable kind (%s) still becomes a notice',
  (kind) => {
    expect(fromNewerStation({ kind }).kind).toBe('notice');
  },
);

test('a notice shows even without the usual fields', () => {
  expect(
    fromNewerStation({
      title: ' ',
      body: { a: 1 },
      createdAt: undefined,
      updatedAt: 'soon',
      projectSlug: 7,
    }),
  ).toEqual({
    id: 'later:1',
    kind: 'notice',
    title: 'Something needs you',
    createdAt: '1970-01-01T00:00:00.000Z',
    updatedAt: '1970-01-01T00:00:00.000Z',
    source: { kind: 'from-a-newer-station' },
    openHref: '/automations',
  });
});

test.each([
  'https://elsewhere.test',
  '//elsewhere.test',
  '/\\elsewhere.test',
  'javascript:alert(1)',
])('a notice never leads out of the app (%s)', (openHref) => {
  expect(fromNewerStation({ openHref })).not.toHaveProperty('openHref');
});

test('a known kind is passed on as it is', () => {
  const known = item('session-failed', { title: 'Export' });
  expect(readAttentionItem(known)).toBe(known);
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
