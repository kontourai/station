// @vitest-environment jsdom
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApprovalSheetContext } from '../components/chat/ApprovalSheetContext';
import { TranscriptTurnBrowser } from '../components/chat/TranscriptTurnBrowser';
import type { ChildTranscriptRow } from '../components/chat/transcript-child-work';
import { projectTranscriptMessages } from '../components/chat/transcriptProjection';
import { transcriptTurnLandmarks } from '../components/chat/transcriptTurnLandmarks';
import { useTurnVisit } from '../components/chat/useTurnVisit';
import { conversationMessageToChatMessage } from '../hooks/orchestration/conversationTranscriptParts';

const { files, review, scope, station, sheet } = vi.hoisted(() => ({
  files: vi.fn(),
  review: vi.fn(),
  scope: {
    apiBase: 'http://station.test',
    authorityKey: 'person',
    isCurrent: vi.fn(() => true),
  },
  station: {
    authorityNamespace: 'a',
    runtimeKey: 'lease',
    binding: { environmentId: 'one' },
    isCurrent: vi.fn(() => true),
    capabilities: {
      checkpointRead: { state: 'allowed' },
      checkpointRestore: { state: 'allowed' },
    },
  },
  sheet: {
    insideSheet: false,
    show: vi.fn(() => true),
    check: vi.fn(async () => 'pending' as const),
  },
}));
vi.mock('@kontourai/station-sdk/client', () => ({
  getConversationTurnDirectory: async () => null,
}));
vi.mock('@kontourai/station-sdk', () => ({
  getJson: files,
  extractUIBlocks: () => [],
  readEnvelopeOrThrow: async (data: unknown) => data,
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'parallel-worktree', enabled: true }],
  }),
}));
vi.mock('@kontourai/station-sdk/client/checkpoint-restore', () => ({
  readTurnPatchReview: review,
}));
vi.mock('../components/coding-layout/DiffPanel', () => ({
  ObservedDiffPanel: ({ diff }: { diff: string }) => <pre>{diff}</pre>,
}));
vi.mock('../components/conversation/ConversationConnectionContext', () => ({
  useOptionalConversationConnection: () => ({
    apiBase: scope.apiBase,
    requestScope: scope,
    station,
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({ namespace: 'person' }),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(),
}));

const rows: readonly ChildTranscriptRow[] = ['One', 'Two', 'Other'].flatMap(
  (text, i) => {
    const base = {
      timestamp: i,
      sessionId: i === 0 ? 'engine-a' : 'engine-b',
      turnId: 't' + i,
    };
    return [
      {
        kind: 'message:user' as const,
        id: 'p' + i,
        index: i * 2,
        message: { ...base, role: 'user' as const, content: 'Request ' + text },
      },
      {
        kind: 'message:assistant' as const,
        id: 'r' + i,
        index: i * 2 + 1,
        message: {
          ...base,
          role: 'assistant' as const,
          content: 'Answer ' + text,
        },
      },
    ];
  },
);
const jump = vi.fn(),
  close = vi.fn(),
  earlier = vi.fn();
const turn = {
  provider: 'claude',
  createdAt: '2026-01-01T00:00:00Z',
  threadId: 'engine-a',
  turnId: 't0',
} as const;
const prompt = {
  ...turn,
  eventId: '0',
  method: 'turn.started',
  prompt: 'One',
} as const;
const answer = {
  ...turn,
  eventId: '1',
  method: 'content.text-delta',
  itemId: 'text',
  delta: 'Answer',
} as const;
const nextPrompt = {
  ...prompt,
  eventId: '2',
  threadId: 'engine-b',
  turnId: 't1',
  prompt: 'Two',
} as const;
const completion = {
  ...turn,
  eventId: 'done',
  method: 'turn.completed',
} as const;
const wrap = (event: CanonicalRuntimeEvent) => ({ event });
const tape = [prompt, answer, nextPrompt].map(wrap);
const box = { current: document.createElement('div') };
Object.defineProperty(box.current, 'clientHeight', { value: 300 });
const current = () => scope.isCurrent();
function Browser({
  reader = 'home',
  visible = true,
  ready = true,
  events = tape,
  transcript = rows,
  enabled = true,
}) {
  const boundary = useTurnVisit(
    enabled ? reader : undefined,
    events,
    visible,
    ready,
    current,
    box,
  );
  return (
    <TranscriptTurnBrowser
      conversationId="chat"
      landmarks={transcriptTurnLandmarks(transcript)}
      onJumpLoaded={jump}
      onClose={close}
      work={
        enabled
          ? {
              events,
              rows: transcript,
              ready,
              requests: [
                {
                  type: 'tool',
                  approvalId: 'ask',
                  approvalThreadId: 'engine-b',
                  approvalEventId: 'q',
                  requestKind: 'input',
                },
              ],
              revision: 1,
              partial: true,
              loading: false,
              loadEarlier: earlier,
              previousVisit: boundary,
            }
          : undefined
      }
    />
  );
}
function mount(props: Parameters<typeof Browser>[0] = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const app = (p: Parameters<typeof Browser>[0]) => (
    <QueryClientProvider client={client}>
      <ApprovalSheetContext.Provider value={sheet}>
        <Browser {...p} />
      </ApprovalSheetContext.Provider>
    </QueryClientProvider>
  );
  const view = render(app(props));
  return {
    update: (p: Parameters<typeof Browser>[0]) => view.rerender(app(p)),
    unmount: view.unmount,
  };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const openFiles = async () => {
  click('Files');
  fireEvent.click(
    await screen.findByRole('button', { name: /old.ts.*new.ts.*2 turns/ }),
  );
};
beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  station.binding.environmentId = 'one';
  scope.isCurrent.mockReturnValue(true);
  files.mockImplementation(async (url: string) =>
    url.includes('engine-a')
      ? [
          {
            turnId: 't0',
            changedFiles: {
              status: 'available',
              files: [{ path: 'old.ts', status: 'added' }],
            },
          },
        ]
      : [
          {
            turnId: 't1',
            changedFiles: {
              status: 'available',
              files: [
                { previousPath: 'old.ts', path: 'new.ts', status: 'renamed' },
              ],
            },
          },
          {
            turnId: 't2',
            changedFiles: {
              status: 'available',
              files: [{ path: 'other.ts', status: 'modified' }],
            },
          },
        ],
  );
  review.mockResolvedValue({ patch: '+first', revision: 'one', comments: [] });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test('leaving a visible chat freezes the last event before an appended answer, including a reconnect and handoff', () => {
  const { update } = mount({ reader: 'visit', events: tape.slice(0, 1) });
  update({ reader: 'visit', visible: false });
  update({ reader: 'visit', ready: false });
  expect(screen.queryByText('First new message')).toBeNull();
  update({ reader: 'visit' });
  click('First new message');
  expect(jump).toHaveBeenCalledWith(0, 'r0');
  update({ reader: 'other-station' });
  expect(screen.queryByText('First new message')).toBeNull();
  update({ reader: 'second-device' });
  expect(screen.queryByText('First new message')).toBeNull();
  expect(files).not.toHaveBeenCalled();
});

function revisit(
  reader: string,
  seen: CanonicalRuntimeEvent[],
  arrivals: CanonicalRuntimeEvent[],
) {
  const { update } = mount({ reader, events: seen.map(wrap) });
  update({ reader, visible: false });
  const events = [...seen, ...arrivals];
  const rows = projectTranscriptMessages(
    'chat',
    projectRuntimeEventsToMessages(events, {
      stableIds: true,
      markEndedTurns: true,
    }).map(conversationMessageToChatMessage),
  );
  update({ reader, events: events.map(wrap), transcript: rows });
  return rows;
}

test('finishing a reply already read adds no message', () => {
  revisit('done', [prompt, answer], [completion]);
  expect(screen.queryByText('First new message')).toBeNull();
  expect(screen.queryByText('Last visit outside available history')).toBeNull();
});

test('a repeated final answer and a deferred retry do not hide an attachment-only handoff', () => {
  const rows = revisit(
    'done-handoff',
    [prompt, answer],
    [
      { ...completion, outputText: answer.delta },
      {
        ...turn,
        method: 'runtime.error',
        eventId: 'retry',
        severity: 'error',
        provider: 'codex',
        retriable: true,
        message: 'retrying',
      },
      {
        ...nextPrompt,
        prompt: undefined,
        attachments: [
          { kind: 'file', name: 'readme.txt', mimeType: 'text/plain', size: 4 },
        ],
      },
    ],
  );
  click('First new message');
  expect(jump).toHaveBeenCalledWith(1, rows[2].id);
});

test.each([
  ['final answer', [prompt], { ...completion, outputText: 'Answer' }],
  [
    'longer final answer',
    [prompt, answer],
    { ...completion, outputText: 'Answer continued' },
  ],
  [
    'error',
    [prompt, answer],
    {
      ...turn,
      eventId: 'error',
      method: 'runtime.error',
      severity: 'error',
      message: 'Failed',
    },
  ],
] satisfies [string, CanonicalRuntimeEvent[], CanonicalRuntimeEvent][])(
  'returns to an appended %s',
  (name, seen, event) => {
    const rows = revisit(name, seen, [event, nextPrompt]);
    click('First new message');
    expect(jump).toHaveBeenCalledWith(0, rows[1].id);
  },
);

const steer = {
  ...prompt,
  eventId: 'steer',
  prompt: 'Change course',
  inputKind: 'steer',
} as const;
const continued = {
  ...answer,
  eventId: 'continued',
  itemId: 'more',
  delta: 'Changed',
} as const;

test('a steer shares a checkpoint but has its own prompt', async () => {
  const rows = revisit('steer', [prompt, answer], [steer, continued]);
  click('First new message');
  expect(jump).toHaveBeenCalledWith(1, rows[2].id);
  click('Files');
  expect(await screen.findAllByRole('button', { name: /old.ts/ })).toHaveLength(
    1,
  );
});

test('a missing checkpoint shared with a steer is reported once', async () => {
  files.mockResolvedValue([]);
  revisit('steer-missing', [prompt, answer], [steer, continued]);
  click('Files');
  await screen.findByText('Checkpoint unavailable (1)');
});

test('a reply after a steer belongs to the later prompt in the same turn', () => {
  const rows = revisit('steer-reply', [prompt, answer, steer], [continued]);
  click('First new message');
  expect(jump).toHaveBeenCalledWith(1, rows[3].id);
});

test('a late tool result still belongs to the reply before a steer', () => {
  const call = {
    ...turn,
    toolCallId: 'call',
    itemId: 'tool',
    toolName: 'Read',
  };
  const rows = revisit(
    'steer-tool',
    [prompt, { ...call, eventId: 'start', method: 'tool.started' }, steer],
    [
      {
        ...call,
        eventId: 'result',
        method: 'tool.completed',
        status: 'success',
        output: 'Ready',
      },
      continued,
    ],
  );
  click('First new message');
  expect(jump).toHaveBeenCalledWith(0, rows[1].id);
});

test('keeps the twelve most recent visits and evicts the least recently read chat', () => {
  const events = tape.slice(0, 1);
  const { update } = mount({ reader: 'recent-0', events });
  for (let i = 1; i < 12; i++) update({ reader: `recent-${i}`, events });

  update({ reader: 'recent-0', events: tape.slice(0, 2) });
  click('First new message');
  expect(jump).toHaveBeenCalledWith(0, 'r0');

  update({ reader: 'recent-12', events });
  update({ reader: 'recent-0' });
  click('First new message');
  expect(jump).toHaveBeenLastCalledWith(1, 'p1');
  update({ reader: 'recent-1' });
  expect(screen.queryByText('First new message')).toBeNull();
});

test('returning focus reveals the first reply received while away, even without a new render', () => {
  const reader = 'window-focus';
  const { update } = mount({ reader, events: tape.slice(0, 1) });
  vi.mocked(document.hasFocus).mockReturnValue(false);
  fireEvent(window, new Event('blur'));
  update({ reader, events: tape.slice(0, 2) });
  update({ reader });
  expect(screen.queryByText('First new message')).toBeNull();
  vi.mocked(document.hasFocus).mockReturnValue(true);
  fireEvent(window, new Event('focus'));
  click('First new message');
  expect(jump).toHaveBeenCalledWith(0, 'r0');
});

test('a hidden document cannot advance the visit even if it keeps focus', () => {
  const reader = 'background-tab';
  const { update } = mount({ reader, events: tape.slice(0, 2) });
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  visibility.mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  update({ reader });
  expect(screen.queryByText('First new message')).toBeNull();
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  click('First new message');
  expect(jump).toHaveBeenCalledWith(1, 'p1');
});

test('returns to the next engine prompt, and offers earlier history if the boundary has dropped out', () => {
  const view = mount({ reader: 'handoff', events: tape.slice(0, 2) });
  view.unmount();
  const next = mount({ reader: 'handoff', events: tape.slice(2) });
  click('Load earlier');
  expect(earlier).toHaveBeenCalledOnce();
  expect(screen.queryByText('First new message')).toBeNull();
  next.update({ reader: 'handoff' });
  click('First new message');
  expect(jump).toHaveBeenCalledWith(1, 'p1');
  click('Answer question');
  expect(sheet.show).toHaveBeenCalledWith({
    requestId: 'ask',
    threadId: 'engine-b',
  });
});
test('the disabled preview leaves ordinary browsing and starts no checkpoint reads', async () => {
  mount({ enabled: false });
  expect(screen.queryByText('Files')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Request Two' }));
  expect(jump).toHaveBeenCalledWith(1);
  expect(files).not.toHaveBeenCalled();
});
test('a renamed file leads to both prompts and answers in order with one read per execution session', async () => {
  mount();
  await openFiles();
  expect(files).toHaveBeenCalledTimes(2);
  expect(
    screen
      .getAllByRole('button', { name: /Request |Answer (One|Two)/ })
      .map((b) => b.textContent),
  ).toEqual(['Request One', 'Answer One', 'Request Two', 'Answer Two']);
  expect(screen.queryByText('Request Other')).toBeNull();
  expect(review).not.toHaveBeenCalled();
  click('Answer Two');
  expect(jump).toHaveBeenCalledWith(1, 'r1');
});
test('only an explicit review survives restart, a failed patch read and a different Station with identical ids', async () => {
  async function open() {
    const view = mount();
    await openFiles();
    fireEvent.click(buttons()[1]);
    return view;
  }
  const buttons = () => screen.getAllByRole('button', { name: 'View patch' });
  let view = await open();
  await screen.findByText('+first');
  expect(localStorage.length).toBe(0);
  expect(review).toHaveBeenCalledWith(
    scope.apiBase,
    'engine-b',
    't1',
    scope,
    expect.any(AbortSignal),
  );
  click('Mark reviewed');
  view.unmount();
  view = await open();
  await screen.findByText('Reviewed');
  view.unmount();
  review.mockRejectedValueOnce(new Error('offline'));
  view = await open();
  await screen.findByText('Turn patch unavailable');
  expect(screen.queryByText('Reviewed')).toBeNull();
  expect(screen.queryByText('+first')).toBeNull();
  review.mockResolvedValue({ patch: '+second', revision: 'two', comments: [] });
  click('Retry');
  await screen.findByText('Changed since review');
  click('Mark reviewed');
  view.unmount();
  station.binding.environmentId = 'other';
  view = await open();
  await screen.findByText('Mark reviewed');
  view.unmount();
  station.binding.environmentId = 'one';
  view = await open();
  await screen.findByText('Reviewed');
  click('Undo review');
  expect(localStorage.length).toBe(0);
  scope.isCurrent.mockReturnValue(false);
  view.update({});
  await waitFor(() => expect(screen.queryByText('+second')).toBeNull());
});
test('unknown coverage, failed reads and a complete list with no changes remain distinct', async () => {
  files.mockResolvedValue([
    { turnId: 't0', changedFiles: { status: 'available', files: [] } },
  ]);
  const view = mount();
  click('Files');
  await screen.findByText('Checkpoint unavailable (2)');
  expect(screen.queryByText('No file changes in loaded turns')).toBeNull();
  view.unmount();
  files.mockRejectedValue(new Error('offline'));
  mount();
  click('Files');
  await screen.findByText('Some checkpoints are unavailable');
  files.mockResolvedValue(
    ['t0', 't1', 't2'].map((turnId) => ({
      turnId,
      changedFiles: { status: 'available', files: [] },
    })),
  );
  click('Retry');
  await screen.findByText('No file changes in loaded turns');
});

test('revoked checkpoint access makes no request and cannot display cached paths', async () => {
  const view = mount();
  await openFiles();
  station.capabilities.checkpointRead.state = 'denied';
  try {
    view.update({});
    await screen.findByText('Checkpoints unavailable');
    expect(screen.queryByText(/old.ts/)).toBeNull();
    expect(files).toHaveBeenCalledTimes(2);
    expect(review).not.toHaveBeenCalled();
  } finally {
    station.capabilities.checkpointRead.state = 'allowed';
  }
});
