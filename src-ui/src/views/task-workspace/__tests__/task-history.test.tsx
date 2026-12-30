/** @vitest-environment jsdom */

import type {
  TaskHistory,
  TaskHistoryEntry,
} from '@kontourai/station-contracts/task-graph';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { changedWords } from '../changed-words';
import { TaskHistorySection } from '../TaskHistorySection';
import { historyLine, historyStages } from '../task-history-model';

const mocks = vi.hoisted(() => ({
  history: undefined as unknown,
  limits: [] as number[],
  remove: vi.fn(),
  navigate: vi.fn(),
  openChat: vi.fn(async () => true),
  openPullRequest: vi.fn(),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: mocks.navigate }),
}));
vi.mock('../../../contexts/open-chats-store', () => ({
  openChatsStore: { openConversation: mocks.openChat },
}));
vi.mock('../../project-page/useTaskPullRequestOpen', () => ({
  useTaskPullRequestOpen: () => mocks.openPullRequest,
}));
vi.mock('@kontourai/station-sdk/task-relationships', () => ({
  useTaskHistoryQuery: (_task: unknown, _scope: unknown, limit: number) => {
    mocks.limits.push(limit);
    return mocks.history;
  },
  useRemoveTaskHistoryTextsMutation: () => ({
    mutate: mocks.remove,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { alias: 'casey', name: 'Casey Moss' } }),
}));

const AGENTS = new Map([['scout', 'Scout']]);
const entry = (
  value: Partial<TaskHistoryEntry> & Pick<TaskHistoryEntry, 'by'>,
): TaskHistoryEntry => ({
  id: 'change',
  at: '2026-12-25T12:58:00.000Z',
  kind: 'change',
  texts: [],
  ...value,
});
const MAYA = { kind: 'person', name: 'Maya' } as const;
const say = (value: Parameters<typeof entry>[0]) => {
  const line = historyLine(entry(value), AGENTS, true);
  return [line.who.name, line.did, line.to?.name, line.note]
    .filter(Boolean)
    .join(' | ');
};

afterEach(cleanup);

describe('the changed words', () => {
  const drawn = (before: string, after: string) =>
    changedWords(before, after)
      .map(({ kind, text }) =>
        kind === 'new' ? `+${text}+` : kind === 'old' ? `-${text}-` : text,
      )
      .join('');
  test.each([
    [
      'Sort all boats by length.',
      'Sort all boats by length and draught.',
      'Sort all boats by length+ and draught+.',
    ],
    ['Berths', 'Plan the berths', '-Berths-+Plan the berths+'],
    ['red boat', 'blue ship', '-red boat-+blue ship+'],
    ['', 'New', '+New+'],
    ['Same', 'Same', 'Same'],
  ])('%s to %s', (before, after, expected) => {
    expect(drawn(before, after)).toBe(expected);
  });

  test('puts both texts back together, whatever changed', () => {
    const before = 'Guests keep berths 1 to 12.\nThe rest by draught.';
    const after =
      'Guests keep berth 1 to 14.\n\nThe rest by length, then draught.';
    const parts = changedWords(before, after);
    const side = (other: 'new' | 'old') =>
      parts
        .filter(({ kind }) => kind !== other)
        .map(({ text }) => text)
        .join('');
    expect(side('new')).toBe(before);
    expect(side('old')).toBe(after);
  });

  test('shows a long text as its change with a little around it', () => {
    const long = 'word '.repeat(400);
    const parts = changedWords(`${long}old ${long}`, `${long}new ${long}`);
    expect(parts.map(({ kind }) => kind)).toEqual([
      'gap',
      'same',
      'old',
      'new',
      'same',
      'gap',
    ]);
    expect(parts.map(({ text }) => text).join('').length).toBeLessThan(200);
  });

  test('answers at once for texts far too long to compare word by word', () => {
    const at = performance.now();
    changedWords('a b '.repeat(20_000), 'c d '.repeat(20_000));
    expect(performance.now() - at).toBeLessThan(1_000);
  });
});

