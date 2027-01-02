import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  StationReadOnlyError,
  setClientCredentialResolver,
} from '../client/http';
import { sentTurnKey } from '../client/sent-turn-key';
import { isProvablyNotSent } from '../query-domains/chatRuntimeOrchestration';
import {
  buildConversationTurnPayload,
  CHAT_STREAM_STALL_TIMEOUT_MS,
  ChatHttpError,
  ChatStreamStallError,
  mapConversationMessages,
  streamConversationTurn,
} from '../query-domains/chatRuntimeStream';

describe('chatRuntimeStream', () => {
  it('keeps a keyed read-only refusal uncertain without issuing a request', async () => {
    setClientCredentialResolver(() => ({
      credential: 'sdk-read-only-fixture',
      origin: 'http://example.test',
      mutationAllowed: () => false,
    }));
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const error: unknown = await streamConversationTurn({
      agentSlug: 'default',
      content: 'hello',
      chatOptions: { clientTurnId: 'read-only-key' },
      onStreamEvent: (_data: unknown, state: unknown) => state,
      apiBase: 'http://example.test',
    }).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(StationReadOnlyError);
    expect(sentTurnKey(error)).toBe('read-only-key');
    expect(isProvablyNotSent(error)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not replace a sent key with an unsent key when native fetch reuses an abort reason', async () => {
    let markReceived: (() => void) | undefined;
    const received = new Promise<void>((resolve) => {
      markReceived = resolve;
    });
    const requests: unknown[] = [];
    const server = createServer((request) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        requests.push(JSON.parse(body));
        markReceived?.();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const controller = new AbortController();
    try {
      const address = server.address();
      if (!address || typeof address === 'string')
        throw Error('Loopback listener prerequisite');
      const input = {
        agentSlug: 'default',
        content: 'hello',
        signal: controller.signal,
        onStreamEvent: (_data: unknown, state: unknown) => state,
        apiBase: `http://127.0.0.1:${address.port}`,
      };
      const first = streamConversationTurn({
        ...input,
        chatOptions: { clientTurnId: 'sent-key' },
      }).catch((error: unknown) => error);
      await received;
      const reason = new Error('ECONNREFUSED from an unrelated operation');
      controller.abort(reason);
      const firstError = await first;
      expect(firstError).toBe(reason);
      expect(sentTurnKey(firstError)).toBe('sent-key');
      expect(isProvablyNotSent(firstError)).toBe(false);
      const secondError: unknown = await streamConversationTurn({
        ...input,
        chatOptions: { clientTurnId: 'unsent-key' },
      }).catch((error: unknown) => error);
      expect(secondError).toBe(reason);
      expect(requests).toMatchObject([
        { options: { clientTurnId: 'sent-key' } },
      ]);
      expect(sentTurnKey(firstError)).toBeUndefined();
      expect(isProvablyNotSent(firstError)).toBe(false);
    } finally {
      controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it.each([
    {
      keys: ['turn-a', 'turn-b', 'turn-a'],
      expected: ['turn-a', undefined, undefined],
    },
    { keys: ['turn-a', 'turn-a'], expected: ['turn-a', 'turn-a'] },
  ])(
    'does not assign another turn identity to a reused error for $keys',
    async ({ keys, expected }) => {
      const shared = Object.freeze(new TypeError('Shared transport failure'));
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async () => {
          throw shared;
        }),
      );
      const observed: (string | undefined)[] = [];
      for (const clientTurnId of keys) {
        const caught: unknown = await streamConversationTurn({
          agentSlug: 'default',
          content: 'hello',
          chatOptions: { clientTurnId },
          onStreamEvent: (_data: unknown, state: unknown) => state,
          apiBase: 'http://example.test',
        }).catch((error: unknown) => error);
        expect(caught).toBe(shared);
        observed.push(sentTurnKey(caught));
      }
      expect(observed).toEqual(expected);
    },
  );

  for (const error of [
    new TypeError('Response was lost'),
    new DOMException('Aborted', 'AbortError'),
    Object.freeze(new Error('Frozen transport error')),
  ])
    it(`retains the key through public entries without replacing or mutating a rejected ${error.name}`, async () => {
      const [sdk, client] = await Promise.all([
        import('../index'),
        import('../client'),
      ]);
      const requests: unknown[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          throw error;
        }),
      );
      const caught: unknown = await sdk
        .streamConversationTurn({
          agentSlug: 'default',
          content: 'hello',
          onStreamEvent: (_data: unknown, state: unknown) => state,
          apiBase: 'http://example.test',
        })
        .catch((error: unknown) => error);
      expect(caught).toBe(error);
      const key = sentTurnKey(caught);
      expect(key).toEqual(expect.any(String));
      expect(sdk.sentTurnKey(caught)).toBe(key);
      expect(client.sentTurnKey(caught)).toBe(key);
      expect(requests).toMatchObject([
        {
          input: [{ id: `msg-${key}` }],
          options: { clientTurnId: key },
        },
      ]);
    });

  it.each(['', '   ', 'x'.repeat(201), 42, null])(
    'refuses invalid supplied key %j before a request',
    async (clientTurnId) => {
      const fetch = vi.fn<typeof globalThis.fetch>();
      vi.stubGlobal('fetch', fetch);
      await expect(
        streamConversationTurn({
          agentSlug: 'default',
          content: 'hello',
          chatOptions: { clientTurnId },
          onStreamEvent: (_data: unknown, state: unknown) => state,
          apiBase: 'http://example.test',
        }),
      ).rejects.toBeInstanceOf(TypeError);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(['caller', 'upstream'])(
    'returns the same key when the %s aborts an active stream',
    async (source) => {
      const controller = new AbortController();
      let streamController:
        | ReadableStreamDefaultController<Uint8Array>
        | undefined;
      let signalParsed: (() => void) | undefined;
      const parsed = new Promise<void>((resolve) => {
        signalParsed = resolve;
      });
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          streamController = stream;
          stream.enqueue(new TextEncoder().encode('data: {"type":"text"}\n\n'));
        },
        cancel,
      });
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async () => new Response(body)),
      );
      const turn = streamConversationTurn({
        agentSlug: 'default',
        content: 'hello',
        chatOptions: { clientTurnId: 'aborted-turn' },
        signal: controller.signal,
        onStreamEvent: (_data: unknown, state: unknown) => {
          signalParsed?.();
          return state;
        },
        apiBase: 'http://example.test',
      });
      await parsed;
      if (source === 'caller') controller.abort();
      else
        streamController?.error(new DOMException('Body aborted', 'AbortError'));
      await expect(turn).resolves.toMatchObject({
        clientTurnId: 'aborted-turn',
      });
      expect(cancel).toHaveBeenCalledTimes(source === 'caller' ? 1 : 0);
    },
  );

  it.each(['callback failed', null, undefined, 42])(
    'preserves primitive callback throw %j without claiming it can carry a key',
    async (failure) => {
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(
          async () => new Response('data: {"type":"text"}\n\n'),
        ),
      );
      const caught: unknown = await streamConversationTurn({
        agentSlug: 'default',
        content: 'hello',
        chatOptions: { clientTurnId: 'primitive-error' },
        onStreamEvent: () => {
          throw failure;
        },
        apiBase: 'http://example.test',
      }).catch((error: unknown) => error);
      expect(caught).toBe(failure);
      expect(sentTurnKey(caught)).toBeUndefined();
    },
  );

  it.each(['{malformed}', 'ENOTFOUND', 'ECONNREFUSED'])(
    'does not call malformed response frame %s proof that the turn was never sent',
    async (frame) => {
      const fetch = vi.fn<typeof globalThis.fetch>(
        async () => new Response(`data: ${frame}\n\n`),
      );
      vi.stubGlobal('fetch', fetch);
      const error: unknown = await streamConversationTurn({
        agentSlug: 'default',
        content: 'hello',
        chatOptions: { clientTurnId: 'malformed-response' },
        onStreamEvent: (_data: unknown, state: unknown) => state,
        apiBase: 'http://example.test',
      }).catch((error: unknown) => error);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(SyntaxError);
      expect(sentTurnKey(error)).toBe('malformed-response');
      expect(isProvablyNotSent(error)).toBe(false);
    },
  );

  it('gives each unkeyed send a distinct key and the same key-derived message identity on the wire and result', async () => {
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return new Response(
          'data: {"type":"finish","finishReason":"stop"}\n\n',
        );
      }),
    );
    const input = {
      agentSlug: 'default',
      content: 'hello',
      onStreamEvent: (_data: unknown, state: unknown) => state,
      apiBase: 'http://example.test',
    };
    const first = await streamConversationTurn(input);
    const second = await streamConversationTurn(input);
    expect(first).toMatchObject({ clientTurnId: expect.any(String) });
    expect(second).toMatchObject({ clientTurnId: expect.any(String) });
    const firstKey = Reflect.get(first, 'clientTurnId');
    const secondKey = Reflect.get(second, 'clientTurnId');
    expect(firstKey).not.toBe(secondKey);
    expect(requests).toEqual(
      [firstKey, secondKey].map((key) => ({
        input: [
          {
            id: `msg-${key}`,
            role: 'user',
            parts: [{ type: 'text', text: 'hello' }],
          },
        ],
        options: { clientTurnId: key },
      })),
    );
  });

  it('reuses a supplied key and identical attachment message bytes when the caller explicitly retries later', async () => {
    const requests: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return new Response(
          'data: {"type":"finish","finishReason":"stop"}\n\n',
        );
      }),
    );
    const now = vi.spyOn(Date, 'now').mockReturnValue(42);
    const input = {
      agentSlug: 'default',
      content: 'review',
      conversationId: 'conversation-1',
      attachments: [{ data: 'data:image/png;base64,abc', type: 'image/png' }],
      chatOptions: { clientTurnId: 'retry-key', temperature: 0.2 },
      onStreamEvent: (_data: unknown, state: unknown) => state,
      apiBase: 'http://example.test',
    };
    const first = await streamConversationTurn(input);
    now.mockReturnValue(99);
    const retried = await streamConversationTurn(input);
    const expected = {
      input: [
        {
          id: 'msg-retry-key',
          role: 'user',
          parts: [
            { type: 'text', text: 'review' },
            {
              type: 'file',
              url: 'data:image/png;base64,abc',
              mediaType: 'image/png',
            },
          ],
        },
      ],
      options: {
        clientTurnId: 'retry-key',
        temperature: 0.2,
        conversationId: 'conversation-1',
      },
    };
    expect(requests).toEqual([expected, expected]);
    expect(first).toMatchObject({ clientTurnId: 'retry-key' });
    expect(retried).toMatchObject({ clientTurnId: 'retry-key' });
  });

  it('preserves canonical and compatibility purpose fields from history', () => {
    const [message] = mapConversationMessages([
      {
        role: 'assistant',
        parts: [
          {
            type: 'tool-read_file',
            toolCallId: 'purpose-call',
            purpose: 'Inspect docs',
            toolPurpose: 'Legacy inspect docs',
          },
        ],
      },
    ]);
    expect(message.contentParts?.[0]).toMatchObject({
      purpose: 'Inspect docs',
      toolPurpose: 'Legacy inspect docs',
    });
  });

  it('maps conversation messages with tool metadata fallbacks', () => {
    const messages = mapConversationMessages(
      [
        {
          role: 'assistant',
          parts: [
            { type: 'text', text: 'Hello' },
            { type: 'reasoning', text: 'Thinking' },
            { type: 'file', url: 'file://image', mediaType: 'image/png' },
            { type: 'tool-search', content: 'ran search' },
          ],
          metadata: { timestamp: '2026-01-01T00:00:00Z', traceId: 'trace-1' },
        },
      ],
      {
        search: {
          server: 'builtin',
          toolName: 'Search',
          originalName: 'search',
        },
      },
    );

    expect(messages).toEqual([
      {
        role: 'assistant',
        content: 'Hello\nThinking\nran search',
        timestamp: '2026-01-01T00:00:00Z',
        traceId: 'trace-1',
        contentParts: [
          { type: 'text', content: 'Hello' },
          { type: 'reasoning', content: 'Thinking' },
          {
            type: 'file',
            url: 'file://image',
            mediaType: 'image/png',
            name: 'Image',
          },
          {
            type: 'tool-search',
            content: 'ran search',
            server: 'builtin',
            toolName: 'Search',
            originalName: 'search',
          },
        ],
      },
    ]);
  });

  it('reconstructs a ui-block part from a persisted render_component output', () => {
    const messages = mapConversationMessages([
      {
        role: 'assistant',
        parts: [
          {
            type: 'tool-render_component',
            toolCallId: 'call_1',
            output: {
              type: 'json',
              value: {
                uiBlock: {
                  type: 'form',
                  title: 'Approve',
                  submitLabel: 'Submit',
                  fields: [
                    {
                      name: 'reviewer',
                      label: 'Reviewer',
                      type: 'text',
                      required: true,
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ]);

    const parts = messages[0].contentParts ?? [];
    // The tool part is preserved AND a ui-block part is derived after it,
    // so a persisted render_component form renders on reload, not just live.
    expect(parts.map((p) => p.type)).toEqual([
      'tool-render_component',
      'ui-block',
    ]);
    const block = parts.find((p) => p.type === 'ui-block');
    expect(block?.toolCallId).toBe('call_1');
    expect(block?.uiBlock).toMatchObject({
      type: 'form',
      title: 'Approve',
      fields: [{ name: 'reviewer' }],
    });
  });

  // station#1399 fix round, M4 (independent review): a part PERSISTED
  // directly as `type: 'ui-block'` (the memory/FileMemory conversation
  // store's own write shape, not a `tool-*` output reconstruction) used to
  // return VERBATIM — carrying whatever provenance was stored, unsanitized.
  it('re-sanitizes a directly-persisted ui-block part rather than returning it verbatim', () => {
    const messages = mapConversationMessages([
      {
        role: 'assistant',
        parts: [
          {
            type: 'ui-block',
            toolCallId: 'call_2',
            uiBlock: {
              type: 'table',
              columns: ['Metric', 'Value'],
              rows: [['Coverage', 98]],
              // A forged claim with no matching sources — exactly what a
              // pre-fix reader would have passed straight through.
              attestationState: 'attested',
              provenanceDigest: 'not-a-real-digest',
            },
          },
        ],
      },
    ]);

    const parts = messages[0].contentParts ?? [];
    const block = parts.find((p) => p.type === 'ui-block');
    expect(block?.uiBlock?.attestationState).toBe('unattested');
    expect(block?.uiBlock?.provenanceDigest).toBeUndefined();
  });

  // station#1399 fix round 2, B2 (independent review): this proves
  // `resanitizeUIBlockProvenance`'s DESIGNED mirror behavior, not that a
  // forged tuple can't reach the client — a well-shaped forged tuple
  // (mutually-consistent derivedFrom/digest/attested) is indistinguishable
  // from a genuinely server-sanitized one at this layer BY DESIGN; this
  // module trusts server-sanitized input rather than re-verifying it,
  // because it cannot recompute a digest itself (no `node:crypto` in the
  // browser). The primary control against a forged tuple in the FileMemory
  // store is server-side (`sanitizeConversationMessagesUIBlockProvenance`,
  // `src-server/runtime/conversation/ui-block-provenance.ts`'s serve-time
  // seam) — proven not to survive serving in that file's own test suite.
  it('mirrors (trusts by design) a directly-persisted ui-block part whose attestation is server-sanitized-shaped', () => {
    const messages = mapConversationMessages([
      {
        role: 'assistant',
        parts: [
          {
            type: 'ui-block',
            toolCallId: 'call_3',
            uiBlock: {
              type: 'table',
              columns: ['Metric', 'Value'],
              rows: [['Coverage', 98]],
              derivedFrom: [{ kind: 'toolCallId', toolCallId: 'call_1' }],
              provenanceDigest: 'b'.repeat(64),
              attestationState: 'attested',
            },
          },
        ],
      },
    ]);

    const parts = messages[0].contentParts ?? [];
    const block = parts.find((p) => p.type === 'ui-block');
    expect(block?.uiBlock?.attestationState).toBe('attested');
    expect(block?.uiBlock?.provenanceDigest).toBe('b'.repeat(64));
  });

  it('builds attachment-backed chat payloads', () => {
    vi.spyOn(Date, 'now').mockReturnValue(42);

    expect(
      buildConversationTurnPayload({
        conversationId: 'conv-1',
        content: 'Review this',
        title: 'My Chat',
        model: 'test-model',
        projectSlug: 'project-a',
        attachments: [{ data: 'data:image/png;base64,abc', type: 'image/png' }],
      }),
    ).toEqual({
      input: [
        {
          id: 'msg-42',
          role: 'user',
          parts: [
            { type: 'text', text: 'Review this' },
            {
              type: 'file',
              url: 'data:image/png;base64,abc',
              mediaType: 'image/png',
            },
          ],
        },
      ],
      options: {
        conversationId: 'conv-1',
        title: 'My Chat',
        model: 'test-model',
      },
      projectSlug: 'project-a',
    });
  });

  it('carries ambient context out-of-band and omits it when absent (#685)', () => {
    const withContext = buildConversationTurnPayload({
      content: 'what time is it?',
      ambientContext: '[Timezone: America/Denver]',
    });
    // The typed content is the input; the context rides a separate field the
    // server composes into the model-facing input only.
    expect(withContext.input).toBe('what time is it?');
    expect(withContext.ambientContext).toBe('[Timezone: America/Denver]');

    expect(
      buildConversationTurnPayload({ content: 'hello' }),
    ).not.toHaveProperty('ambientContext');
  });

  it('delivers fragmented chat events in order and ignores an unfinished line at EOF', async () => {
    const encoder = new TextEncoder();
    const output = `${'log entry\n'.repeat(250)}🙂`;
    const tool = { type: 'tool-result', toolCallId: 'call-1', output };
    const finish = { type: 'finish', finishReason: 'stop' };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"type":"conversation-started","conversationId":"conv-1","title":"Hello"}\n\nda',
          ),
        );
        for (const byte of encoder.encode(`ta: ${JSON.stringify(tool)}\r`)) {
          controller.enqueue(Uint8Array.of(byte));
        }
        controller.enqueue(
          encoder.encode(
            `\n\r\n:ping\n\ndata: ${JSON.stringify(finish)}\n\ndata: {"type":"unfinished"}`,
          ),
        );
        controller.close();
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body)),
    );
    const onConversationStarted = vi.fn();
    const events: unknown[] = [];

    const result = await streamConversationTurn({
      agentSlug: 'default',
      content: 'hello',
      onConversationStarted,
      onStreamEvent(event, state) {
        events.push(event);
        return state;
      },
      apiBase: 'http://example.test',
    });

    expect(result).toMatchObject({
      conversationId: 'conv-1',
      finishReason: 'stop',
    });
    expect(events).toEqual([tool, finish]);
    expect(onConversationStarted).toHaveBeenCalledWith('conv-1', 'Hello');
  });

  afterEach(() => {
    setClientCredentialResolver();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('surfaces the server-reported error message on a non-ok JSON response instead of discarding it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({
          success: false,
          error:
            'AccessDeniedException: User is not authorized to invoke bedrock:InvokeModel',
        }),
      })) as any,
    );

    const turn = streamConversationTurn({
      agentSlug: 'default',
      content: 'hello',
      onStreamEvent: vi.fn(),
      apiBase: 'http://example.test',
    });
    // Callers branch on the class, not only on the carried fields.
    await expect(turn).rejects.toBeInstanceOf(ChatHttpError);
    await expect(turn).rejects.toMatchObject({
      status: 500,
      serverMessage:
        'AccessDeniedException: User is not authorized to invoke bedrock:InvokeModel',
      message:
        'AccessDeniedException: User is not authorized to invoke bedrock:InvokeModel',
    });
  });

  // #3581: a retried keyed turn that may already have reached the agent.
  it('surfaces a /chat may-have-started refusal as a typed indeterminate outcome, distinct from a generic error', async () => {
    const answer = (body: Record<string, unknown>) =>
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => body,
      })) as any;
    vi.stubGlobal(
      'fetch',
      answer({
        success: false,
        error:
          'Foreground Agent message may have started. Do not retry automatically.',
        code: 'foreground_message_indeterminate',
        outcome: 'indeterminate',
      }),
    );
    const turn = streamConversationTurn({
      agentSlug: 'default',
      content: 'hello',
      chatOptions: { clientTurnId: 'turn-3581' },
      onStreamEvent: vi.fn(),
      apiBase: 'http://example.test',
    });
    await expect(turn).rejects.toBeInstanceOf(ChatHttpError);
    await expect(turn).rejects.toMatchObject({
      status: 409,
      code: 'foreground_message_indeterminate',
      outcome: 'indeterminate',
    });
    const error: unknown = await turn.catch((error: unknown) => error);
    expect(sentTurnKey(error)).toBe('turn-3581');

    // A refusal under another code is an ordinary error with no outcome.
    vi.stubGlobal(
      'fetch',
      answer({ success: false, error: 'Agent busy', code: 'agent_busy' }),
    );
    const refused = await streamConversationTurn({
      agentSlug: 'default',
      content: 'hello',
      onStreamEvent: vi.fn(),
      apiBase: 'http://example.test',
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ChatHttpError);
    // #3606 review F3: `outcome` is a declared member of ChatHttpError.
    const outcome: 'indeterminate' | undefined = (refused as ChatHttpError)
      .outcome;
    expect(outcome).toBeUndefined();
  });

  it('falls back to a generic HTTP status message when the error body is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 502,
        json: async () => {
          throw new Error('Unexpected token < in JSON');
        },
      })) as any,
    );

    await expect(
      streamConversationTurn({
        agentSlug: 'default',
        content: 'hello',
        onStreamEvent: vi.fn(),
        apiBase: 'http://example.test',
      }),
    ).rejects.toMatchObject({
      status: 502,
      serverMessage: undefined,
      message: 'HTTP 502',
    });
  });

  it('keeps a refusal’s details, so the composer renders its structure (#1796)', async () => {
    const details = {
      requested: 'never',
      requester: { kind: 'device', deviceId: 'e6f3f571', deviceName: 'Pixel' },
      station: { environmentId: 'env-1' },
      grant: null,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({
          success: false,
          error: 'Full access was not granted to device e6f3f571.',
          code: 'approval-full-access-not-granted',
          details,
        }),
      })) as any,
    );

    await expect(
      streamConversationTurn({
        agentSlug: 'default',
        content: 'hello',
        onStreamEvent: vi.fn(),
        apiBase: 'http://example.test',
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'approval-full-access-not-granted',
      serverMessage: 'Full access was not granted to device e6f3f571.',
      stationEnvelope: true,
      details,
    });
  });
});

