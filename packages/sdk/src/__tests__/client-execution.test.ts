import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ChatHttpError as ClientChatHttpError, sentTurnKey } from '../client';
import {
  continueExecutionMessage,
  ForegroundMessageIndeterminateError,
  getConversationContextBoundaryStatus,
  getConversationHandoffStatus,
  getTurnDelivery,
  handoffExecutionMessage,
  queueExecutionMessage,
  submitConversationSteer,
} from '../client/execution';
import { sendExecutionMessage } from '../client/send-execution-message';
import { ChatHttpError } from '../query-domains/chatRuntimeStream';

describe('client execution', () => {
  test.each([false, true])(
    'queued input retains automatic background admission=%s on the wire',
    async (automaticBackground) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              outcome: 'queued',
              conversationId: 'conv',
              clientTurnId: 'queued-key',
              entry: { state: 'queued' },
            },
          }),
          { status: 202 },
        ),
      );
      vi.stubGlobal('fetch', fetcher);
      await queueExecutionMessage('http://station.test', {
        target: { agent: agentId('station') },
        conversationId: 'conv',
        clientTurnId: 'queued-key',
        message: 'go later',
        automaticBackground,
      });
      expect(fetcher.mock.calls[0][0]).toBe(
        `http://station.test/api/orchestration/chat${automaticBackground ? '/background' : ''}`,
      );
      expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
        whenBusy: 'queue',
        clientTurnId: 'queued-key',
      });
    },
  );

  afterEach(() => vi.unstubAllGlobals());

  test('steering submits the observed session head and refuses an older Station without one', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { currentHead: '["session-a",7]' },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              kind: 'steer',
              state: 'queued',
              conversationId: 'conv',
              clientTurnId: 'k',
              message: 'go',
              expectedHead: '["session-a",7]',
            },
          }),
          { status: 202 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { entries: [] } })),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      submitConversationSteer('http://station.test', 'conv', {
        key: 'k',
        message: 'go',
      }),
    ).resolves.toMatchObject({ kind: 'steer' });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({
        kind: 'steer',
        key: 'k',
        message: 'go',
        expectedHead: '["session-a",7]',
      }),
    });
    await expect(
      submitConversationSteer('http://station.test', 'conv', {
        key: 'new',
        message: 'no',
      }),
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('steering does not accept a receipt for a different key', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { currentHead: '["session-a",7]' },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              kind: 'steer',
              state: 'queued',
              conversationId: 'conv',
              clientTurnId: 'other',
              message: 'go',
            },
          }),
          { status: 202 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      submitConversationSteer('http://station.test', 'conv', {
        key: 'k',
        message: 'go',
      }),
    ).rejects.toThrow();
  });

  test('a restricted start never falls back when the dedicated route is missing', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response('Not found', { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const start = {
      target: {
        environment: { kind: 'current' as const },
        agent: agentId('station'),
      },
      message: 'Keep private',
      conversationId: 'draft',
      initialChatMemoryMode: 'temporary' as const,
    };
    await expect(
      sendExecutionMessage('http://station.test', start),
    ).rejects.toThrow();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'http://station.test/api/orchestration/chat/with-private-memory',
    ]);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
      initialChatMemoryMode: 'temporary',
    });
    for (const unsupported of [
      { automaticBackground: true },
      { whenBusy: 'queue' as const },
      { target: { agent: agentId('station') } },
    ]) {
      await expect(
        sendExecutionMessage('http://station.test', {
          ...start,
          ...unsupported,
        }),
      ).rejects.toThrow(/private memory/);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  test('returns the private review notice from the Station without adding it to the request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      Response.json({
        success: true,
        data: {
          conversationId: 'chat',
          sessionId: 'chat',
          providerTurnId: 'turn',
          privateMemory: 'pending-review',
        },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const result = await sendExecutionMessage('http://station.test', {
      target: { environment: { kind: 'current' }, agent: agentId('station') },
      message: 'Remember: release day = Friday',
    });
    expect(result.privateMemory).toBe('pending-review');
    expect(
      JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)),
    ).not.toHaveProperty('privateMemory');
  });

  test('sends the canonical target to the controlling Station', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            conversationId: 'conv-1',
            sessionId: 'session-1',
            providerTurnId: 'provider-turn-1',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const receipt = await sendExecutionMessage('http://station.test', {
      message: 'Inspect the target',
      target: {
        environment: { kind: 'current' },
        agent: agentId('station'),
      },
      ambientContext: '[Timezone: America/Denver]',
      clientTurnId: 'client-turn-1',
    });

    expect(receipt.providerTurnId).toBe('provider-turn-1');

    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/chat',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          message: 'Inspect the target',
          target: { environment: { kind: 'current' }, agent: 'station' },
          ambientContext: '[Timezone: America/Denver]',
          clientTurnId: 'client-turn-1',
        }),
      }),
    );
  });

  test('uses the fixed automatic background route without sending an intent field', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            conversationId: 'conv-background',
            sessionId: 'session-background',
            providerTurnId: 'turn-background',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await sendExecutionMessage('http://station.test', {
      message: 'Replay later',
      target: {
        environment: { kind: 'current' },
        agent: agentId('station'),
      },
      automaticBackground: true,
      clientTurnId: 'background-key',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/chat/background',
      expect.objectContaining({
        body: JSON.stringify({
          message: 'Replay later',
          target: { environment: { kind: 'current' }, agent: 'station' },
          clientTurnId: 'background-key',
        }),
      }),
    );
  });

  test.each(['send', 'continue'])(
    'preserves a queued receipt as a typed outcome for ordinary %s callers',
    async (route) => {
      const receipt = {
        outcome: 'queued',
        conversationId: 'conv-1',
        clientTurnId: 'queued-key',
        entry: {
          conversationId: 'conv-1',
          clientTurnId: 'queued-key',
          kind: 'follow-up',
          state: 'queued',
          message: 'waiting',
          createdAt: '2030-01-01T00:00:00.000Z',
          updatedAt: '2030-01-01T00:00:00.000Z',
        },
      };
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ success: true, data: receipt }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const pending =
        route === 'send'
          ? sendExecutionMessage('http://station.test', {
              conversationId: 'conv-1',
              clientTurnId: 'queued-key',
              message: 'waiting',
              target: {
                environment: { kind: 'current' },
                agent: agentId('station'),
              },
            })
          : continueExecutionMessage('http://station.test', 'conv-1', {
              clientTurnId: 'queued-key',
              message: 'waiting',
            });
      const caught = await pending.catch((error: unknown) => error);
      expect(caught).toMatchObject({
        name: 'ForegroundMessageQueuedError',
        status: 202,
        outcome: 'queued',
        receipt,
      });
      expect(sentTurnKey(caught)).toBe('queued-key');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  test.each(['send', 'continue'] as const)(
    '%s returns its generated wire key and chooses a fresh key for another call',
    async (kind) => {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: {
                conversationId: 'conv-keys',
                sessionId: 'session-keys',
                providerTurnId: 'turn-keys',
              },
            }),
            { status: 200 },
          ),
      );
      vi.stubGlobal('fetch', fetchMock);
      const send = () =>
        kind === 'send'
          ? sendExecutionMessage('http://station.test', {
              message: 'hello',
              target: { agent: agentId('station') },
            })
          : continueExecutionMessage('http://station.test', 'conv-keys', {
              message: 'hello',
            });
      const first = await send();
      const second = await send();
      const keys = fetchMock.mock.calls.map(
        ([, init]) => JSON.parse(String(init?.body)).clientTurnId,
      );
      expect(keys[0]).toEqual(expect.any(String));
      expect(keys[0]).not.toBe(keys[1]);
      expect(first).toMatchObject({ clientTurnId: keys[0] });
      expect(second).toMatchObject({ clientTurnId: keys[1] });
    },
  );

  test.each(['send', 'background', 'continue'] as const)(
    '%s retains the exact wire input when an uncertain send is deliberately retried',
    async (kind) => {
      const failure = Object.freeze(
        new TypeError('Response lost after sending.'),
      );
      const bodies: unknown[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (_url, init) => {
          bodies.push(JSON.parse(String(init?.body)));
          throw failure;
        }),
      );
      const send = (clientTurnId?: string) =>
        kind === 'continue'
          ? continueExecutionMessage(
              'http://station.test',
              'retry-conversation',
              { message: 'same input', clientTurnId },
            )
          : sendExecutionMessage('http://station.test', {
              conversationId: 'retry-conversation',
              message: 'same input',
              target: {
                environment: { kind: 'current' },
                agent: agentId('station'),
              },
              ...(kind === 'background' ? { automaticBackground: true } : {}),
              clientTurnId,
            });
      const first = await send().catch((error: unknown) => error);
      expect(first).toBe(failure);
      const key = sentTurnKey(first);
      expect(key).toEqual(expect.any(String));
      const second = await send(key).catch((error: unknown) => error);
      expect(second).toBe(failure);
      expect(sentTurnKey(second)).toBe(key);
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toEqual(bodies[0]);
    },
  );

  test('continuation preserves a frozen transport error and its supplied key', async () => {
    const failure = Object.freeze(new TypeError('The answer was lost.'));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(failure));
    const caught = await continueExecutionMessage(
      'http://station.test',
      'conv-keys',
      {
        message: 'hello',
        clientTurnId: 'continue-key',
      },
    ).catch((error: unknown) => error);
    expect(caught).toBe(failure);
    expect(sentTurnKey(caught)).toBe('continue-key');
  });

  test.each(['', '   ', 'x'.repeat(201), 42, null])(
    'rejects invalid continuation key %j before any request',
    async (clientTurnId) => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        Reflect.apply(continueExecutionMessage, undefined, [
          'http://station.test',
          'conv-keys',
          {
            message: 'hello',
            clientTurnId,
          },
        ]),
      ).rejects.toThrow(TypeError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test('never treats a receipt without provider turn evidence as accepted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: { conversationId: 'conv-1', sessionId: 'session-1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    await expect(
      sendExecutionMessage('http://station.test', {
        message: 'Do not accept without identity',
        target: { environment: { kind: 'current' }, agent: agentId('station') },
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'foreground_message_indeterminate',
    });
  });

  test('uses the explicit handoff route and requires its durable disclosure', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            conversationId: 'conv-1',
            sessionId: 'session-2',
            providerTurnId: 'turn-2',
            handoff: {
              predecessorSessionId: 'session-1',
              sessionId: 'session-2',
              currentSessionId: 'session-2',
              outcome: 'created',
              target: {
                agentId: 'codex',
                engine: { kind: 'connection', connectionId: 'codex' },
              },
              carried: ['authorizedTranscript'],
              reset: ['providerNativeCursor'],
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const receipt = await handoffExecutionMessage(
      'http://station.test',
      'conv/1',
      {
        message: 'Continue with Codex',
        idempotencyKey: 'handoff-1',
        target: { environment: { kind: 'current' }, agent: agentId('codex') },
      },
    );

    expect(receipt.handoff.predecessorSessionId).toBe('session-1');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/conversations/conv%2F1/handoff',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  test('never downgrades staged handoff when the receiver lacks the route', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('404 Not Found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const request = {
      message: 'Continue with Codex',
      idempotencyKey: 'handoff-1',
      target: {
        environment: { kind: 'current' as const },
        agent: agentId('codex'),
        expectedEngine: { kind: 'station' as const },
        model: { override: 'gpt-5.4' },
      },
      stagedHandoff: {
        expectedCurrentSessionId: 'session-1',
        contextPolicy: 'continue-from-history' as const,
      },
    };

    await expect(
      handoffExecutionMessage('http://station.test', 'conv/1', request),
    ).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/conversations/conv%2F1/staged-handoff',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(request),
      }),
    );
  });

  test('classifies a response without a handoff receipt as indeterminate', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              conversationId: 'conversation-a',
              sessionId: 'session-b',
              providerTurnId: 'turn-b',
              target: { kind: 'agent', id: 'codex' },
              resolution: {},
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    let error: unknown;
    try {
      await handoffExecutionMessage('http://station.test', 'conversation-a', {
        message: 'Continue',
        idempotencyKey: 'handoff-key',
        target: { agent: agentId('codex') },
      });
    } catch (cause) {
      error = cause;
    }

    expect(error).toMatchObject({
      status: 409,
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
  });

  test('reads durable handoff status without a target payload', async () => {
    const data = {
      conversationId: 'conversation-a',
      currentSessionId: 'session-b',
      status: 'accepted',
      marker: {
        predecessorSessionId: 'session-a',
        sessionId: 'session-b',
        idempotencyKey: 'handoff/key',
        targetAgentId: 'deleted-agent',
        createdAt: '2026-08-24T00:00:00.000Z',
        carried: [],
        reset: [],
      },
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      getConversationHandoffStatus(
        'http://station.test',
        'conversation/a',
        'handoff/key',
      ),
    ).resolves.toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/conversations/conversation%2Fa/handoffs/handoff%2Fkey',
      expect.anything(),
    );
  });

  test("reads a send's delivery by its key, and never reads a refusal as not-received", async () => {
    const data = {
      outcome: 'received',
      conversationId: 'conversation/a',
      clientTurnId: 'turn/key',
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      getTurnDelivery('http://station.test', 'conversation/a', 'turn/key'),
    ).resolves.toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/conversations/conversation%2Fa/turn-deliveries/turn%2Fkey',
      expect.anything(),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await getTurnDelivery('http://station.test', 'c', 'k', {
      projectSlug: 'my project',
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://station.test/api/orchestration/conversations/c/turn-deliveries/k?projectSlug=my%20project',
      expect.anything(),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: 'Not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    // An older Station has no lookup: that must not read as "safe to resend".
    await expect(
      getTurnDelivery('http://station.test', 'conversation/a', 'turn/key'),
    ).rejects.toBeInstanceOf(ClientChatHttpError);
  });

  test('reads durable context-boundary status with the idempotency key', async () => {
    const data = {
      boundaryId: 'boundary-a',
      conversationId: 'conversation-a',
      predecessorSessionId: 'session-a',
      successorSessionId: 'session-b',
      policy: 'empty-next-cold-start',
      status: 'claimed',
      actorId: 'user-a',
      createdAt: '2026-08-25T00:00:00.000Z',
      priorTranscriptInjected: false,
      omitted: ['provider-native history'],
      preserved: ['canonical transcript'],
      retryable: false,
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      getConversationContextBoundaryStatus(
        'http://station.test',
        'conversation/a',
        'key/a',
      ),
    ).resolves.toEqual(data);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/conversations/conversation%2Fa/context-boundary/key%2Fa',
      expect.anything(),
    );
  });

  test('keeps a refusal’s details, so the composer renders its structure (#1796)', async () => {
    const details = {
      requested: 'never',
      requester: { kind: 'device', deviceId: 'c74f5951', deviceName: 'Laptop' },
      station: {},
      grant: {
        by: 'operator',
        scope: 'approval:full-access',
        uiSteps: ['Step.'],
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: false,
            error: 'Full access was not applied.',
            code: 'approval-full-access-not-granted',
            details,
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    const error = await sendExecutionMessage('http://station.test', {
      message: 'hello',
      target: { environment: { kind: 'current' }, agent: agentId('station') },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ChatHttpError);
    expect(error).toMatchObject({
      status: 403,
      code: 'approval-full-access-not-granted',
      details,
    });
  });

  test.each([
    {
      status: 400,
      code: 'continuation_workspace_worktree_gone',
      message: "This conversation's worktree is gone and cannot be resumed.",
    },
    {
      status: 409,
      code: 'client_turn_input_conflict',
      message:
        'This client turn key already names a different submitted input.',
    },
  ])(
    'preserves a coded orchestration refusal $code for the composer',
    async ({ status, code, message }) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: false,
            error: message,
            code,
          }),
          { status, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      let error: unknown;
      try {
        await sendExecutionMessage('http://station.test', {
          message: 'Resume safely',
          target: {
            environment: { kind: 'current' },
            agent: agentId('station'),
          },
        });
        expect.unreachable('expected an orchestration refusal');
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ChatHttpError);
      expect(error).toMatchObject({
        status,
        serverMessage: message,
        code,
      });
      expect(ChatHttpError).toBe(ClientChatHttpError);
    },
  );

  test('parses foreground indeterminacy as typed no-retry evidence', async () => {
    const receipt = {
      commandId: 'command-uncertain',
      threadId: 'conversation-uncertain',
      commandType: 'startSession',
      status: 'accepted',
      createdAt: '2026-08-13T00:00:00.000Z',
    };
    const session = {
      threadId: 'conversation-uncertain',
      provider: 'claude',
      status: 'ready',
      createdAt: '2026-08-13T00:00:00.000Z',
      updatedAt: '2026-08-13T00:00:00.000Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: false,
            error:
              'Session may already be running; do not retry automatically.',
            code: 'foreground_message_indeterminate',
            outcome: 'indeterminate',
            receipt,
            receiptStatus: 'unavailable',
            session,
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    let error: unknown;
    try {
      await sendExecutionMessage('http://station.test', {
        message: 'Start safely',
        target: {
          environment: { kind: 'current' },
          agent: agentId('claude'),
        },
      });
      expect.unreachable('expected typed foreground indeterminacy');
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ForegroundMessageIndeterminateError);
    expect(error).toMatchObject({
      name: 'ForegroundMessageIndeterminateError',
      status: 409,
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
      detail: { receipt, receiptStatus: 'unavailable', session },
    });
    expect(error).toBeInstanceOf(ChatHttpError);
  });

  test.each([true, false])(
    'a retained-key conflict is a verified Station answer only with its marker (%s)',
    async (marked) => {
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>().mockResolvedValue(
          Response.json(
            {
              success: false,
              code: 'client_turn_in_flight',
              error: 'An earlier attempt holds the key.',
            },
            {
              status: 409,
              headers: marked
                ? { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE }
                : {},
            },
          ),
        ),
      );
      await expect(
        continueExecutionMessage('http://station.test', 'conv', {
          message: 'Keep the original message',
          clientTurnId: 'held-key',
        }),
      ).rejects.toMatchObject({
        code: 'client_turn_in_flight',
        status: 409,
        stationEnvelope: marked,
      });
    },
  );

  test('continues through the server-verified conversation binding', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            conversationId: 'conv/1',
            sessionId: 'conv/1',
            providerTurnId: 'provider-turn-continued',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await continueExecutionMessage('http://station.test', 'conv/1', {
      message: 'Continue safely',
      clientTurnId: 'turn-2',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://station.test/api/orchestration/chat/conv%2F1/continue',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          message: 'Continue safely',
          clientTurnId: 'turn-2',
        }),
      }),
    );
  });

  test.each(['start', 'continue'] as const)(
    '%s preserves detail-less indeterminacy and empty provider IDs as no-retry outcomes',
    async (kind) => {
      const invoke = () =>
        kind === 'start'
          ? sendExecutionMessage('http://station.test', {
              message: 'Do not accept an empty receipt',
              target: {
                environment: { kind: 'current' },
                agent: agentId('station'),
              },
            })
          : continueExecutionMessage('http://station.test', 'conv-1', {
              message: 'Do not accept an empty receipt',
            });
      for (const response of [
        {
          success: false,
          error: 'The foreground operation may already have started.',
          code: 'foreground_message_indeterminate',
          outcome: 'indeterminate',
        },
        {
          success: true,
          data: {
            conversationId: 'conv-1',
            sessionId: 'conv-1',
            providerTurnId: '',
          },
        },
      ]) {
        vi.stubGlobal(
          'fetch',
          vi.fn<typeof fetch>().mockResolvedValue(
            new Response(JSON.stringify(response), {
              status: response.success ? 200 : 409,
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
        );
        await expect(invoke()).rejects.toMatchObject({
          status: 409,
          code: 'foreground_message_indeterminate',
          outcome: 'indeterminate',
        });
      }
    },
  );
});