describe('a line', () => {
  test.each([
    [
      'a person who changes a text',
      { by: MAYA, texts: [{ field: 'title', before: 'A', after: 'B' }] },
      'Maya | renamed it',
    ],
    [
      'handing over',
      {
        by: MAYA,
        agent: { id: 'scout' },
        status: { before: 'ready', after: 'in_progress' },
        texts: [
          { field: 'status', before: 'ready', after: 'in_progress' },
          { field: 'given_to_agent', after: 'session-1' },
        ],
      },
      'Maya | Scout | Handed over, work started',
    ],
    [
      'an agent and whom it acts for',
      {
        by: { kind: 'agent', id: 'scout', for: { name: 'Maya' } },
        texts: [
          { field: 'kept_pull_request', after: 'github.com/harbor/plan#482' },
        ],
      },
      'Scout | linked pull request #482 | for Maya',
    ],
    [
      'something this reader may not open',
      {
        by: MAYA,
        texts: [
          { field: 'chat', link: 'added' },
          { field: 'kept_pull_request', link: 'taken_off' },
        ],
      },
      'Maya | linked a chat and unlinked a pull request',
    ],
    [
      'a start that failed',
      {
        by: { kind: 'station', reason: 'failed_start' },
        status: { before: 'in_progress', after: 'ready' },
        texts: [{ field: 'status', before: 'in_progress', after: 'ready' }],
      },
      'Station | put it back to To do | The start did not work',
    ],
    [
      'an automation',
      {
        by: {
          kind: 'automation',
          name: 'Nightly check',
          setUpBy: { name: 'Tom' },
        },
        texts: [{ field: 'created' }, { field: 'title', after: 'Berths' }],
      },
      'Nightly check | made this Task | Tom’s automation',
    ],
    [
      'the reader',
      { by: { kind: 'person', you: true }, texts: [{ field: 'created' }] },
      'You | made this Task',
    ],
    [
      'somebody who left',
      {
        by: { kind: 'person', former: true },
        texts: [{ field: 'priority', after: 'high' }],
      },
      'A former member | set the priority to high',
    ],
    [
      'an agent nobody can tell apart',
      { by: { kind: 'unknown' }, texts: [{ field: 'title', after: 'B' }] },
      'Somebody | renamed it',
    ],
    [
      'a removed text',
      {
        by: MAYA,
        texts: [{ field: 'title', removed: true }],
        textsRemovedBy: { kind: 'person', you: true },
      },
      'Maya | renamed it | Text removed by you',
    ],
    [
      'a stop in the middle',
      { by: MAYA, unconfirmed: true, texts: [{ field: 'title', after: 'B' }] },
      'Maya | renamed it | Not confirmed: Station stopped while saving',
    ],
  ] as const)('%s', (_name, value, expected) => {
    expect(say(value as unknown as Parameters<typeof entry>[0])).toBe(expected);
  });

  test('a backup says so, and never as somebody', () => {
    expect(
      say({ kind: 'restored', by: { kind: 'station', reason: 'backup' } }),
    ).toContain('A backup was restored');
  });
});