describe('chatRuntimeStream — stall watchdog (station#1207)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('rejects with ChatStreamStallError when the stream goes completely silent for the timeout — no bytes at all, not just no parsed event', async () => {
    vi.useFakeTimers();

    // A stream that never enqueues anything and never closes: real-world
    // shape of a server that crashed mid-turn or a connection that dropped
    // with no error event — `reader.read()` just never resolves on its own.
    const body = new ReadableStream<Uint8Array>({
      start() {
        // deliberately never enqueue or close
      },
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body })) as any);

    const onStreamEvent = vi.fn();
    const resultPromise = streamConversationTurn({
      agentSlug: 'default',
      content: 'hello',
      onStreamEvent,
      apiBase: 'http://example.test',
    });
    // Swallow the rejection on this handle immediately so an unawaited
    // rejected promise never reports as an unhandled rejection while the
    // assertion below is what actually awaits/verifies it.
    resultPromise.catch(() => {});

    await vi.advanceTimersByTimeAsync(CHAT_STREAM_STALL_TIMEOUT_MS);

    await expect(resultPromise).rejects.toBeInstanceOf(ChatStreamStallError);
    await expect(resultPromise).rejects.toMatchObject({
      name: 'ChatStreamStallError',
    });
    const error: unknown = await resultPromise.catch((error: unknown) => error);
    expect(sentTurnKey(error)).toEqual(expect.any(String));
    expect(onStreamEvent).not.toHaveBeenCalled();
  });

  it('stays alive through keepalive-only silence during a long tool call, then interrupts once the keepalives themselves stop (review round 1: models the REAL /chat scenario, not synthetic waiting frames)', async () => {
    vi.useFakeTimers();

    // The real Vercel AI SDK shape a `delegateTask` sub-agent or a slow
    // MCP/shell tool produces: a `tool-call` chunk, then nothing from the
    // model at all until `tool-result` — no progress frame of any kind.
    // The real `/chat` route never emits a synthetic `waiting` event (that
    // type is ACP-adapter-only, a different subsystem); what it actually
    // emits during this silence is a bare SSE comment keepalive
    // (`:ping\n\n`, `startSSEKeepalive` in `stream-orchestrator.ts`).
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const encoder = new TextEncoder();

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, body })) as any);

    const onStreamEvent = vi.fn(() => ({
      currentTextChunk: '',
      contentParts: [],
      pendingApprovals: new Map(),
      reasoningChunks: [],
      currentReasoningChunk: undefined,
    }));

    const resultPromise = streamConversationTurn({
      agentSlug: 'default',
      content: 'delegate this to a sub-agent',
      onStreamEvent,
      apiBase: 'http://example.test',
    });
    resultPromise.catch(() => {});

    // Let the request/first read() actually start before the clock moves.
    await vi.advanceTimersByTimeAsync(0);

    controller.enqueue(
      encoder.encode(
        'data: {"type":"tool-call","toolCallId":"call-1","toolName":"delegateTask"}\n\n',
      ),
    );
    await vi.advanceTimersByTimeAsync(0);

    // Phase 1 (alive): three rounds, each just under the stall timeout,
    // each followed by ONLY a keepalive comment — never a `data:` line.
    // Total elapsed silence across the three rounds is 3x the timeout, but
    // no single gap between received bytes ever reaches it, so the
    // watchdog must never trip while keepalives are still arriving.
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(CHAT_STREAM_STALL_TIMEOUT_MS - 1);
      controller.enqueue(encoder.encode(':ping\n\n'));
      await vi.advanceTimersByTimeAsync(0);
    }

    // Proof that the parser genuinely ignores the keepalive rather than the
    // watchdog just happening not to fire: only the one real `tool-call`
    // event has reached `onStreamEvent` so far, despite 3x the timeout's
    // worth of elapsed time.
    expect(onStreamEvent).toHaveBeenCalledTimes(1);

    // Phase 2 (dead): the connection now actually dies — no more
    // keepalives, no more content, nothing ever arrives again. This MUST
    // still trip the watchdog once the same timeout elapses from the last
    // keepalive.
    await vi.advanceTimersByTimeAsync(CHAT_STREAM_STALL_TIMEOUT_MS);

    await expect(resultPromise).rejects.toBeInstanceOf(ChatStreamStallError);
    // The stall itself never reaches onStreamEvent either — still just the
    // one real tool-call event from phase 1.
    expect(onStreamEvent).toHaveBeenCalledTimes(1);
  });
});
