import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { reviewInboxConversation } from '../conversation-inbox-review.js';
import { EventStore } from '../event-store.js';

const temp = trackTempDirs();
test('personal review requires a finished reply and checks evidence across the lineage', () => {
  const events = new EventStore(join(temp('review-inbox-'), 'events.sqlite'));
  const createdAt = '2026-12-01T12:00:00Z';
  const provider = 'claude';
  try {
    for (const threadId of ['chat', 'successor']) {
      events.upsertSession({
        threadId,
        provider,
        status: 'ready',
        createdAt,
        updatedAt: createdAt,
      });
      events.appendEvent({
        eventId: threadId + '-started',
        threadId,
        sessionId: threadId,
        provider,
        method: 'session.started',
        createdAt,
      });
    }
    const checks = {
      currentChat: null,
      requirePullRequest: false,
      requireWorktree: false,
    };
    const source: Parameters<typeof reviewInboxConversation>[2] = {
      events,
      lineage: () => ['chat', 'successor'],
      current: () => 'successor',
      owns: () => true,
      busy: () => false,
      hasWorktree: () => false,
      output: () => undefined,
      links: () => [],
      merged: () => false,
    };
    const review = (overrides: Partial<typeof source> = {}) =>
      reviewInboxConversation('chat', checks, { ...source, ...overrides });
    expect(review()).toHaveProperty('reason');
    function complete(eventId: string) {
      events.appendEvent({
        eventId,
        threadId: 'successor',
        provider,
        turnId: eventId,
        createdAt,
        method: 'turn.completed',
        finishReason: 'stop',
      });
    }
    complete('finished');
    const first = review();
    expect(first).toMatchObject({
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      merged: 0,
      removed: 0,
    });
    expect(review({ owns: () => false })).toHaveProperty('reason');
    expect(review({ busy: () => true })).toHaveProperty('reason');
    expect(
      reviewInboxConversation(
        'chat',
        { ...checks, currentChat: 'successor' },
        source,
      ),
    ).toHaveProperty('reason');
    expect(
      reviewInboxConversation(
        'chat',
        { ...checks, requireWorktree: true },
        source,
      ),
    ).toHaveProperty('reason');
    expect(
      reviewInboxConversation(
        'chat',
        { ...checks, requirePullRequest: true },
        source,
      ),
    ).toHaveProperty('reason');
    expect(review({ links: () => ['pending'] })).toHaveProperty('reason');
    const tree = { hasWorktree: (id: string) => id === 'chat' };
    expect(review(tree)).toHaveProperty('reason');
    const linked = {
      ...source,
      ...tree,
      links: () => ['merged'],
      merged: () => true,
    };
    expect(
      reviewInboxConversation(
        'chat',
        { ...checks, requirePullRequest: true, requireWorktree: true },
        {
          ...linked,
          output: (sessionId) => ({
            sessionId,
            state: 'settled',
            outcome: 'discarded',
            actor: { kind: 'person', id: 'owner' },
            requestKey: 'k',
            repoPath: '/repo',
            worktreePath: '/tree',
            branch: 'feature',
            baseRef: 'main',
            requestedAt: createdAt,
            evidence: { removedWorktree: true, removedBranch: true },
          }),
        },
      ),
    ).toMatchObject({ merged: 1, removed: 1 });
    complete('another');
    expect(review().revision).not.toEqual(first.revision);
    events.appendEvent({
      eventId: 'working',
      method: 'turn.started',
      threadId: 'successor',
      provider,
      turnId: 'working',
      createdAt,
      prompt: 'continue',
    });
    expect(review()).toHaveProperty('reason');
  } finally {
    events.close();
  }
});
