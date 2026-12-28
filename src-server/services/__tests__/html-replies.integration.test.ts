import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { htmlReplyReference } from '@kontourai/station-shared/html-reply-document';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { createGateTestRegistry } from '../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  emit,
  FakeCodexProcess,
} from '../../providers/__tests__/codex-adapter-wire-harness.js';
import { FakeAcpProcess } from '../../providers/__tests__/fake-acp-process.js';
import { AcpAdapter } from '../../providers/adapters/acp-adapter.js';
import { CodexAdapter } from '../../providers/adapters/codex-adapter.js';
import { createHtmlReplyRoutes } from '../../routes/orchestration/html-replies.js';
import { createSelectedStationControlMcpServer } from '../../tools/station-control-mcp-server.js';
import { createLogger } from '../../utils/logger.js';
import type { ACPProcess } from '../acp/acp-process.js';
import { FeaturePreviewRegistry } from '../feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../identity/principal-resolver.js';
import { EventBus } from '../orchestration/event-bus.js';
import { EventStore } from '../orchestration/event-store.js';
import { OrchestrationService } from '../orchestration/orchestration-service.js';

const makeTempDir = trackTempDirs({ base: homedir() });
test('MCP html_render publishes into the EventStore, reopens with its transcript reference, and deletes with its session', async () => {
  const root = makeTempDir('html-mcp-persistence-');
  const file = join(root, 'events.sqlite');
  let store = new EventStore(file);
  const previews = new FeaturePreviewRegistry(
    root,
    createLogger({ name: 'html-mcp-test' }),
  );
  const choicesPreview = previews.bind({
    id: 'html-reply-choices',
    label: 'Visual reply actions',
    description: 'Show visual reply choices.',
  });
  store.upsertSession({
    provider: 'codex',
    threadId: 'publisher',
    cwd: root,
    status: 'running',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const app = new Hono().route(
    '/api/html-replies',
    createHtmlReplyRoutes({
      pages: store.htmlReplyPages(),
      choicesPreview,
      isInternalRequest: () => true,
      resolveCaller: () => ({ sessionId: 'publisher', assurance: 'bound' }),
      sessionContext: () => ({ cwd: root, conversationId: 'publisher' }),
      canReadSession: (id) => id === 'publisher',
      preview: async () => {
        throw new Error('Not requested');
      },
    }),
  );
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) =>
    app.request(input instanceof Request ? input : new Request(input, init)),
  );
  vi.stubEnv('STATION_API_BASE', 'http://html-mcp.test');
  const server = createSelectedStationControlMcpServer([
    'html_render',
    'html_preview',
  ]);
  const client = new Client({ name: 'html-reply-test', version: '1.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    expect((await client.listTools()).tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'html_preview',
          title: 'Preview a static PNG',
          description: expect.stringMatching(/static PNG.*html_render/),
        }),
        expect.objectContaining({
          name: 'html_render',
          title: 'Publish an interactive HTML page',
          description: expect.stringMatching(
            /interactive HTML page.*confirms storage/,
          ),
        }),
      ]),
    );
    const choices = [
      { id: 'side', label: 'Side panel', summary: 'Uses the right side' },
    ];
    const args = { html: '<h1>MCP retained page</h1>', height: 400, choices };
    const off = await client.callTool({ name: 'html_render', arguments: args });
    expect(off.isError).toBe(true);
    const refusal = off.content.find((part) => part.type === 'text');
    if (refusal?.type !== 'text') throw new Error('No preview refusal');
    expect(JSON.parse(refusal.text)).toMatchObject({
      success: false,
      code: 'feature_preview_disabled',
      previewId: 'html-reply-choices',
      settingsPath:
        '/settings?view=feature-previews&highlight=feature-previews',
    });
    await previews.setEnabled('html-reply-choices', true);
    const invalid = await app.request('/api/html-replies/render', {
      method: 'POST',
      body: JSON.stringify({ ...args, choices: [...choices, ...choices] }),
    });
    expect(invalid.status).toBe(400);
    const result = await client.callTool({
      name: 'html_render',
      arguments: args,
    });
    expect(result.isError).not.toBe(true);
    const content = result.content.find((part) => part.type === 'text');
    if (content?.type !== 'text') throw new Error('No reference was returned');
    const { htmlReply: reference } = JSON.parse(content.text);
    expect(content.text).not.toContain('<h1>');
    expect(content.text).not.toContain('Side panel');
    store.appendEvent({
      eventId: 'turn-start',
      provider: 'codex',
      threadId: 'publisher',
      method: 'turn.started',
      turnId: 'turn',
      prompt: 'Publish the page',
      createdAt: new Date().toISOString(),
    });
    store.appendEvent({
      eventId: 'published',
      provider: 'codex',
      threadId: 'publisher',
      method: 'tool.completed',
      turnId: 'turn',
      itemId: 'item',
      toolCallId: 'call',
      toolName: 'station-control/html_render',
      status: 'success',
      output: result,
      createdAt: new Date().toISOString(),
    });
    store.close();
    store = new EventStore(file);
    expect(store.htmlReplyPages().read(reference)).toMatchObject({
      html: '<h1>MCP retained page</h1>',
      choices,
    });
    const messages = projectRuntimeEventsToMessages(
      store
        .listEventWindowByTurn('publisher', { turnLimit: 1 })
        .events.map((row) => row.payload),
      { stableIds: true },
    );
    expect(JSON.stringify(messages)).toContain(reference.pageId);
    const completed = store
      .listEventWindowByTurn('publisher', { turnLimit: 1 })
      .events.find((row) => row.method === 'tool.completed');
    if (completed?.payload.method !== 'tool.completed')
      throw new Error('Missing bounded tool result');
    expect(completed.payload.htmlReply).toEqual(reference);
    expect(String(completed.payload.output).length).toBeLessThanOrEqual(84);
    store.deleteThread('publisher');
    expect(store.htmlReplyPages().read(reference)).toBeUndefined();
  } finally {
    await client.close();
    await server.close();
    store.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test.each(['acp', 'codex'] as const)(
  'the %s render route records the page with its transcript event before any engine result',
  async (provider) => {
    const cwd = makeTempDir(`html-${provider}-publish-`);
    const dbPath = join(cwd, 'events.sqlite');
    const store = new EventStore(dbPath);
    const db = new DatabaseSync(dbPath);
    const eventBus = new EventBus();
    const child = new FakeCodexProcess();
    const adapter =
      provider === 'codex'
        ? new CodexAdapter({ processFactory: () => child as never })
        : new AcpAdapter({
            getConnections: async () => [
              {
                id: 'fixture-acp',
                command: 'fixture-acp',
                args: ['acp', '--process-per-session'],
                name: 'Fixture ACP',
                enabled: true,
              },
            ],
            processFactory: (options) =>
              new FakeAcpProcess(options) as unknown as ACPProcess,
          });
    // The engine is scripted. Local installation and login are separate from publication.
    vi.spyOn(adapter, 'getPrerequisites').mockResolvedValue([]);
    const service = new OrchestrationService({
      adapterRegistry: createGateTestRegistry(adapter),
      eventBus,
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn() },
      resolveSessionAgent: async (input) => ({
        ...input,
        agent: { slug: 'fixture-acp' },
      }),
    });
    const threadId = `${provider}:visual`;
    const reply = async (method: string, result: unknown) => {
      let request: { id: string | number } | undefined;
      await vi.waitFor(() => {
        request = child.stdin.lines
          .map((line) => JSON.parse(line))
          .find((line) => line.method === method && 'id' in line);
        expect(request).toBeDefined();
      });
      if (!request) throw new Error(`No ${method} request`);
      await emit(child, { id: request.id, result });
    };
    const app = createHtmlReplyRoutes({
      pages: store.htmlReplyPages(),
      capturePublisher: (id) => service.captureHtmlReplyPublisher(id),
      isInternalRequest: () => true,
      resolveCaller: () => ({
        sessionId: threadId,
        assurance: 'delegated-custody',
      }),
      sessionContext: () => ({ cwd, conversationId: threadId }),
      canReadSession: (id) => id === threadId,
      preview: async () => {
        throw new Error('Not requested');
      },
    });
    const publish = () =>
      app.request('/render', {
        method: 'POST',
        body: JSON.stringify({
          html: `<p>${'x'.repeat(8874)}</p>`,
          height: 450,
        }),
      });
    try {
      // The Station's owner starts the chat and sends its turn.
      const started = service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId,
            provider,
            cwd,
            metadata: {
              connectionId: 'fixture-acp',
              agentSlug: 'fixture-acp',
              userId: LOCAL_OPERATOR_PRINCIPAL_ID,
            },
          },
        },
        { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      );
      await Promise.all([
        started,
        (async () => {
          if (provider === 'codex') {
            await reply('initialize', { userAgent: 'fixture' });
            await reply('thread/start', { thread: { id: 'native-visual' } });
          }
        })(),
      ]);
      expect((await publish()).status).toBe(409);
      expect(
        db
          .prepare('SELECT COUNT(*) AS n FROM orchestration_html_reply_pages')
          .get(),
      ).toEqual({ n: 0 });
      const sent = service.dispatch(
        {
          type: 'sendTurn',
          input: { threadId, input: 'Publish a page' },
        },
        { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      );
      await Promise.all([
        sent,
        provider === 'codex'
          ? reply('turn/start', { turn: { id: 'turn-visual' } })
          : Promise.resolve(),
      ]);
      await vi.waitFor(() =>
        expect(service.stationControlCallingTurn(threadId).kind).toBe('turn'),
      );
      const turn = service.stationControlCallingTurn(threadId);
      if (turn.kind !== 'turn') throw new Error('No current publishing turn');
      const turnId = turn.turnId;
      if (provider === 'codex') expect(turnId).toBe('turn-visual');
      const received: unknown[] = [];
      const unsub = eventBus.subscribe(({ data }) => {
        const event = data?.event;
        if (
          event &&
          typeof event === 'object' &&
          'method' in event &&
          event.method === 'tool.completed' &&
          'eventId' in event &&
          typeof event.eventId === 'string'
        )
          received.push(event);
      });
      try {
        db.exec(
          "CREATE TRIGGER reject_html_event BEFORE INSERT ON orchestration_events WHEN NEW.method = 'tool.completed' BEGIN SELECT RAISE(ABORT, 'injected visual reply event failure'); END",
        );
        expect((await publish()).status).toBe(400);
        expect(
          db
            .prepare('SELECT COUNT(*) AS n FROM orchestration_html_reply_pages')
            .get(),
        ).toEqual({ n: 0 });
        expect(received).toEqual([]);
        db.exec('DROP TRIGGER reject_html_event');
        const codexCall = {
          threadId: 'native-visual',
          turnId,
          item: {
            id: 'codex-render',
            type: 'mcpToolCall',
            server: 'station-control',
            tool: 'html_render',
          },
        };
        if (provider === 'codex')
          await emit(child, { method: 'item/started', params: codexCall });
        const rendered = await publish();
        expect(rendered.status).toBe(200);
        const htmlReply = htmlReplyReference(await rendered.json());
        if (!htmlReply)
          throw new Error('No publication reference was returned');
        const retry = await publish();
        expect(retry.status).toBe(200);
        expect(await retry.json()).toEqual({ success: true, htmlReply });
        expect(received).toEqual([
          expect.objectContaining({
            eventId: htmlReply.pageId,
            method: 'tool.completed',
            provider,
            threadId,
            turnId,
            output: { success: true, htmlReply },
          }),
        ]);
        if (provider === 'codex') {
          await emit(child, {
            method: 'item/completed',
            params: {
              ...codexCall,
              item: {
                ...codexCall.item,
                status: 'completed',
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({ success: true, htmlReply }),
                    },
                  ],
                },
              },
            },
          });
          await vi.waitFor(() =>
            expect(received).toEqual([
              expect.objectContaining({ eventId: htmlReply.pageId }),
              expect.objectContaining({
                toolCallId: 'codex-render',
                toolName: 'station-control/html_render',
                turnId,
                output: { success: true },
              }),
            ]),
          );
          store.appendEvent({
            eventId: 'wrapped-result',
            provider,
            method: 'tool.completed',
            threadId,
            turnId,
            itemId: 'wrapper',
            toolCallId: 'wrapper',
            toolName: 'functions.exec',
            status: 'success',
            output: JSON.stringify({ success: true, htmlReply }),
            createdAt: new Date().toISOString(),
          });
        }
        store.appendEvent({
          eventId: 'provider-echo',
          provider,
          method: 'tool.completed',
          threadId,
          turnId,
          itemId: 'render',
          toolCallId: 'render',
          toolName: 'mcp_station-control_html_render',
          status: 'success',
          output: { success: true, htmlReply },
          createdAt: new Date().toISOString(),
        });
        const events = store.listEventWindowByTurn(threadId, {
          turnLimit: 1,
        }).events;
        expect(
          events.find(({ id }) => id === 'provider-echo')?.payload,
        ).toMatchObject({
          turnId,
          toolName: 'mcp_station-control_html_render',
        });
        expect(
          events.find(({ id }) => id === 'provider-echo')?.payload,
        ).not.toHaveProperty('htmlReply');
        if (provider === 'codex') {
          expect(
            events.find(({ id }) => id === 'wrapped-result')?.payload,
          ).toMatchObject({
            turnId,
            toolName: 'functions.exec',
          });
          expect(
            events.find(({ id }) => id === 'wrapped-result')?.payload,
          ).not.toHaveProperty('htmlReply');
        }
        expect(
          events.flatMap(({ payload }) =>
            payload.method === 'tool.completed' && payload.htmlReply
              ? [payload.htmlReply]
              : [],
          ),
        ).toEqual([htmlReply]);
        expect(store.htmlReplyPages().read(htmlReply)).toMatchObject({
          height: 450,
        });
        const reloaded = new EventStore(dbPath);
        try {
          const messages = projectRuntimeEventsToMessages(
            reloaded
              .listEventWindowByTurn(threadId, { turnLimit: 1 })
              .events.map(({ payload }) => payload),
            { stableIds: true },
          );
          expect(
            messages
              .flatMap((message) => message.parts)
              .flatMap((part) =>
                part.type === 'tool-invocation' && part.htmlReply
                  ? [part.htmlReply]
                  : [],
              ),
          ).toEqual([htmlReply]);
          expect(reloaded.htmlReplyPages().read(htmlReply)?.height).toBe(450);
        } finally {
          reloaded.close();
        }
      } finally {
        unsub();
      }
    } finally {
      await service.shutdown();
      db.close();
      store.close();
    }
  },
);