describe('the bar', () => {
  const at = (hour: number, minute = 0) =>
    new Date(2026, 11, 25, hour, minute).toISOString();
  const now = new Date(2026, 11, 25, 16).getTime();
  const state = (
    when: string,
    before: string | undefined,
    after: string,
    extra: object = {},
  ) => ({ at: when, by: MAYA, status: { before, after }, ...extra });
  const stages = (states: unknown[], status: string) =>
    historyStages(
      { states: states as TaskHistory['states'] },
      status as never,
      AGENTS,
      now,
    );

  test('adds up a state the Task came back to, and says who has it', () => {
    const shown = stages(
      [
        state(at(8), undefined, 'todo'),
        state(at(9), 'todo', 'ready'),
        state(at(10), 'ready', 'in_progress', { agent: { id: 'scout' } }),
        state(at(10, 30), 'in_progress', 'ready', { by: { kind: 'station' } }),
        state(at(11), 'ready', 'in_progress', { agent: { id: 'scout' } }),
        state(at(12), 'in_progress', 'review'),
      ],
      'review',
    );
    expect(shown.map(({ label, look }) => [label, look])).toEqual([
      ['To do', 'past'],
      ['In progress', 'past'],
      [shown[2]!.label, 'now'],
      ['Done', 'ahead'],
    ]);
    // 8 to 10 across two names of one lane, and half an hour more.
    expect(shown[0]!.time).toBe('2h 30m');
    expect(shown[1]!.time).toBe('1h 30m');
    expect(shown[1]!.has?.name).toBe('Scout');
    expect(shown[2]!.time).toMatch(/^since /);
    // The result comes back to whoever handed it over.
    expect(shown[2]!.has?.name).toBe('Maya');
  });

  test('shows no person in Review when nobody handed it over, also not one from before', () => {
    const automation = { by: { kind: 'automation', name: 'Nightly check' } };
    const shown = stages(
      [
        state(at(8), 'todo', 'in_progress', { agent: { id: 'scout' } }),
        state(at(9), 'in_progress', 'todo', { by: { kind: 'station' } }),
        state(at(10), 'todo', 'in_progress', {
          ...automation,
          agent: { id: 'scout' },
        }),
        state(at(11), 'in_progress', 'review', automation),
      ],
      'review',
    );
    expect(shown[1]!.has?.name).toBe('Scout');
    expect(shown[2]!.time).toMatch(/^since /);
    expect(shown[2]!.has).toBeUndefined();
  });

  test('has only the states of this Task, and invents no time', () => {
    const shown = stages([], 'in_progress');
    expect(shown.map(({ key }) => key)).toEqual([
      'todo',
      'in_progress',
      'in_review',
      'done',
    ]);
    expect(shown.some(({ time }) => time)).toBe(false);
    expect(
      stages([state(at(9), 'ready', 'blocked')], 'blocked').map(
        ({ key }) => key,
      ),
    ).toContain('blocked');
  });
});

