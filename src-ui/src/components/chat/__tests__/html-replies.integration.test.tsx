/** @vitest-environment jsdom */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../../src-server/__test-utils__/temp-dirs.js';
import { createBoardRoutes } from '../../../../../src-server/routes/board.js';
import { createHtmlReplyRoutes } from '../../../../../src-server/routes/orchestration/html-replies.js';
import { BoardStore } from '../../../../../src-server/services/board/board-store.js';
import { createHtmlReplyPages } from '../../../../../src-server/services/orchestration/html-reply-pages.js';
import { conversationPartToContentParts } from '../../../hooks/orchestration/conversationTranscriptParts';
import { HtmlReplyChoiceDraftContext } from '../ChatInteractionContexts';
import { MessageContent } from '../message-bubble/MessageContent';
import { PublishedHtmlReply } from '../PublishedHtmlReply';
import { StreamingMessageView } from '../StreamingMessage';

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://html-reply.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ theme: 'dark' }),
}));
vi.mock('../ToolCallDisplay', () => ({
  ToolCallDisplay: () => <div>Published page tool</div>,
}));

const makeTempDir = trackTempDirs();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('the frame stays loaded through composer changes and only trusted controls draft a reply or pin the page', async () => {
  const root = makeTempDir('html-reply-ui-actions-');
  const db = new DatabaseSync(':memory:');
  try {
    const board = { kind: 'session', id: 'publisher' } as const;
    const pages = createHtmlReplyPages(db, (id) => id === board.id);
    const choice = {
      id: 'side',
      label: 'Side panel',
      summary: 'Keep the conversation in view.',
    };
    const reference = pages.publish(board.id, 'conversation', {
      version: 1,
      html: '<h1>Layout</h1>',
      height: 320,
      choices: [choice, { id: 'stack', label: 'Stack' }],
    });
    const boards = new BoardStore(join(root, 'boards'));
    const server = new Hono()
      .route(
        '/api/html-replies',
        createHtmlReplyRoutes({
          pages,
          choicesPreview: { select: (branches) => branches.enabled() },
          actions: () => ({ board }),
          frameOrigin: () => 'http://sandbox.test',
          isInternalRequest: () => false,
          resolveCaller: () => null,
          sessionContext: () => undefined,
          canReadSession: (id) => id === board.id,
          preview: async () => {
            throw new Error('Unexpected preview');
          },
        }),
      )
      .route(
        '/api/board',
        createBoardRoutes(boards, {
          canReadSession: (id) => id === board.id,
          canChangeSession: (id) => id === board.id,
          taskExists: () => false,
          resolveHtmlReplyPin: (ref) => (pages.contains(ref) ? {} : undefined),
        }),
      );
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) =>
        server.request(
          input instanceof Request ? input : new Request(input, init),
        ),
    );
    const prefill = vi.fn(() => true);
    const query = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const draft = {
      conversationId: 'conversation',
      sessionId: board.id,
      prefill,
    };
    const content = (target: typeof draft | null) => (
      <QueryClientProvider client={query}>
        <HtmlReplyChoiceDraftContext.Provider value={target}>
          <PublishedHtmlReply reference={reference} />
          <iframe title="Unrelated frame" />
        </HtmlReplyChoiceDraftContext.Provider>
      </QueryClientProvider>
    );
    const view = render(content(null));
    const frame = await screen.findByTitle<HTMLIFrameElement>('Visual reply');
    if (!frame.contentWindow) throw new Error('Missing visual reply window');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    const send = (
      data: unknown,
      origin = 'http://sandbox.test',
      source = frame.contentWindow,
    ) =>
      act(() =>
        window.dispatchEvent(
          new MessageEvent('message', { data, source, origin }),
        ),
      );
    send({ type: 'html-reply-ready' });
    const loads = () =>
      post.mock.calls.filter(([message]) => message.type === 'html-reply-load');
    expect(loads()).toHaveLength(1);
    view.rerender(content(draft));
    expect(loads()).toHaveLength(1);
    const button = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Choose Side panel',
    });
    expect(button.disabled).toBe(false);
    expect(frame.contains(button)).toBe(false);
    expect(button.contains(screen.getByText(choice.summary))).toBe(true);
    const hint = { type: 'html-reply-highlight-choice', choiceId: choice.id };
    send(hint, 'null');
    send(
      hint,
      'http://sandbox.test',
      screen.getByTitle<HTMLIFrameElement>('Unrelated frame').contentWindow,
    );
    send({ ...hint, choiceId: 'undeclared' });
    expect(button.hasAttribute('aria-current')).toBe(false);
    send(hint);
    expect(button.getAttribute('aria-current')).toBe('true');
    view.rerender(content(null));
    expect(
      screen.getByRole('button', {
        name: 'Choose Side panel',
        description:
          'Choices are available when the reply composer is ready. Keep the conversation in view.',
      }),
    ).toBe(button);
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    view.rerender(content(draft));
    expect(button.disabled).toBe(false);
    expect(screen.getByTitle('Visual reply')).toBe(frame);
    expect(loads()).toHaveLength(1);
    send({ ...hint, choiceId: 'undeclared' });
    send({ type: 'html-reply-choose', choiceId: 'side' });
    send({ type: 'html-reply-pin', pageId: reference.pageId });
    expect(button.getAttribute('aria-current')).toBe('true');
    expect(prefill).not.toHaveBeenCalled();
    expect((await boards.read(board)).widgets).toEqual([]);
    fireEvent.click(button);
    expect(prefill).toHaveBeenCalledExactlyOnceWith(
      choice,
      expect.objectContaining({ reference }),
    );
    expect(
      screen.queryByRole('button', { name: 'More visual reply actions' }),
    ).toBeNull();
    view.rerender(content(Object.assign({}, draft, { draftReferences: true })));
    fireEvent.click(
      screen.getByRole('button', { name: 'More visual reply actions' }),
    );
    fireEvent.click(await screen.findByText('Add page to draft'));
    expect(prefill).toHaveBeenLastCalledWith(
      `Visual reply ${reference.pageId} from Session ${reference.sessionId}`,
      expect.objectContaining({ reference }),
    );
    expect(screen.getByTitle('Visual reply')).toBe(frame);
    fireEvent.click(screen.getByRole('button', { name: 'Pin to Board' }));
    await screen.findByRole('button', { name: 'Pinned to Board' });
    expect((await boards.read(board)).widgets).toMatchObject([
      { htmlReply: reference },
    ]);
  } finally {
    db.close();
  }
});

