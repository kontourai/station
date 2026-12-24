// @vitest-environment jsdom
/**
 * Inline browser activity together with Browser experience, through the
 * real mounted chain: the bound provider, one turn's browser activity, the
 * streaming row, the inline card, its session reads and the live canvas.
 * Only the network and the host authority are stand-ins.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const host = vi.hoisted(() => ({
  /** The host's Browser experience answer; `undefined` is an older host. */
  experience: false as boolean | undefined,
  accessStatus: 200,
  sessionsStatus: 200,
  requests: [] as { method: string; url: URL }[],
  streams: [] as { url: URL; cancelled: boolean }[],
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  authenticatedFetch: vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      host.requests.push({ method: init?.method ?? 'GET', url });
      if (url.pathname.endsWith('/access'))
        return host.accessStatus === 200
          ? Response.json({
              success: true,
              data: {
                projectId: 'p',
                principalKey: 'owner',
                ...(host.experience === undefined
                  ? {}
                  : { experiencePreviewEnabled: host.experience }),
              },
            })
          : Response.json(
              { success: false, code: 'forbidden' },
              { status: host.accessStatus },
            );
      if (url.pathname === '/api/browser/sessions')
        return host.sessionsStatus === 200
          ? Response.json({ success: true, data: [liveRow] })
          : Response.json(
              { success: false, code: 'forbidden' },
              { status: host.sessionsStatus },
            );
      if (url.pathname.endsWith('/frames')) {
        const stream = { url, cancelled: false };
        host.streams.push(stream);
        init?.signal?.addEventListener('abort', () => {
          stream.cancelled = true;
        });
        return new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              stream.cancelled = true;
            },
          }),
        );
      }
      return Response.json({ success: false }, { status: 404 });
    },
  ),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.test',
    authorityKey: 'authority',
  }),
}));
vi.mock('../../../contexts/useOpenInRegion', () => ({
  useOpenBrowserSessionInRegion: () => null,
}));

import type { ChatContentPart } from '../../../contexts/active-chats-state';
import { closeFloat } from '../../../float-over-chat/floatStore';
import { BrowserActivityProvider } from '../../chat/BrowserActivityContext';
import {
  BrowserTurnActivityProvider,
  LiveBrowserTurnActivities,
} from '../../chat/BrowserTurnActivity';
import { StreamingMessageView } from '../../chat/StreamingMessage';
import { TranscriptTurnContext } from '../../chat/transcript-child-work';

const surfaceId = 'browser:tab-a:g1';
const liveRow = {
  browserSessionId: 'tab-a',
  projectId: 'p',
  projectSlug: 'project',
  principalKey: 'owner',
  threadId: 'thread',
  state: 'live',
  surfaceId,
  url: 'https://example.test/',
  title: 'Example',
  viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
  generation: 1,
};
const open: ChatContentPart = {
  type: 'tool-invocation',
  toolCallId: 'open',
  toolName: 'mcp__station-browser__browser_open',
  input: {},
  output: {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ok: true,
          session: { browserSessionId: 'tab-a' },
        }),
      },
    ],
  },
};
const click: ChatContentPart = {
  type: 'tool-invocation',
  toolCallId: 'click',
  toolName: 'mcp__station-browser__browser_click',
  input: { browserSessionId: 'tab-a' },
};
const authority = {
  apiBase: 'https://station.test',
  authorityKey: 'authority',
  isCurrent: () => true,
};

function Conversation({
  inline,
  experience,
  calls = [open, click],
  threadId = 'thread',
}: {
  inline: boolean;
  experience: boolean;
  calls?: ChatContentPart[];
  threadId?: string;
}) {
  return (
    <BrowserActivityProvider
      enabled={inline}
      experienceEnabled={experience}
      apiBase="https://station.test"
      requestScope={authority}
      hostAuthority={authority}
      routeKind="host"
      readOnly={false}
      session={{ id: threadId, projectSlug: 'project' }}
    >
      <BrowserTurnActivityProvider
        messages={[
          {
            role: 'assistant',
            content: '',
            sessionId: threadId,
            turnId: 'turn',
            contentParts: calls,
          },
        ]}
        chatId={threadId}
        threadId={threadId}
        liveTurnId="turn"
        live
        includeStream={false}
      >
        <TranscriptTurnContext.Provider
          value={{ threadId, turnId: 'turn', browserOwner: 'row:0' }}
        >
          <StreamingMessageView
            sessionId={threadId}
            agentIcon={null}
            agentIconStyle={{}}
            fontSize={14}
            streamingText=""
            hasContent
            contentRevision={calls.length}
            contentParts={calls}
            renderToolCall={(part: ChatContentPart) => (
              <div key={part.toolCallId}>Row {part.toolCallId}</div>
            )}
          />
        </TranscriptTurnContext.Provider>
        <LiveBrowserTurnActivities />
      </BrowserTurnActivityProvider>
    </BrowserActivityProvider>
  );
}