describe('the section', () => {
  const history = (value: Partial<TaskHistory> = {}): TaskHistory => ({
    task: { taskId: 'task-1', taskCreatedAt: '2026-12-25T08:00:00.000Z' },
    entries: [
      entry({
        id: 'described',
        by: MAYA,
        texts: [
          { field: 'description', before: 'By length', after: 'By draught' },
        ],
      }),
    ],
    total: 1,
    states: [],
    complete: true,
    canRemoveTexts: true,
    ...value,
  });
  const show = (value: TaskHistory) => {
    mocks.history = { data: value, isError: false, isPlaceholderData: false };
    return render(
      <TaskHistorySection
        task={{
          id: 'task-1',
          createdAt: '2026-12-25T08:00:00.000Z',
          status: 'in_progress',
        }}
        scope={{} as never}
        agents={[{ slug: 'scout', name: 'Scout' }]}
      />,
    );
  };
  beforeEach(() => {
    mocks.limits = [];
    mocks.remove.mockReset();
  });

  test('reads as a whole sentence, with the changed words marked by shape', () => {
    show(history());
    const line = screen.getByText('Maya').closest('li')!;
    // What a screen reader hears: everything but the hidden marks.
    const heard = line.cloneNode(true) as HTMLElement;
    for (const hidden of heard.querySelectorAll('[aria-hidden]'))
      hidden.remove();
    expect(heard.textContent).toMatch(/^Maya changed the description at \d/);
    expect(line.querySelector('del')?.textContent).toBe('length');
    expect(line.querySelector('ins')?.textContent).toBe('draught');
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  test('shows the last few first, and the rest on a press', () => {
    show(history({ total: 12 }));
    expect(mocks.limits.at(-1)).toBeLessThan(12);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }));
    expect(mocks.limits.at(-1)).toBeGreaterThanOrEqual(12);
  });

  test('removes a text only after a second press', () => {
    show(history());
    fireEvent.click(screen.getByRole('button', { name: /More about/ }));
    fireEvent.click(screen.getByText('Remove this text…'));
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove text' }));
    expect(mocks.remove).toHaveBeenCalledWith('described', expect.anything());
  });

  test.each([
    [{ before: '', after: 'By draught' }, 'wrote the plan', true],
    [{ before: 'By length', after: 'By draught' }, 'changed the plan', true],
    [
      { before: 'Same', after: 'Same' },
      'changed the plan and put it back',
      false,
    ],
    // This reader may not read the Plan.
    [{ link: 'added' as const }, 'changed the plan', false],
  ])('a Plan with %j says "%s"', (text, did, shown) => {
    show(
      history({
        entries: [entry({ by: MAYA, texts: [{ field: 'plan', ...text }] })],
      }),
    );
    const line = screen.getByText('Maya').closest('li')!;
    expect(line.textContent).toContain(did);
    expect(line.textContent).not.toContain('too long');
    expect(line.querySelector('ins') !== null).toBe(shown);
  });

  test('says when a Plan was too long to keep the old text', () => {
    show(
      history({
        entries: [entry({ by: MAYA, texts: [{ field: 'plan' }] })],
      }),
    );
    expect(
      screen.getByText('The plan was too long to keep the old text'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /More about/ })).toBeNull();
  });

  test.each([
    ['plan', true, true],
    ['plan', false, false],
    ['title', true, false],
  ])(
    'removing a %s names a version kept for a review (%s) only then',
    (field, kept, said) => {
      show(
        history({
          entries: [
            entry({ by: MAYA, texts: [{ field, before: 'a', after: 'b' }] }),
          ],
          ...(kept ? { planKeptForReview: true as const } : {}),
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: /More about/ }));
      fireEvent.click(screen.getByText('Remove this text…'));
      const dialog = screen.getByRole('alertdialog').textContent ?? '';
      expect(dialog).toContain('Backups made before now');
      expect(dialog.includes('a version kept for a review')).toBe(said);
    },
  );

  test('names what was linked, and opens it', () => {
    show(
      history({
        entries: [
          entry({
            by: MAYA,
            texts: [
              {
                field: 'kept_pull_request',
                after: 'github.com/harbor/plan#482',
              },
              {
                field: 'chat',
                link: 'added',
                opens: {
                  kind: 'chat',
                  conversationId: 'chat-1',
                  title: 'Moorings',
                },
              },
              {
                field: 'parent',
                link: 'added',
                opens: { kind: 'task', taskId: 'task-2', title: 'Regatta' },
              },
              { field: 'chat', link: 'taken_off' },
            ],
          }),
        ],
      }),
    );
    expect(screen.getByText('Maya').closest('p')?.textContent).toContain(
      'Maya linked pull request #482, linked the chat “Moorings”, made it part of “Regatta” and unlinked a chat',
    );
    fireEvent.click(screen.getByRole('button', { name: 'pull request #482' }));
    expect(mocks.openPullRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'github.com',
        repository: { owner: 'harbor', name: 'plan' },
        ref: '482',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'the chat “Moorings”' }),
    );
    expect(mocks.openChat).toHaveBeenCalledWith('chat-1', undefined, {
      revealDock: true,
    });
    fireEvent.click(screen.getByRole('button', { name: '“Regatta”' }));
    expect(mocks.navigate).toHaveBeenCalledWith('/tasks/task-2');
    // What this reader may not open has no button.
    expect(screen.queryByRole('button', { name: 'a chat' })).toBeNull();
  });

  test('offers no removal where no text is shown', () => {
    show(
      history({
        entries: [
          entry({
            id: 'made',
            by: MAYA,
            texts: [{ field: 'created' }, { field: 'title', after: 'Berths' }],
          }),
        ],
      }),
    );
    expect(screen.getByText('Maya').closest('p')?.textContent).toContain(
      'made this Task',
    );
    expect(screen.queryByRole('button', { name: /More about/ })).toBeNull();
  });

  test('marks your own changes with your initials, as the rest of the app does', () => {
    show(
      history({
        entries: [
          entry({
            by: { kind: 'person', you: true },
            texts: [{ field: 'created' }],
          }),
        ],
      }),
    );
    const line = screen.getByText('You').closest('li')!;
    expect(line.querySelector('.task-room-avatar')?.textContent).toBe('CM');
  });

  test('offers no removal to somebody who may only read', () => {
    show(history({ canRemoveTexts: false }));
    expect(screen.queryByRole('button', { name: /More about/ })).toBeNull();
  });

  test('says that earlier changes were not recorded', () => {
    show(history({ complete: false, entries: [], total: 0 }));
    expect(screen.getByText('Earlier changes were not recorded.')).toBeTruthy();
  });
});
