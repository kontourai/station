import { afterEach, expect, test, vi } from 'vitest';
import * as factory from '../framework-model-factory.js';
import {
  generateSharedOllamaText,
  installedSharedOllamaModels,
  type SharedOllamaInput,
} from '../shared-ollama.js';

const createModel = factory.createSharedOllamaModel;
const endpoint = 'http://localhost:11434/v1/chat/completions';
const refused = 'Shared model request unavailable.';
function input() {
  return {
    modelId: 'writer:local',
    instructions: 'Answer only about this project.\nKeep the accents 🪶.',
    messages: [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Published answer' },
      { role: 'user', content: 'Summarize the Brief.' },
    ],
    signal: new AbortController().signal,
    current: () => true,
  } satisfies SharedOllamaInput;
}

function reply(content = 'A short summary.') {
  return {
    model: 'writer:local',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
  };
}

function transport(respond: () => Response = () => Response.json(reply())) {
  const send = vi.fn<typeof fetch>(async () => respond());
  vi.stubGlobal('fetch', send);
  return send;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('the installed SDK sends only the chosen model, exact Agent instructions and approved history', async () => {
  const send = transport();
  const request = input();
  await expect(generateSharedOllamaText(request)).resolves.toBe(
    'A short summary.',
  );
  expect(send).toHaveBeenCalledOnce();
  const [url, init] = send.mock.calls[0]!;
  expect(url).toBe(endpoint);
  expect(init).toEqual({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    signal: request.signal,
    body: JSON.stringify({
      model: request.modelId,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: request.instructions },
        ...request.messages,
      ],
    }),
  });
});

test.each(['withdrawn', 'aborted', 'altered'] as const)(
  'an admission %s while the SDK awaits model metadata sends nothing',
  async (change) => {
    const send = transport();
    let started!: () => void;
    let resume!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const release = new Promise<void>((resolve) => {
      resume = resolve;
    });
    vi.spyOn(factory, 'createSharedOllamaModel').mockImplementationOnce(
      (modelId, guarded) => {
        const model = createModel(modelId, guarded);
        Object.defineProperty(model, 'supportedUrls', {
          get() {
            started();
            return release.then(() => ({}));
          },
        });
        return model;
      },
    );
    const controller = new AbortController();
    let allowed = true;
    const request = {
      ...input(),
      signal: controller.signal,
      current: () => allowed,
    };
    const pending = generateSharedOllamaText(request);
    await entered;
    if (change === 'withdrawn') allowed = false;
    if (change === 'aborted') controller.abort();
    if (change === 'altered') request.messages[1]!.content = 'Unpublished tail';
    resume();
    await expect(pending).rejects.toThrow(refused);
    expect(send).not.toHaveBeenCalled();
  },
);

test.each([
  'endpoint',
  'method',
  'model',
  'instructions',
  'history',
  'options',
  'credentials',
  'cookie',
  'signal',
] as const)(
  'substitution of %s in the prepared SDK request cannot reach HTTP',
  async (change) => {
    const send = transport();
    const prepared = vi.fn();
    vi.spyOn(factory, 'createSharedOllamaModel').mockImplementationOnce(
      (id, guarded) =>
        createModel(id, async (url, init) => {
          prepared();
          const body = JSON.parse(String(init!.body));
          const headers = new Headers(init!.headers);
          const next = { ...init, headers };
          if (change === 'endpoint')
            url = 'http://localhost:11435/v1/chat/completions';
          if (change === 'method') next.method = 'GET';
          if (change === 'model') body.model = 'another-model';
          if (change === 'instructions')
            body.messages[0].content = 'Unapproved instructions';
          if (change === 'history')
            body.messages[2].content = 'Unpublished tail';
          if (change === 'options') body.tools = [{ type: 'function' }];
          if (change === 'credentials')
            headers.set('authorization', 'Bearer personal');
          if (change === 'cookie') headers.set('cookie', 'session=private');
          if (change === 'signal') next.signal = new AbortController().signal;
          return guarded(url, { ...next, body: JSON.stringify(body) });
        }),
    );
    await expect(generateSharedOllamaText(input())).rejects.toThrow(refused);
    expect(prepared).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  },
);

test.each([307, 429, 503])(
  'HTTP %s causes exactly one SDK attempt and no second destination',
  async (status) => {
    const send = transport(
      () =>
        new Response('provider detail', {
          status,
          headers: { location: 'https://elsewhere.invalid/' },
        }),
    );
    const prepared = vi.fn();
    vi.spyOn(factory, 'createSharedOllamaModel').mockImplementationOnce(
      (id, guarded) =>
        createModel(id, (url, init) => {
          prepared();
          return guarded(url, init);
        }),
    );
    await expect(generateSharedOllamaText(input())).rejects.toThrow(refused);
    expect(prepared).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      endpoint,
      expect.objectContaining({ redirect: 'error' }),
    );
  },
);

