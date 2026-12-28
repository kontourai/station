import { expect, test } from 'vitest';
import {
  type AttentionItem,
  attentionCountForProject,
  attentionProjectCounts,
  isNeedsYouAttentionItem,
} from '../attention';

const needsYou = {
  approval: true,
  'automation-stopped': true,
  'device-pairing': true,
  'gate-blocked': false,
  'automations-held': true,
  'access-tokens-waiting': true,
  'login-owner': true,
  'device-owner': true,
  'gate-exception': true,
  'gate-review': true,
  'gate-route-back': false,
  needs_input: true,
  'plugin-lifecycle-proposal': true,
  'proposed-change': true,
  'pull-request-feedback': false,
  review_pending: true,
  'session-failed': false,
  'setup-incomplete': false,
  'tool-request': true,
} satisfies Record<AttentionItem['kind'], boolean>;

test('every attention kind is classified once as Needs you or an update', () => {
  for (const kind of Object.keys(needsYou) as AttentionItem['kind'][]) {
    expect(isNeedsYouAttentionItem({ kind }), kind).toBe(needsYou[kind]);
    expect(
      isNeedsYouAttentionItem({ kind, acknowledgedAt: '2026-12-08T00:00:00Z' }),
      kind,
    ).toBe(false);
    expect(
      isNeedsYouAttentionItem({ kind, snoozedUntil: '2026-12-09T00:00:00Z' }),
      kind,
    ).toBe(false);
  }
});

test('an engine that needs a sign-in counts for the person, not for a Project', () => {
  const item = {
    id: 'session-failed:t',
    kind: 'session-failed',
    title: 'Fix the login redirect',
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    projectSlug: 'alpha',
    openHref: '/',
    source: { threadId: 't' },
    signInNeeded: true,
  } as AttentionItem;
  expect(isNeedsYouAttentionItem(item)).toBe(true);
  expect(
    isNeedsYouAttentionItem({
      ...item,
      acknowledgedAt: '2026-12-09T00:00:00Z',
    }),
  ).toBe(false);
  expect(attentionCountForProject([item], 'alpha')).toBe(0);
  expect(attentionProjectCounts([item]).size).toBe(0);
});
