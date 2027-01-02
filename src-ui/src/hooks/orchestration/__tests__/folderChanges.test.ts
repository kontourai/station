// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { noteFolderChange, noteUnseenChanges } from '../folderChanges';
import type { OrchestrationEvent } from '../types';

const MAIN = '/work/harbor';
const COPY = '/work/harbor-worktrees/fix-tide';

/** One view on screen, or one that was closed, and how often it asked. */
function harness(sessions: Record<string, string> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnMount: false } },
  });
  client.setQueryData(
    ['orchestration-sessions', 'http://station', 'me'],
    Object.entries(sessions).map(([threadId, cwd]) => ({ threadId, cwd })),
  );
  const stop: (() => void)[] = [];
  const view = async (
    queryKey: unknown[],
    answer: () => unknown = () => 'read',
  ) => {
    const ask = vi.fn(async () => answer());
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: ask,
      staleTime: Number.POSITIVE_INFINITY,
    });
    const close = observer.subscribe(() => {});
    stop.push(close);
    await vi.advanceTimersByTimeAsync(0);
    ask.mockClear();
    return { ask, close, state: () => client.getQueryState(queryKey) };
  };
  return {
    client,
    view,
    end: () => {
      for (const close of stop) close();
      client.clear();
    },
  };
}

const event = (threadId: string, rest: Record<string, unknown>) =>
  ({ threadId, provider: 'claude', ...rest }) as unknown as OrchestrationEvent;
const edited = (threadId: string) =>
  event(threadId, { method: 'tool.completed', toolName: 'Edit' });
const ended = (threadId: string) =>
  event(threadId, { method: 'turn.completed', turnId: 'turn-1' });