test('the SDK cannot reuse one invocation to send a second request', async () => {
  const send = transport();
  let repeat!: () => Promise<Response>;
  vi.spyOn(factory, 'createSharedOllamaModel').mockImplementationOnce(
    (id, guarded) =>
      createModel(id, (url, init) => {
        repeat = () => guarded(url, init);
        return repeat();
      }),
  );
  await expect(generateSharedOllamaText(input())).resolves.toBe(
    'A short summary.',
  );
  await expect(repeat()).rejects.toThrow(refused);
  expect(send).toHaveBeenCalledOnce();
});

test('revocation before delivery withholds the generated text', async () => {
  let allowed = true;
  const send = transport(() => {
    allowed = false;
    return Response.json(reply());
  });
  await expect(
    generateSharedOllamaText({ ...input(), current: () => allowed }),
  ).rejects.toThrow(refused);
  expect(send).toHaveBeenCalledOnce();
});

test('oversize or unapproved input never silently drops history', async () => {
  const send = transport();
  const user = { role: 'user', content: 'question' } as const;
  for (const extra of [
    { modelId: 'writer:cloud' },
    { instructions: '🌐'.repeat(8193) },
    { messages: Array(129).fill(user) },
    { messages: [{ ...user, content: '🌐'.repeat(24576) }, user] },
    { messages: [{ ...user, content: '\x00'.repeat(40000) }] },
    { messages: [{ ...user, attachments: ['private'] }] },
    { tools: ['personal'] },
  ])
    await expect(
      generateSharedOllamaText({ ...input(), ...extra }),
    ).rejects.toThrow(refused);
  expect(send).not.toHaveBeenCalled();
});

test('a local thinking model exposes only its final text to the SDK', async () => {
  const response = reply();
  const choice = response.choices[0]!;
  const message = { ...choice.message, reasoning: 'private trace' };
  const send = transport(() =>
    Response.json({ ...response, choices: [{ ...choice, message }] }),
  );
  let delivered: unknown;
  vi.spyOn(factory, 'createSharedOllamaModel').mockImplementationOnce(
    (id, guarded) =>
      createModel(id, async (url, init) => {
        const result = await guarded(url, init);
        delivered = await result.clone().json();
        return result;
      }),
  );
  await expect(generateSharedOllamaText(input())).resolves.toBe(
    choice.message.content,
  );
  expect(delivered).toEqual(response);
  expect(send).toHaveBeenCalledOnce();
});

test('only a bounded, completed text response from the approved model may be returned', async () => {
  const choice = reply().choices[0]!;
  const send = transport();
  for (const body of [
    { ...reply(), model: 'other' },
    { ...reply(), choices: [{ ...choice, finish_reason: 'length' }] },
    {
      ...reply(),
      choices: [{ ...choice, message: { ...choice.message, tool_calls: [] } }],
    },
    { ...reply(), choices: [choice, choice] },
    reply('🌐'.repeat(4097)),
    { ...reply(), extra: 'x'.repeat(128 * 1024) },
  ]) {
    send.mockResolvedValueOnce(Response.json(body));
    await expect(generateSharedOllamaText(input())).rejects.toThrow(refused);
  }
  expect(send).toHaveBeenCalledTimes(6);
});

test('a provider changed during SDK preparation cannot reach HTTP', async () => {
  const send = transport();
  const prepared = vi.fn();
  vi.spyOn(factory, 'createSharedOllamaModel').mockImplementationOnce(
    (id, guarded) => {
      const model = createModel(id, guarded);
      Object.defineProperty(model, 'supportedUrls', {
        get() {
          prepared();
          Object.defineProperty(model, 'provider', {
            value: 'openai-compat.chat',
          });
          return {};
        },
      });
      return model;
    },
  );
  await expect(generateSharedOllamaText(input())).rejects.toThrow(refused);
  expect(prepared).toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('discovery lists only exact installed local model tags without loading a model', async () => {
  const entry = { name: 'writer:local', model: 'writer:local', size: 4096 };
  const send = transport(() =>
    Response.json({
      models: [
        entry,
        { ...entry, name: 'unrelated' },
        { ...entry, name: 'ambiguous', model: 'ambiguous' },
        {
          ...entry,
          name: 'ambiguous',
          model: 'ambiguous',
          remote_model: 'remote',
        },
        {
          ...entry,
          name: 'offsite',
          model: 'offsite',
          remote_host: 'https://example.test',
        },
        { ...entry, name: 'provider:cloud', model: 'provider:cloud' },
      ],
    }),
  );
  expect(await installedSharedOllamaModels(input().signal)).toEqual(
    new Set([entry.name]),
  );
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'http://localhost:11434/api/tags',
    expect.objectContaining({
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
    }),
  );
  send.mockResolvedValueOnce(Response.redirect('https://example.test/'));
  expect(await installedSharedOllamaModels(input().signal)).toEqual(new Set());
  send.mockResolvedValueOnce(new Response('x'.repeat(530000)));
  expect(await installedSharedOllamaModels(input().signal)).toEqual(new Set());
});