test.each([
  'mcp__station-control__html_render',
  'Tool: station-control/html_render',
  'station-control/html_render',
])(
  'render route stores immutable bytes and the transcript mounts the qualified visual result %s with current read authorization',
  async (toolName) => {
    const publication = toolName === 'station-control/html_render';
    const root = makeTempDir('html-reply-integration-');
    const file = join(root, 'events.sqlite');
    let db = new DatabaseSync(file);
    let pages = createHtmlReplyPages(
      db,
      (sessionId) => sessionId === 'session-a',
    );
    const app = new Hono();
    const caller = {
      sessionId: 'session-a',
      conversationId: 'conversation-a',
      assurance: 'bound' as const,
    };
    app.route(
      '/api/html-replies',
      createHtmlReplyRoutes({
        pages: pages,
        frameOrigin: () => 'http://sandbox.test',
        isInternalRequest: () => true,
        resolveCaller: () => caller,
        sessionContext: () => ({ cwd: root, conversationId: 'conversation-a' }),
        canReadSession: (sessionId) => sessionId === 'session-a',
        preview: async () => {
          throw new Error('Preview not requested');
        },
      }),
    );
    vi.stubGlobal(
      'fetch',
      (input: string | URL | Request, init?: RequestInit) =>
        app.request(
          input instanceof Request ? input : new Request(input, init),
        ),
    );
    vi.stubEnv('STATION_API_BASE', 'http://html-reply.test');
    try {
      const response = await app.request('/api/html-replies/render', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          html: '<h1>Retained visual reply</h1>',
          height: 420,
        }),
      });
      expect(response.status).toBe(200);
      const result = {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(await response.json()),
          },
        ],
      };
      const text = result.content.find((part) => part.type === 'text');
      if (text?.type !== 'text') throw new Error('No tool reference');
      const { htmlReply: reference } = JSON.parse(text.text);
      expect(reference.sessionId).toBe('session-a');
      expect(text.text).not.toContain('<h1>');
      db.close();
      db = new DatabaseSync(file);
      pages = createHtmlReplyPages(
        db,
        (sessionId) => sessionId === 'session-a',
      );
      expect(pages.read(reference)?.html).toBe(
        '<h1>Retained visual reply</h1>',
      );
      // The route must read the reopened canonical store, not an in-memory result.
      const readApp = new Hono().route(
        '/api/html-replies',
        createHtmlReplyRoutes({
          pages: pages,
          frameOrigin: () => 'http://sandbox.test',
          isInternalRequest: () => false,
          resolveCaller: () => null,
          sessionContext: () => undefined,
          canReadSession: (sessionId) => sessionId === 'session-a',
          preview: async () => {
            throw new Error('Not requested');
          },
        }),
      );
      vi.stubGlobal(
        'fetch',
        (input: string | URL | Request, init?: RequestInit) =>
          readApp.request(
            input instanceof Request ? input : new Request(input, init),
          ),
      );
      const rows = projectRuntimeEventsToMessages(
        [
          {
            eventId: publication ? reference.pageId : 'published',
            provider: publication ? 'codex' : 'acp',
            threadId: 'session-a',
            method: 'tool.completed',
            turnId: 'turn-a',
            itemId: 'item-a',
            toolCallId: publication
              ? `html-reply:${reference.pageId}`
              : 'call-a',
            toolName,
            status: 'success',
            output: JSON.stringify(result).slice(0, 84),
            htmlReply: reference,
            createdAt: new Date().toISOString(),
          },
        ],
        { stableIds: true },
      );
      const row = rows.find((row) => row.role === 'assistant');
      if (!row)
        throw new Error('Published tool did not project to an assistant row');
      const query = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const view = render(
        <QueryClientProvider client={query}>
          <MessageContent
            contentParts={row.parts.flatMap(conversationPartToContentParts)}
            textContent=""
            chatFontSize={14}
            showReasoning={false}
            isStreamingMessage={false}
            foldWork
          />
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(screen.queryByTitle('Visual reply')).toBeInstanceOf(
          HTMLIFrameElement,
        ),
      );
      const iframe = screen.getByTitle('Visual reply');
      if (!(iframe instanceof HTMLIFrameElement))
        throw new Error('Missing visual reply frame');
      const post = vi.spyOn(
        (iframe as HTMLIFrameElement).contentWindow!,
        'postMessage',
      );
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: (iframe as HTMLIFrameElement).contentWindow,
            origin: 'http://sandbox.test',
            data: { type: 'html-reply-ready' },
          }),
        );
      });
      await waitFor(() =>
        expect(post).toHaveBeenCalledWith(
          { type: 'html-reply-load', html: '<h1>Retained visual reply</h1>' },
          'http://sandbox.test',
        ),
      );
      if (publication) {
        expect(screen.queryByText('Published page tool')).toBeNull();
      } else {
        expect(screen.getByText('Published page tool')).toBeTruthy();
      }
      expect(
        (
          await readApp.request(
            `/api/html-replies/other-session/${reference.pageId}`,
          )
        ).status,
      ).toBe(404);
      pages.deleteThread('session-a');
      expect(pages.read(reference)).toBeUndefined();
      expect(
        (
          await readApp.request(
            `/api/html-replies/session-a/${reference.pageId}`,
          )
        ).status,
      ).toBe(404);
      view.unmount();
      // The live renderer receives completed tool parts while the turn continues.
      const liveParts = row.parts.flatMap(conversationPartToContentParts);
      const live = render(
        <QueryClientProvider client={query}>
          <StreamingMessageView
            sessionId="session-a"
            agentIcon={null}
            agentIconStyle={{}}
            fontSize={14}
            streamingText=""
            hasContent
            contentParts={[]}
            contentRevision={0}
            suppressActivity
          />
        </QueryClientProvider>,
      );
      expect(screen.queryByTitle('Visual reply')).toBeNull();
      // Restore bytes for the distinct streaming mount assertion.
      const liveRef = pages.publish('session-a', 'conversation-a', {
        version: 1,
        html: '<h1>Live page</h1>',
        height: 400,
      });
      live.rerender(
        <QueryClientProvider client={query}>
          <StreamingMessageView
            sessionId="session-a"
            agentIcon={null}
            agentIconStyle={{}}
            fontSize={14}
            streamingText=""
            hasContent
            contentRevision={1}
            suppressActivity
            contentParts={liveParts.map((part) => ({
              ...part,
              htmlReply: liveRef,
            }))}
          />
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(screen.queryByTitle('Visual reply')).toBeInstanceOf(
          HTMLIFrameElement,
        ),
      );
      query.clear();
    } finally {
      db.close();
    }
  },
);
