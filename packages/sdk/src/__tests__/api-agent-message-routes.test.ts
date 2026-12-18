import { STATION_PLUGIN_HEADER } from '@kontourai/station-contracts/http';
import { FOREGROUND_MESSAGE_INDETERMINATE_CODE } from '@kontourai/station-contracts/orchestration';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  NativeInvocationIndeterminateError,
  StreamMessageError,
  type StreamMessageResult,
  sendMessage,
  streamMessage,
} from '../api-agent-runtime';
import { _setApiBase } from '../api-core';
import { StationHttpError } from '../client/api-error-message';

const API_BASE = 'https://station.example.test';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** An SSE body delivered in exactly these byte chunks. */
function sseResponse(
  chunks: string[],
  headers: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', ...headers },
    },
  );
}

const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

function stubFetch(...responses: Array<Response | Error>) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** The one request the helper sent: URL, method, headers and parsed body. */
function sentRequest(fetchMock: ReturnType<typeof stubFetch>) {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  return {
    url: String(url),
    method: init?.method,
    headers: init?.headers as Record<string, string>,
    body: JSON.parse(String(init?.body)) as unknown,
  };
}

beforeEach(() => {
  _setApiBase(API_BASE);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sendMessage posts to Station’s /agents/:slug/invoke', () => {
  test('sends the input and model, and returns the reply text and run id', async () => {
    const fetchMock = stubFetch(
      jsonResponse({
        success: true,
        response: 'Hello from agent',
        usage: { totalTokens: 30 },
        runId: 'invoke:run-1',
      }),
    );

    await expect(
      sendMessage('my-agent', 'Hello', { model: 'fixture-model' }),
    ).resolves.toEqual({ text: 'Hello from agent', runId: 'invoke:run-1' });

    const request = sentRequest(fetchMock);
    expect(request.url).toBe(`${API_BASE}/agents/my-agent/invoke`);
    expect(request.method).toBe('POST');
    expect(request.headers).toMatchObject({
      'Content-Type': 'application/json',
      [STATION_PLUGIN_HEADER]: '',
    });
    // The route's schema reads `input` and a top-level `model`; nothing else.
    expect(request.body).toEqual({ input: 'Hello', model: 'fixture-model' });
  });

  test('sends only the input without a model, and an older server may omit the run id', async () => {
    const fetchMock = stubFetch(
      jsonResponse({ success: true, response: 'Hi' }),
    );

    await expect(sendMessage('assistant', 'Hello')).resolves.toEqual({
      text: 'Hi',
    });
    expect(sentRequest(fetchMock).body).toEqual({ input: 'Hello' });
  });

  test('a refused request is an ordinary error with the route’s message', async () => {
    stubFetch(jsonResponse({ success: false, error: 'Agent not found' }, 404));

    const error: unknown = await sendMessage('missing', 'Hello').catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NativeInvocationIndeterminateError);
    expect((error as Error).message).toBe('Agent not found');
  });

  test('an indeterminate invocation keeps its run id and is not retryable', async () => {
    stubFetch(
      jsonResponse(
        {
          success: false,
          code: 'native_invocation_indeterminate',
          outcome: 'indeterminate',
          runId: 'invoke:run-2',
          error:
            'The provider invocation may have started. Observe the run before retrying.',
        },
        409,
      ),
    );

    await expect(sendMessage('assistant', 'Hello')).rejects.toMatchObject({
      name: 'NativeInvocationIndeterminateError',
      runId: 'invoke:run-2',
      retryable: false,
    });
  });

  test('a success envelope without reply text is refused as an invalid response', async () => {
    stubFetch(jsonResponse({ success: true, response: { not: 'text' } }));

    const error: unknown = await sendMessage('assistant', 'Hello').catch(
      (caught: unknown) => caught,
    );
    expect(error).not.toBeInstanceOf(NativeInvocationIndeterminateError);
    expect((error as Error).message).toBe(
      'Failed to send message: invalid response',
    );
  });

  test('a lost response after the request was sent is indeterminate', async () => {
    stubFetch(new TypeError('network down'));

    await expect(sendMessage('assistant', 'Hello')).rejects.toBeInstanceOf(
      NativeInvocationIndeterminateError,
    );
  });
});

