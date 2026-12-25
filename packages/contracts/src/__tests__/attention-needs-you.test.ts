import { expect, test } from 'vitest';
import { type AttentionItem, isNeedsYouAttentionItem } from '../attention';

const needsYou = {
  approval: true,
  'automation-stopped': true,
  'device-pairing': true,
  'gate-blocked': false,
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