let hidden = false;
let h: ReturnType<typeof harness>;
beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
});
afterEach(() => {
  h.end();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a folder an agent works in', () => {
  test('every view of it is read again after an edit, without a reload', async () => {
    h = harness({ chat: MAIN });
    const views = await Promise.all(
      [
        ['git-status', MAIN, 'harbor'],
        ['git-branches', MAIN],
        ['git-log', MAIN, 5],
        ['coding-diff', MAIN, 'harbor', ''],
        ['coding-files', MAIN, 'harbor', '', 'folder', ''],
        ['coding-file-content', MAIN, 'harbor', '', 'src/a.ts'],
        ['coding-repos', 'harbor', MAIN],
      ].map((key) => h.view(key)),
    );
    noteFolderChange(h.client, edited('chat'));
    await vi.advanceTimersByTimeAsync(400);
    expect(views.map(({ ask }) => ask.mock.calls.length)).toEqual(
      views.map(() => 1),
    );
  });

  test.each([
    ['a finished run', ended('chat')],
    ['a stopped run', event('chat', { method: 'turn.aborted' })],
    ['a failed run', event('chat', { method: 'runtime.error' })],
    ['an ended session', event('chat', { method: 'session.exited' })],
    [
      'a command, which may commit or change the branch',
      event('chat', {
        method: 'tool.completed',
        toolName: 'Terminal',
        toolKind: 'execute',
      }),
    ],
  ])('%s counts as a change', async (_name, change) => {
    h = harness({ chat: MAIN });
    const { ask } = await h.view(['git-status', MAIN, 'harbor']);
    noteFolderChange(h.client, change);
    await vi.advanceTimersByTimeAsync(400);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  test.each([
    event('chat', { method: 'tool.completed', toolName: 'Read' }),
    event('chat', {
      method: 'tool.completed',
      toolName: 'Look for bookings',
      toolKind: 'search',
    }),
    event('chat', { method: 'content.text-delta', delta: 'Edit' }),
    event('chat', { method: 'tool.started', toolName: 'Edit' }),
  ])('looking and talking ask nothing: $method $toolName', async (nothing) => {
    h = harness({ chat: MAIN });
    const { ask } = await h.view(['git-status', MAIN, 'harbor']);
    noteFolderChange(h.client, nothing);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ask).not.toHaveBeenCalled();
  });

  test('fifty edits in a row are a few reads, and the last one is seen', async () => {
    h = harness({ chat: MAIN });
    let files = 0;
    const { ask, state } = await h.view(
      ['coding-diff', MAIN, 'harbor', ''],
      () => files,
    );
    for (let index = 0; index < 50; index++) {
      files++;
      noteFolderChange(h.client, edited('chat'));
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(2_500);
    expect(state()?.data).toBe(50);
    // Five seconds of edits, at most one read every two seconds.
    expect(ask.mock.calls.length).toBeLessThanOrEqual(4);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(4);
  });

  test('a slow repository is not asked again before it has answered', async () => {
    h = harness({ chat: MAIN });
    let answer: (value: string) => void = () => {};
    let slow = false;
    const { ask } = await h.view(['git-status', MAIN, 'harbor'], () =>
      slow
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : 'first',
    );
    slow = true;
    for (let index = 0; index < 20; index++) {
      noteFolderChange(h.client, edited('chat'));
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(ask).toHaveBeenCalledTimes(1);
    answer('second');
    await vi.advanceTimersByTimeAsync(2_100);
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

describe('only that folder', () => {
  test('a chat in a separate copy leaves the main folder alone, and the other way round', async () => {
    h = harness({ first: MAIN, second: MAIN, copy: COPY });
    const main = await h.view(['git-status', MAIN, 'harbor']);
    const copy = await h.view(['git-status', COPY, 'harbor']);
    noteFolderChange(h.client, edited('copy'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect([main.ask.mock.calls.length, copy.ask.mock.calls.length]).toEqual([
      0, 1,
    ]);
    // Two chats in one folder are one read.
    noteFolderChange(h.client, edited('first'));
    noteFolderChange(h.client, edited('second'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect([main.ask.mock.calls.length, copy.ask.mock.calls.length]).toEqual([
      1, 1,
    ]);
  });

  test('a folder whose name only starts the same is another folder', async () => {
    h = harness({ chat: MAIN });
    const other = await h.view(['git-status', `${MAIN}-old`, 'old']);
    noteFolderChange(h.client, edited('chat'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(other.ask).not.toHaveBeenCalled();
  });

  test('a Project named through a link is found by its real folder', async () => {
    h = harness({ chat: '/private/work/harbor' });
    const status = await h.view(['git-status', MAIN, 'harbor'], () => ({
      isRepo: true,
      repoRoot: '/private/work/harbor',
    }));
    const diff = await h.view(['coding-diff', MAIN, 'harbor', '']);
    noteFolderChange(h.client, edited('chat'));
    await vi.advanceTimersByTimeAsync(400);
    expect(status.ask).toHaveBeenCalledTimes(1);
    expect(diff.ask).toHaveBeenCalledTimes(1);
  });

  test('a session that is not in the list yet is known from its start', async () => {
    h = harness();
    const main = await h.view(['git-status', MAIN, 'harbor']);
    const copy = await h.view(['git-status', COPY, 'harbor']);
    noteFolderChange(
      h.client,
      event('new', { method: 'session.configured', cwd: COPY }),
    );
    noteFolderChange(h.client, edited('new'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect([main.ask.mock.calls.length, copy.ask.mock.calls.length]).toEqual([
      0, 1,
    ]);
  });

  test('when nobody knows the folder, no view keeps an old answer', async () => {
    h = harness();
    const main = await h.view(['git-status', MAIN, 'harbor']);
    noteFolderChange(h.client, ended('stranger'));
    await vi.advanceTimersByTimeAsync(400);
    expect(main.ask).toHaveBeenCalledTimes(1);
  });
});

describe('views nobody looks at', () => {
  test('a closed view asks nothing now, and its old answer is not kept', async () => {
    h = harness({ chat: MAIN });
    const { ask, close, state } = await h.view(['git-status', MAIN, 'harbor']);
    close();
    noteFolderChange(h.client, edited('chat'));
    await vi.advanceTimersByTimeAsync(400);
    expect(ask).not.toHaveBeenCalled();
    expect(state()?.isInvalidated).toBe(true);
  });

  test('a hidden window waits, and asks once when it is in front again', async () => {
    h = harness({ chat: MAIN });
    const { ask } = await h.view(['git-status', MAIN, 'harbor']);
    hidden = true;
    for (let index = 0; index < 10; index++) {
      noteFolderChange(h.client, edited('chat'));
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(ask).not.toHaveBeenCalled();
    hidden = false;
    // Browsers report the same return twice: visible, then focused.
    noteUnseenChanges(h.client);
    noteUnseenChanges(h.client);
    await vi.advanceTimersByTimeAsync(400);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