let client: QueryClient;
function mount(props: Parameters<typeof Conversation>[0]) {
  const wrap = (next: Parameters<typeof Conversation>[0]): ReactNode => (
    <QueryClientProvider client={client}>
      <Conversation {...next} />
    </QueryClientProvider>
  );
  const view = render(wrap(props));
  return {
    ...view,
    update: (next: Parameters<typeof Conversation>[0]) =>
      view.rerender(wrap(next)),
  };
}
const card = () => document.querySelector('.inline-browser-activity');
/** The ordinary transcript folds the calls; opening it shows each row. */
function expectOrdinaryRows(...ids: string[]) {
  fireEvent.click(screen.getByRole('button', { name: /tool calls/ }));
  for (const id of ids) expect(screen.getByText(`Row ${id}`)).toBeTruthy();
}
const accessReads = () =>
  host.requests.filter((request) => request.url.pathname.endsWith('/access'))
    .length;
const openStreams = () => host.streams.filter((stream) => !stream.cancelled);
const agentActionsAsked = (stream: { url: URL } | undefined) =>
  stream?.url.searchParams.get('agentActions') ?? null;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host.experience = false;
  host.accessStatus = 200;
  host.sessionsStatus = 200;
  host.requests = [];
  host.streams = [];
});
afterEach(() => {
  cleanup();
  closeFloat('thread');
  client.clear();
});

test.each([
  { inline: false, experience: false },
  { inline: false, experience: true },
  { inline: true, experience: false },
  { inline: true, experience: true },
])(
  'inline $inline with Browser experience $experience: card, reads and agent actions follow both switches',
  async ({ inline, experience }) => {
    host.experience = experience;
    mount({ inline, experience });
    if (!inline) {
      // The ordinary transcript, with no browser read and no stream.
      expect(card()).toBeNull();
      expectOrdinaryRows('open', 'click');
      await act(async () => {});
      expect(host.requests).toEqual([]);
      return;
    }
    await screen.findByTestId('live-surface-canvas');
    await waitFor(() => expect(openStreams()).toHaveLength(1));
    expect(openStreams()[0]?.url.pathname).toBe(
      `/api/live-surfaces/${encodeURIComponent(surfaceId)}/frames`,
    );
    expect(agentActionsAsked(openStreams()[0])).toBe(experience ? '2' : null);
    // Recording stays an explicit action: the card starts none.
    expect(
      host.requests.some((request) => /record/i.test(request.url.pathname)),
    ).toBe(false);
  },
);

test.each([
  {
    label: 'an older host without the answer',
    client: true,
    answer: undefined,
  },
  { label: 'a host that turned it off', client: true, answer: false },
  { label: 'a tab whose switch is still off', client: false, answer: true },
])(
  'agent actions stay off for $label',
  async ({ client: experience, answer }) => {
    host.experience = answer;
    mount({ inline: true, experience });
    await screen.findByTestId('live-surface-canvas');
    await waitFor(() => expect(openStreams()).toHaveLength(1));
    expect(agentActionsAsked(openStreams()[0])).toBeNull();
    // One re-read reconciles the disagreement; it does not keep asking.
    await waitFor(() => expect(accessReads()).toBe(2));
    await act(async () => {});
    expect(accessReads()).toBe(2);
    expect(agentActionsAsked(openStreams().at(-1))).toBeNull();
  },
);

/** What could change the session; a view that says how big it is does not. */
const changes = (requests: readonly { method: string; url: URL }[]) =>
  requests.filter(
    ({ method, url }) => method !== 'GET' && !url.pathname.endsWith('/pane'),
  );

test('Browser experience switched off, on and off while the card is live keeps one card and one stream', async () => {
  const view = mount({ inline: true, experience: false });
  await screen.findByTestId('live-surface-canvas');
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  const mounted = card();
  expect(agentActionsAsked(openStreams()[0])).toBeNull();

  host.experience = true;
  view.update({ inline: true, experience: true });
  await waitFor(() =>
    expect(agentActionsAsked(openStreams().at(-1))).toBe('2'),
  );
  expect(openStreams()).toHaveLength(1);
  expect(card()).toBe(mounted);

  host.experience = false;
  view.update({ inline: true, experience: false });
  await waitFor(() =>
    expect(agentActionsAsked(openStreams().at(-1))).toBeNull(),
  );
  expect(openStreams()).toHaveLength(1);
  expect(card()).toBe(mounted);
});

