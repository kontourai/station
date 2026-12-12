// @vitest-environment jsdom
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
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
import { transcriptTurnLandmarks } from '../components/chat/transcriptTurnLandmarks';
import { useTurnVisit } from '../components/chat/useTurnVisit';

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

const rows: ChildTranscriptRow[] = ['One', 'Two', 'Other'].flatMap(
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
const landmarks = transcriptTurnLandmarks(rows);
const jump = vi.fn(),
  close = vi.fn(),
  earlier = vi.fn();
const tape = ['turn.started', 'content.text-delta', 'turn.started'].map(
  (method, i) => ({
    event: {
      method,
      provider: 'claude',
      createdAt: '2026-01-01T00:00:00Z',
      eventId: String(i),
      threadId: i < 2 ? 'engine-a' : 'engine-b',
      turnId: i < 2 ? 't0' : 't1',
      prompt: 'Prompt',
      delta: 'Answer',
    } as CanonicalRuntimeEvent,
  }),
);
const box = { current: document.createElement('div') };
Object.defineProperty(box.current, 'clientHeight', { value: 300 });
const current = () => scope.isCurrent();
function Browser({
  reader = 'home',
  visible = true,
  ready = true,
  events = tape,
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
      landmarks={landmarks}
      onJumpLoaded={jump}
      onClose={close}
      work={
        enabled
          ? {
              events,
              rows,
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
