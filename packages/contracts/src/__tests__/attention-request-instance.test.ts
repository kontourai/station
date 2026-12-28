import { expect, test } from 'vitest';
import { type AttentionItem, isAttentionRequest } from '../attention.js';
import { requestInstanceKey } from '../attention-request-instance.js';

const row = {
  id: 'row',
  title: 'Request',
  createdAt: 't1',
  updatedAt: 't1',
  openHref: '/inbox',
};
const reference = {
  threadId: 'session',
  requestId: 'request',
  requestEventId: 'opening',
};

const fixtures = {
  approval: {
    item: {
      ...row,
      kind: 'approval',
      actions: [],
      source: { notificationId: 'notice', notificationSource: 'fixture' },
    },
    key: 'notice:notice',
  },
  // One per automation: a later run that stops the same way is the same request.
  'automation-stopped': {
    item: {
      ...row,
      id: 'automation-stopped:job-1',
      kind: 'automation-stopped',
      source: { jobName: 'digest', jobId: 'job-1' },
      openHref: '/automations?job=digest&run=run-1',
    },
    key: 'automation-stopped:job-1',
  },
  'message-delivery': {
    item: {
      ...row,
      id: 'message-delivery:chat',
      kind: 'message-delivery',
      sessionId: 'session',
      conversationId: 'chat',
      count: 1,
      notSent: 1,
      source: { threadId: 'session', clientTurnIds: ['turn'] },
      openHref: '/',
    },
    key: 'message-delivery:chat',
  },
  // One per asking: the same question asked again is another request.
  'task-question': {
    item: {
      ...row,
      id: 'task-question:task:["created","tier",2]',
      kind: 'task-question',
      source: { taskId: 'task', key: 'tier', version: 2 },
      openHref: '/tasks/task',
    },
    key: 'task-question:task:["created","tier",2]',
  },
  review_pending: {
    item: {
      ...row,
      kind: 'review_pending',
      requestReference: reference,
      source: { threadId: 'session' },
    },
    key: 'event:opening',
  },
  needs_input: {
    item: {
      ...row,
      kind: 'needs_input',
      inputReference: reference,
      source: { threadId: 'session' },
    },
    key: 'event:opening',
  },
  'device-pairing': {
    item: {
      ...row,
      kind: 'device-pairing',
      deviceName: 'Fixture',
      viewerCanDecide: true,
      source: { requestId: 'pair' },
    },
    key: 'pairing:pair',
  },
  'tool-request': {
    item: { ...row, kind: 'tool-request', source: { requestId: 'tool' } },
    key: 'tool-request:tool',
  },
  'proposed-change': {
    item: {
      ...row,
      kind: 'proposed-change',
      path: 'fixture.txt',
      contentKind: 'text',
      sourceRuntime: 'fixture',
      source: { projectSlug: 'project', proposedChangeId: 'change' },
    },
    key: 'proposed-change:change',
  },
  'automations-held': {
    item: {
      ...row,
      kind: 'automations-held',
      source: { jobIds: ['job'] },
    },
    key: row.id,
  },
  'access-tokens-waiting': {
    item: {
      ...row,
      kind: 'access-tokens-waiting',
      source: { tokenIds: ['token'] },
    },
    key: row.id,
  },
  'login-owner': {
    item: {
      ...row,
      kind: 'login-owner',
      source: { login: 'casey@example.test' },
      openHref: '/',
    },
    key: row.id,
  },
  'device-owner': {
    item: {
      ...row,
      kind: 'device-owner',
      source: {
        deviceId: 'phone-1',
        deviceName: 'Old phone',
        addedAt: 0,
        scope: 'orchestration:read',
      },
      openHref: '/station/devices',
    },
    key: row.id,
  },
  'plugin-lifecycle-proposal': {
    item: {
      ...row,
      kind: 'plugin-lifecycle-proposal',
      rationale: 'Fixture',
      proposalKind: 'install',
      author: { principal: 'agent' },
      source: { proposalId: 'plugin' },
    },
    key: 'plugin-proposal:plugin',
  },
  'gate-review': {
    item: {
      ...row,
      kind: 'gate-review',
      pendingDecisions: 1,
      source: {
        projectSlug: 'project',
        reviewSessionRef: 'review',
        workflowSubjectRef: 'flow',
      },
    },
    key: 'gate-review:review',
  },
  'gate-exception': {
    item: {
      ...row,
      kind: 'gate-exception',
      limitExceeded: true,
      source: {
        projectSlug: 'project',
        threadId: 'session',
        runId: 'run',
        gateId: 'gate',
      },
    },
    key: 'gate-exception:project:run:gate',
  },
  'session-failed': null,
  'setup-incomplete': null,
  'gate-route-back': null,
  'gate-blocked': null,
  'pull-request-feedback': null,
  'follow-up-due': null,
  notice: null,
} satisfies Record<
  AttentionItem['kind'],
  { item: AttentionItem; key: string } | null
>;

test.each(Object.entries(fixtures))(
  'classifies %s and builds a stable key for every request kind',
  (kind, fixture) => {
    const itemKind = kind as AttentionItem['kind'];
    expect(Boolean(fixture)).toBe(isAttentionRequest({ kind: itemKind }));
    if (!fixture) return;
    expect(requestInstanceKey(fixture.item)).toBe(fixture.key);
    expect(
      requestInstanceKey({
        ...fixture.item,
        updatedAt: 't2',
        title: 'Rewritten',
      }),
    ).toBe(fixture.key);
    expect(
      requestInstanceKey({
        ...fixture.item,
        requestInstanceId: 'server-opening',
      }),
    ).toBe('server-opening');
  },
);

test('an older peer keeps the same key across enrichment while exact local questions differ by event', () => {
  const peer = {
    ...fixtures.review_pending.item,
    environmentKind: 'peer' as const,
    peerRequestReference: {
      taskId: 'task',
      environmentId: 'peer',
      requestId: 'request',
    },
  };
  expect(requestInstanceKey(peer)).toBe('peer:peer:task:request');
  expect(
    requestInstanceKey({
      ...peer,
      updatedAt: 't2',
      peerRequestReference: { ...peer.peerRequestReference, ...reference },
    }),
  ).toBe('peer:peer:task:request');
  const question = fixtures.needs_input.item;
  expect(
    requestInstanceKey({
      ...question,
      inputReference: { ...reference, requestEventId: 'next' },
    }),
  ).toBe('event:next');
  expect(
    requestInstanceKey({
      ...fixtures.approval.item,
      actions: [{ id: 'accept', label: 'Needs load' }],
    }),
  ).toBe('notice:notice');
});
