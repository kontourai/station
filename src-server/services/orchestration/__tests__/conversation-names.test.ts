import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';
import {
  buildOrchestrationSessionSummary,
  conversationNameOption,
} from '../orchestration-session-state.js';
import { notificationChatTitle } from '../session-sender-identity.js';

const makeTempDir = trackTempDirs();
const ROOT = 'claude:1788628457157';
const CHILD = `${ROOT}:session:3329a9d6-acde-4143-8421-b0b99bf6f0da`;
const OWNER = 'human:local:operator';
const AT = '2026-12-22T10:00:00.000Z';
const NAME = 'Friday notes';

describe('a name a person gives an engine chat', () => {
  let path: string;
  let store: EventStore;

  beforeEach(() => {
    path = join(makeTempDir('conversation-names-'), 'orchestration.sqlite');
    store = new EventStore(path);
  });
  afterEach(() => store.close());

  function start(threadId: string, metadata: Record<string, unknown> = {}) {
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      createdAt: AT,
      updatedAt: AT,
    } as never);
    store.appendEvent({
      eventId: `${threadId}-started`,
      provider: 'claude',
      threadId,
      createdAt: AT,
      method: 'session.started',
      sessionId: threadId,
      metadata: { userId: OWNER, agentSlug: 'claude', ...metadata },
    } as never);
  }
  function prompt(threadId: string, turnId: string, text: string) {
    store.appendEvent({
      eventId: `${threadId}-${turnId}`,
      provider: 'claude',
      threadId,
      createdAt: AT,
      method: 'turn.started',
      turnId,
      prompt: text,
    } as never);
  }
  function continueInChild() {
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: CHILD,
      createdAt: AT,
    });
    start(CHILD);
    prompt(CHILD, 'turn-2', 'Now add the known issues');
  }
  const listed = () =>
    store.listConversationHistoryPage({ ownerUserId: OWNER, limit: 10 })
      .records[0];
  const summary = (threadId: string) =>
    buildOrchestrationSessionSummary({
      persisted: {
        provider: 'claude',
        threadId,
        status: 'ready',
        createdAt: AT,
        updatedAt: AT,
      } as never,
      events: store
        .listSessionProjectionEvents(threadId)
        .map((event) => event.payload),
      ...conversationNameOption(store, threadId),
      answerability: { answerable: false } as never,
    });
  /** Every stored title a surface can show for the conversation. */
  const titles = (threadId: string) => [
    listed()?.title,
    store.conversationTitle([ROOT, threadId]),
    summary(threadId).displayTitle,
    store.workMapSessions([threadId]).get(threadId)?.title,
  ];

  test('shows everywhere, over a prompt, a generated and a delegation title', () => {
    start(ROOT, {
      delegationTitle: 'Release delegate',
      delegation: { taskId: 'task-1', title: 'Release delegate' },
    });
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    store.setConversationName(ROOT, NAME);
    expect(titles(ROOT)).toEqual([NAME, NAME, NAME, NAME]);
    expect(listed()?.titleSource).toBe('user');
    expect(summary(ROOT).titleSource).toBe('user');
  });

  test('stays through a generated title, a prefix rename, later turns, a continuation and a restart', () => {
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    store.setConversationName(ROOT, NAME);
    store.recordGeneratedConversationTitle(ROOT, 'Weekly release notes');
    store.replaceConversationTitleWithPrefix(ROOT, 'Slack thread', [
      'Weekly',
      NAME,
    ]);
    prompt(ROOT, 'turn-1b', 'And the contributors');
    continueInChild();
    expect(titles(CHILD)).toEqual([NAME, NAME, NAME, NAME]);
    store.close();
    store = new EventStore(path);
    expect(titles(CHILD)).toEqual([NAME, NAME, NAME, NAME]);
  });

  test('a short name is shown as given, though a prompt that short is not a title', () => {
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    store.setConversationName(ROOT, 'ok');
    expect(titles(ROOT)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  test('clearing it brings back the automatic title, including one made since', () => {
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    store.setConversationName(ROOT, NAME);
    store.recordGeneratedConversationTitle(ROOT, 'Weekly release notes');
    store.setConversationName(ROOT, undefined);
    expect(listed()).toMatchObject({
      title: 'Weekly release notes',
      titleSource: 'generated',
    });
    expect(store.conversationTitle([ROOT])).toBe('Weekly release notes');
    expect(summary(ROOT).titleSource).toBeUndefined();
  });

  test('is found by message search under the new name, and goes with the chat', () => {
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    store.setConversationName(ROOT, NAME);
    expect(
      store
        .searchConversationMessages({
          query: 'release',
          ownerUserId: OWNER,
          limit: 5,
        })
        .map((match) => match.title),
    ).toEqual([NAME]);
    store.deleteThread(ROOT);
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Something else entirely');
    expect(store.conversationTitle([ROOT])).toBe('Something else entirely');
  });

  test('titles a notification, bounded and with secrets removed like any title', () => {
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    store.setConversationName(ROOT, NAME);
    expect(notificationChatTitle(store, ROOT)).toBe(NAME);
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    store.setConversationName(ROOT, `Rotate ${secret}`);
    expect(notificationChatTitle(store, ROOT)).toMatch(/^Rotate /);
    expect(notificationChatTitle(store, ROOT)).not.toContain(secret);
  });

  test('another conversation is not renamed', () => {
    start(ROOT);
    prompt(ROOT, 'turn-1', 'Draft the release notes for Friday');
    start('claude:other');
    prompt('claude:other', 'turn-1', 'Look at the flaky test');
    store.setConversationName(ROOT, NAME);
    expect(store.conversationTitle(['claude:other'])).toBe(
      'Look at the flaky test',
    );
  });
});
