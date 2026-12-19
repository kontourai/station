import type { AttentionItem } from '@kontourai/station-contracts/attention';
import { requestInstanceKey } from '@kontourai/station-contracts/attention-request-instance';
import { expect, test } from 'vitest';
import { scopedInboxReceipts } from '../inbox-receipts';
import { inboxRequestRows } from '../inbox-requests';

const base = {
  id: 'projection-row',
  title: 'Fixture',
  createdAt: 't0',
  updatedAt: 't0',
  openHref: '/inbox',
};
const review = {
  ...base,
  kind: 'gate-review',
  pendingDecisions: 1,
  source: {
    projectSlug: 'project',
    reviewSessionRef: 'review',
    workflowSubjectRef: 'flow',
  },
} satisfies AttentionItem;
const approval = {
  ...base,
  kind: 'approval',
  requestInstanceId: 'event:opening',
  actions: [],
  source: { notificationId: 'fixture', notificationSource: 'fixture' },
} satisfies AttentionItem;

test('receipt replacement leaves rows and unrelated instances intact and retires only on a covered absence', () => {
  const client = {};
  const overlay = scopedInboxReceipts(client, 'origin', 'viewer');
  const key = requestInstanceKey(review);
  overlay.record(key, 'Reviewed.', review);
  expect(inboxRequestRows([review, approval])).toEqual([review, approval]);
  expect(overlay.receiptFor(key)).toBe('Reviewed.');
  expect(overlay.receiptFor(requestInstanceKey(approval))).toBeUndefined();

  overlay.retireAbsent(
    [approval],
    [{ source: 'gate-reviews', projectSlug: 'project', reason: 'Unavailable' }],
  );
  expect(overlay.receiptFor(key)).toBe('Reviewed.');
  overlay.retireAbsent(
    [approval],
    [
      {
        source: 'gate-reviews',
        projectSlug: 'other-project',
        reason: 'Unavailable',
      },
    ],
  );
  overlay.retireAbsent([review], []);
  expect(overlay.receiptFor(key)).toBeUndefined();
  overlay.record(key, 'Reviewed.', review);
  expect(
    scopedInboxReceipts(client, 'origin', 'another-viewer').receiptFor(key),
  ).toBeUndefined();
  expect(
    scopedInboxReceipts(client, 'origin', 'viewer').receiptFor(key),
  ).toBeUndefined();
});

test('projection de-duplication prefers the approval over its lifecycle shadow and otherwise keeps first server order', () => {
  const shadow = {
    ...base,
    kind: 'review_pending',
    requestInstanceId: approval.requestInstanceId,
    source: { threadId: 'chat' },
  } satisfies AttentionItem;
  expect(
    inboxRequestRows([
      shadow,
      review,
      approval,
      { ...approval, title: 'Duplicate' },
    ]),
  ).toEqual([approval, review]);
});