test('a card mounted after the switch changed does not reuse the earlier answer', async () => {
  const first = mount({ inline: true, experience: false });
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  first.unmount();
  await waitFor(() => expect(openStreams()).toHaveLength(0));

  host.experience = true;
  mount({ inline: true, experience: true });
  await waitFor(() =>
    expect(agentActionsAsked(openStreams().at(-1))).toBe('2'),
  );
  expect(openStreams()).toHaveLength(1);
});

test('inline switched off, on and off restores the ordinary rows and ends the stream each time', async () => {
  host.experience = true;
  const view = mount({ inline: true, experience: true });
  await waitFor(() => expect(openStreams()).toHaveLength(1));

  view.update({ inline: false, experience: true });
  await waitFor(() => expect(openStreams()).toHaveLength(0));
  expect(card()).toBeNull();
  expectOrdinaryRows('open', 'click');

  view.update({ inline: true, experience: true });
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  expect(agentActionsAsked(openStreams()[0])).toBe('2');

  view.update({ inline: false, experience: true });
  await waitFor(() => expect(openStreams()).toHaveLength(0));
  expect(card()).toBeNull();
  // No switch change closes or deletes the browser session.
  expect(changes(host.requests)).toEqual([]);
});

test('later calls in the turn keep the same card, focus and stream', async () => {
  const view = mount({ inline: true, experience: false });
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  const float = await screen.findByRole('button', { name: 'Float' });
  act(() => float.focus());
  const mounted = card();

  view.update({
    inline: true,
    experience: false,
    calls: [open, click, { ...click, toolCallId: 'type' }],
  });
  await screen.findByText('Row type');
  expect(card()).toBe(mounted);
  expect(document.activeElement).toBe(float);
  expect(host.streams).toHaveLength(1);
  expect(openStreams()).toHaveLength(1);
});

test('floating and bringing back moves the same session without a second stream', async () => {
  mount({ inline: true, experience: false });
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  const mounted = card();

  fireEvent.click(await screen.findByRole('button', { name: 'Float' }));
  await screen.findByText('Browser is floating.');
  await waitFor(() => expect(openStreams()).toHaveLength(0));

  fireEvent.click(screen.getByRole('button', { name: 'Bring back' }));
  await screen.findByTestId('live-surface-canvas');
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  expect(openStreams()[0]?.url.pathname).toContain(
    encodeURIComponent(surfaceId),
  );
  expect(card()).toBe(mounted);
});

test('switching to another chat and back returns to the same live session', async () => {
  const view = mount({ inline: true, experience: false });
  await waitFor(() => expect(openStreams()).toHaveLength(1));

  view.update({ inline: true, experience: false, threadId: 'other' });
  await waitFor(() => expect(openStreams()).toHaveLength(0));
  // The other chat cannot borrow this chat's browser.
  await screen.findByText(
    'Browser session is unavailable for this conversation.',
  );

  view.update({ inline: true, experience: false });
  await screen.findByTestId('live-surface-canvas');
  await waitFor(() => expect(openStreams()).toHaveLength(1));
  expect(changes(host.requests)).toEqual([]);
});

test.each([
  { label: 'session list', access: 200, sessions: 403 },
  { label: 'access check', access: 403, sessions: 403 },
])(
  'losing access at the $label removes the live page and offers retry',
  async ({ access, sessions }) => {
    mount({ inline: true, experience: false });
    await waitFor(() => expect(openStreams()).toHaveLength(1));

    host.accessStatus = access;
    host.sessionsStatus = sessions;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['float-over-chat'] });
    });
    await screen.findByText('Browser activity unavailable');
    await waitFor(() => expect(openStreams()).toHaveLength(0));
    expect(screen.queryByTestId('live-surface-canvas')).toBeNull();

    host.accessStatus = 200;
    host.sessionsStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByTestId('live-surface-canvas');
    await waitFor(() => expect(openStreams()).toHaveLength(1));
  },
);

test('a transient list failure keeps the live page without claiming it is unavailable', async () => {
  mount({ inline: true, experience: false });
  await waitFor(() => expect(openStreams()).toHaveLength(1));

  host.sessionsStatus = 503;
  await act(async () => {
    await client.refetchQueries({
      queryKey: ['float-over-chat', 'https://station.test', 'sessions'],
    });
  });
  // The read really failed: the list it keeps is the last good one.
  expect(
    client.getQueryState([
      'float-over-chat',
      'https://station.test',
      'sessions',
      'project',
      'authority',
    ])?.status,
  ).toBe('error');
  // Let React Query's batched notification reach the card before asserting.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.getByTestId('live-surface-canvas')).toBeTruthy();
  expect(screen.queryByText('Browser activity unavailable')).toBeNull();
  expect(openStreams()).toHaveLength(1);
  expect(host.streams).toHaveLength(1);
});
