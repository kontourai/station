/**
 * A dedicated automation chat started before #5863 took Station's run
 * preamble as its title. The next run renames it to the automation's name,
 * and never touches any other title.
 *
 * Real `ScheduledConversationRuns` and a real SQLite `EventStore`, wired the
 * way the runtime wires the port (`replaceConversationTitleWithPrefix`); the
 * inbox and turn reads are scripted, because placement is
 * `scheduled-conversation-run-dispatch.test.ts`'s.
 */
import { join } from 'node:path';
import type { SchedulerAutomationTarget } from '@kontourai/station-contracts/scheduler';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../../orchestration/event-store.js';
import {
  LEGACY_AUTOMATION_CHAT_TITLE_PREFIXES,
  ScheduledConversationRuns,
  type ScheduledConversationRunsPorts,
} from '../scheduled-conversation-runs.js';

const makeTempDir = trackTempDirs();

const OWNER = 'human:local:operator';
const ROOT = 'conversation:legacy-automation-chat';
const CHILD = `${ROOT}:session:2f0c1d5e-0d7b-4b55-9d11-3a1f6c9e2b10`;
const OLDER_PREAMBLE =
  '[Station] The automation "stale-pull-requests" is running. This message is from Station, not the person. No earlier run has succeeded.\n\nList stale pull requests.';
const NEWER_PREAMBLE =
  '[Station] This is a run of the automation "stale-pull-requests". This message is from Station, not the person. No earlier run has succeeded.\n\nList stale pull requests.';