describe('streamMessage posts to Station’s /api/agents/:slug/chat', () => {
  test('sends the chat request and reads text deltas split across chunks', async () => {
    const fetchMock = stubFetch(
      sseResponse(
        [
          ': turn-key\n\n',
          frame({
            type: 'conversation-started',
            conversationId: 'conv-1',
            title: 'New Conversation',
          }),
          frame({ type: 'start-step' }),
          // One frame split mid-JSON across two transport chunks.
          `${frame({ type: 'text-delta', id: 't1', text: 'Hel' }).slice(0, 20)}`,
          `${frame({ type: 'text-delta', id: 't1', text: 'Hel' }).slice(20)}`,
          ':ping\n\n',
          frame({ type: 'text-delta', id: 't1', text: 'lo' }),
          frame({ type: 'finish', finishReason: 'stop' }),
          'data: [DONE]\n\n',
        ],
        { 'X-Station-Client-Turn-Id': 'turn-1' },
      ),
    );
    const chunks: string[] = [];
    const completed: StreamMessageResult[] = [];
    const onError = vi.fn();

    const result = await streamMessage('my-agent', 'Hello', {
      model: 'fixture-model',
      conversationId: 'conv-1',
      userId: 'person-1',
      onChunk: (text) => chunks.push(text),
      onComplete: (value) => completed.push(value),
      onError,
    });

    const expected = {
      text: 'Hello',
      conversationId: 'conv-1',
      clientTurnId: 'turn-1',
      finishReason: 'stop',
    };
    expect(result).toEqual(expected);
    expect(chunks).toEqual(['Hel', 'lo']);
    expect(completed).toEqual([expected]);
    expect(onError).not.toHaveBeenCalled();

    const request = sentRequest(fetchMock);
    expect(request.url).toBe(`${API_BASE}/api/agents/my-agent/chat`);
    expect(request.method).toBe('POST');
    expect(request.headers).toMatchObject({
      'Content-Type': 'application/json',
      [STATION_PLUGIN_HEADER]: '',
    });
    expect(request.body).toEqual({
      input: 'Hello',
      options: {
        userId: 'person-1',
        conversationId: 'conv-1',
        model: 'fixture-model',
      },
    });
  });

  test('a new conversation takes its id from the stream', async () => {
    const fetchMock = stubFetch(
      sseResponse([
        frame({ type: 'conversation-started', conversationId: 'conv-new' }),
        frame({ type: 'text-delta', id: 't1', text: 'Hi' }),
        'data: [DONE]\n\n',
      ]),
    );

    await expect(streamMessage('assistant', 'Hello')).resolves.toEqual({
      text: 'Hi',
      conversationId: 'conv-new',
    });
    expect(sentRequest(fetchMock).body).toEqual({
      input: 'Hello',
      options: {},
    });
  });

  test('attachments become file parts of one user message', async () => {
    const fetchMock = stubFetch(sseResponse(['data: [DONE]\n\n']));

    await streamMessage('assistant', 'Describe this', {
      attachments: [{ data: 'data:image/png;base64,AAAA', type: 'image/png' }],
    });

    expect(sentRequest(fetchMock).body).toEqual({
      input: [
        {
          id: expect.stringMatching(/^msg-/),
          role: 'user',
          parts: [
            { type: 'text', text: 'Describe this' },
            {
              type: 'file',
              url: 'data:image/png;base64,AAAA',
              mediaType: 'image/png',
            },
          ],
        },
      ],
      options: {},
    });
  });

  test('a refused request rejects with the route’s StationHttpError and reports it once', async () => {
    stubFetch(
      jsonResponse(
        { success: false, error: "Agent 'x' is not currently launchable" },
        409,
      ),
    );
    const onError = vi.fn();
    const onComplete = vi.fn();

    const error: unknown = await streamMessage('x', 'Hello', {
      onError,
      onComplete,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StationHttpError);
    expect(error).toMatchObject({
      status: 409,
      message: "Agent 'x' is not currently launchable",
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(error);
    expect(onComplete).not.toHaveBeenCalled();
  });

  test('a refused keyed turn the agent may already have run is marked indeterminate', async () => {
    stubFetch(
      jsonResponse(
        {
          success: false,
          error: 'The turn may already have run',
          code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
          outcome: 'indeterminate',
          details: { clientTurnId: 'turn-1' },
        },
        409,
      ),
    );

    const error: unknown = await streamMessage('x', 'Hello').catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(StationHttpError);
    expect(error).toMatchObject({
      status: 409,
      code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
      outcome: 'indeterminate',
      details: { clientTurnId: 'turn-1' },
    });
  });

  test('a refusal without the indeterminate marker carries no outcome', async () => {
    stubFetch(
      jsonResponse(
        {
          success: false,
          error: 'nope',
          code: FOREGROUND_MESSAGE_INDETERMINATE_CODE,
        },
        409,
      ),
    );

    const error: unknown = await streamMessage('x', 'Hello').catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(StationHttpError);
    expect((error as { outcome?: unknown }).outcome).toBeUndefined();
  });

  test('an error frame fails the call after the text that arrived before it', async () => {
    stubFetch(
      sseResponse([
        frame({ type: 'text-delta', id: 't1', text: 'Partial' }),
        frame({
          type: 'error',
          errorText: 'The model provider refused the request.',
          statusCode: 429,
        }),
        'data: [DONE]\n\n',
      ]),
    );
    const chunks: string[] = [];
    const onError = vi.fn();
    const onComplete = vi.fn();

    const error: unknown = await streamMessage('assistant', 'Hello', {
      onChunk: (text) => chunks.push(text),
      onError,
      onComplete,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StreamMessageError);
    expect(error).toMatchObject({
      message: 'The model provider refused the request.',
      statusCode: 429,
    });
    expect(chunks).toEqual(['Partial']);
    expect(onError).toHaveBeenCalledWith(error);
    expect(onComplete).not.toHaveBeenCalled();
  });

  test('a body that ends before [DONE] is not a completed turn', async () => {
    stubFetch(
      sseResponse([frame({ type: 'text-delta', id: 't1', text: 'Cut' })]),
    );
    const onComplete = vi.fn();

    await expect(
      streamMessage('assistant', 'Hello', { onComplete }),
    ).rejects.toThrow(
      'The message stream ended before Station finished the turn.',
    );
    expect(onComplete).not.toHaveBeenCalled();
  });

  test('an error frame is the failure reported even when [DONE] never follows', async () => {
    stubFetch(
      sseResponse([
        frame({ type: 'error', errorText: 'Turn failed.', code: 'X_CODE' }),
      ]),
    );

    await expect(streamMessage('assistant', 'Hello')).rejects.toMatchObject({
      name: 'StreamMessageError',
      message: 'Turn failed.',
      code: 'X_CODE',
    });
  });

  test('a malformed frame fails the call', async () => {
    stubFetch(sseResponse(['data: {not json\n\n', 'data: [DONE]\n\n']));

    await expect(streamMessage('assistant', 'Hello')).rejects.toBeInstanceOf(
      StreamMessageError,
    );
  });
});