describe('a legacy dedicated automation chat is renamed by its next run', () => {
  let store: EventStore;

  beforeEach(() => {
    store = new EventStore(
      join(makeTempDir('automation-chat-retitle-'), 'orchestration.sqlite'),
    );
  });

  afterEach(() => {
    store.close();
  });

  /**
   * A chat started before #5863 kept its first prompt's words as its stored
   * title (title derivation now names the automation instead, so the legacy
   * row is written the way those Stations still hold it).
   */
  function storeLegacyTitles(): void {
    (
      store as unknown as {
        db: { prepare(sql: string): { run(...args: unknown[]): unknown } };
      }
    ).db
      .prepare(
        `UPDATE orchestration_conversation_history
         SET title = substr(title_seed, 1, 79) || '…', title_source = 'prompt'
         FROM (SELECT ? AS title_seed)
         WHERE thread_id IN (?, ?)`,
      )
      .run(legacySeed, ROOT, CHILD);
  }
  let legacySeed = '';

  function seedConversation(firstPrompt: string): void {
    legacySeed = firstPrompt.replace(/\s+/g, ' ');
    store.upsertSession({
      provider: 'claude',
      threadId: ROOT,
      status: 'ready',
      createdAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-20T09:00:05.000Z',
    } as never);
    store.appendEvent({
      eventId: 'root-started',
      provider: 'claude',
      threadId: ROOT,
      createdAt: '2026-11-20T09:00:00.000Z',
      method: 'session.started',
      sessionId: ROOT,
      metadata: { userId: OWNER, agentSlug: 'claude' },
    } as never);
    store.appendEvent({
      eventId: 'root-turn',
      provider: 'claude',
      threadId: ROOT,
      createdAt: '2026-11-20T09:00:01.000Z',
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: firstPrompt,
    } as never);
    if (firstPrompt.startsWith('[Station] ')) storeLegacyTitles();
  }

  /** A later run landed on a continuation Session, which inherits the title. */
  function seedContinuation(): void {
    store.reserveNextConversationSession({
      conversationId: ROOT,
      predecessorSessionId: ROOT,
      proposedSessionId: CHILD,
      createdAt: '2026-11-21T09:00:00.000Z',
    });
    store.upsertSession({
      provider: 'claude',
      threadId: CHILD,
      status: 'ready',
      createdAt: '2026-11-21T09:00:00.000Z',
      updatedAt: '2026-11-21T09:00:05.000Z',
    } as never);
    store.appendEvent({
      eventId: 'child-started',
      provider: 'claude',
      threadId: CHILD,
      createdAt: '2026-11-21T09:00:00.000Z',
      method: 'session.started',
      sessionId: CHILD,
      metadata: { userId: OWNER, agentSlug: 'claude' },
    } as never);
    store.appendEvent({
      eventId: 'child-turn',
      provider: 'claude',
      threadId: CHILD,
      createdAt: '2026-11-21T09:00:01.000Z',
      method: 'turn.started',
      turnId: 'turn-2',
      prompt: NEWER_PREAMBLE,
    } as never);
    storeLegacyTitles();
  }

  function listedTitle(): { title: string; titleSource?: string } {
    const page = store.listConversationHistoryPage({
      ownerUserId: OWNER,
      limit: 20,
    });
    expect(page.records).toHaveLength(1);
    const [record] = page.records;
    return {
      title: record!.title,
      ...(record!.titleSource ? { titleSource: record!.titleSource } : {}),
    };
  }

  async function runOnce(
    target: SchedulerAutomationTarget,
    retitle?: ScheduledConversationRunsPorts['retitleConversation'],
  ) {
    const runner = new ScheduledConversationRuns({
      withdraw: () => false,
      personWait: () => ({ waitedMs: 0 }),
      waitsForPerson: () => false,
      submit: () =>
        ({ outcome: 'queued', entry: { state: 'queued' } }) as never,
      entry: () =>
        ({ state: 'sent', sessionId: ROOT, turnId: 'turn-run' }) as never,
      turnTerminal: () => ({ kind: 'completed' }),
      startDedicated: async () => {
        throw new Error('the conversation already exists');
      },
      isIndeterminateStart: () => false,
      retitleConversation:
        retitle ??
        ((conversationId, title, prefixes) =>
          store.replaceConversationTitleWithPrefix(
            conversationId,
            title,
            prefixes,
          )),
      pollMs: 5,
    });
    return runner.run({
      jobId: 'job-1',
      jobName: 'stale-pull-requests',
      jobLabel: 'Stale pull requests',
      runId: 'run-2',
      prompt: 'List stale pull requests.',
      target,
      createdBy: { userId: OWNER },
      lastSuccessAt: undefined,
      onConversationStarted: vi.fn(),
      onHandedOff: vi.fn(),
      signal: new AbortController().signal,
    });
  }

  const DEDICATED = {
    kind: 'dedicated',
    agent: 'claude',
    conversationId: ROOT,
  } as const;

  test.each([
    ['older', OLDER_PREAMBLE],
    ['newer', NEWER_PREAMBLE],
  ])(
    'the %s preamble title becomes the automation’s name',
    async (_wording, preamble) => {
      seedConversation(preamble);
      const before = listedTitle().title;
      expect(
        LEGACY_AUTOMATION_CHAT_TITLE_PREFIXES.some((prefix) =>
          before.startsWith(prefix),
        ),
      ).toBe(true);

      await expect(runOnce(DEDICATED)).resolves.toMatchObject({
        kind: 'completed',
      });

      expect(listedTitle()).toEqual({
        title: 'Stale pull requests',
        titleSource: 'provider',
      });
    },
  );

  test('every Session row of the conversation is renamed, so none can win the title back', async () => {
    seedConversation(OLDER_PREAMBLE);
    seedContinuation();

    await runOnce(DEDICATED);

    expect(listedTitle().title).toBe('Stale pull requests');
    expect(store.conversationTitle([CHILD])).toBe('Stale pull requests');
    expect(store.conversationTitle([ROOT])).toBe('Stale pull requests');
  });

  test('the new title survives the next prompt and title generation', async () => {
    seedConversation(NEWER_PREAMBLE);
    await runOnce(DEDICATED);

    store.appendEvent({
      eventId: 'root-turn-2',
      provider: 'claude',
      threadId: ROOT,
      createdAt: '2026-11-22T09:00:01.000Z',
      method: 'turn.started',
      turnId: 'turn-3',
      prompt: 'Continue',
    } as never);
    expect(
      store.recordGeneratedConversationTitle(ROOT, 'Some generated name'),
    ).toBe(false);
    expect(listedTitle().title).toBe('Stale pull requests');
  });

  test('a chat titled anything else keeps its title', async () => {
    seedConversation('Review the open pull requests every morning');
    const before = listedTitle();

    await expect(runOnce(DEDICATED)).resolves.toMatchObject({
      kind: 'completed',
    });

    expect(listedTitle()).toEqual(before);
    expect(before.title).toBe('Review the open pull requests every morning');
  });

  test('a run into a person’s own conversation never renames it', async () => {
    seedConversation(OLDER_PREAMBLE);
    const before = listedTitle();

    await runOnce({ kind: 'conversation', conversationId: ROOT });

    expect(listedTitle()).toEqual(before);
  });

  test('a rename that throws does not fail the run', async () => {
    seedConversation(OLDER_PREAMBLE);
    const before = listedTitle();

    await expect(
      runOnce(DEDICATED, () => {
        throw new Error('database is locked');
      }),
    ).resolves.toMatchObject({ kind: 'completed' });

    expect(listedTitle()).toEqual(before);
  });
});
