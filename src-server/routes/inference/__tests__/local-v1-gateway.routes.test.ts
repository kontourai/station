import { EventEmitter, once } from 'node:events';
import { createServer, type Server } from 'node:http';
import {
  PAIRING_SCOPE_INFERENCE_INVOKE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
} from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { MonitoringEmitter } from '../../../monitoring/emitter.js';
import type { MonitoringEvent } from '../../../monitoring/schema.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { ProviderService } from '../../../services/connections/provider-service.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LocalV1Gateway } from '../../../services/inference/local-v1-gateway.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { createLogger } from '../../../utils/logger.js';
import { createLocalV1GatewayRoutes } from '../local-v1-gateway.js';

const makeTempDir = trackTempDirs();
const credential = 'fixture-inference-credential';
const model = 'fixture:model';
const defaultInput = {
  model,
  max_tokens: 30,
  messages: [{ role: 'user', content: 'private prompt' }],
};
const localEnvironment = {
  incoming: { socket: { remoteAddress: '127.0.0.1' } },
};
let upstream: Server | undefined;

afterEach(async () => {
  if (!upstream) return;
  const server = upstream;
  upstream = undefined;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
});

async function setup({ stall = false, refuse = false } = {}) {
  const forwarded: { authorization?: string; body: unknown }[] = [];
  let upstreamDisconnected = false;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'model', object: 'model' }],
        }),
      );
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    forwarded.push({
      authorization: req.headers.authorization,
      body: JSON.parse(body),
    });
    if (refuse) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({ error: { message: 'upstream private detail' } }),
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (data: unknown) =>
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    const base = {
      id: 'fixture-result',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'model',
    };
    send({
      ...base,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: 'answer' },
          finish_reason: null,
        },
      ],
    });
    if (stall) {
      res.once('close', () => {
        upstreamDisconnected = true;
      });
      return;
    }
    send({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
    });
    res.end('data: [DONE]\n\n');
  });
  upstream = server;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Expected a TCP listener.');
  const { port } = address;
  const home = makeTempDir('station-local-v1-test-');
  const config = async () => ({
    defaultModel: 'model',
    invokeModel: '',
    structureModel: '',
  });
  const service = new ProviderService(new FileStorageAdapter(home), config);
  await service.saveProviderConnection({
    id: 'fixture',
    name: 'Fixture',
    enabled: true,
    capabilities: ['llm'],
    type: 'openai-compat',
    config: {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'provider-key',
      defaultModel: 'model',
    },
  });
  const observed: MonitoringEvent[] = [];
  const monitor = new MonitoringEmitter(new EventEmitter(), async (event) => {
    observed.push(event);
  });
  const gateway = new LocalV1Gateway(service, config, monitor);
  const logger = createLogger({ name: 'local-v1-fixture' });
  const previews = new FeaturePreviewRegistry(home, logger);
  const preview = previews.bind({
    id: 'local-v1-gateway',
    label: 'Local API gateway',
    description: 'Fixture',
  });
  const app = new Hono();
  configureRuntimeHttp({
    app: app as Parameters<typeof configureRuntimeHttp>[0]['app'],
    logger,
    eventBus: new EventBus(),
    security: {
      verifyCredential: (token) => [credential, 'read-only'].includes(token),
      resolveGrantedScope: (token) =>
        token === credential
          ? PAIRING_SCOPE_INFERENCE_INVOKE
          : PAIRING_SCOPE_ORCHESTRATION_READ,
      resolveCredentialAuthority: () => 'device-credential',
    },
  });
  const routes = createLocalV1GatewayRoutes(preview, gateway);
  app.route('/v1', routes);
  return {
    app,
    routes,
    previews,
    observed,
    forwarded,
    upstreamDisconnected: () => upstreamDisconnected,
  };
}

function models(app: Hono, token?: string, peer = '127.0.0.1') {
  return app.request(
    'http://127.0.0.1/v1/models',
    {
      headers: {
        host: '127.0.0.1',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    },
    { incoming: { socket: { remoteAddress: peer } } },
  );
}

function completion(
  app: Hono,
  protocol: 'openai' | 'anthropic',
  body: unknown,
  extraHeaders?: Record<string, string>,
) {
  return app.request(
    'http://127.0.0.1/v1/' +
      (protocol === 'anthropic' ? 'messages' : 'chat/completions'),
    {
      method: 'POST',
      headers: {
        host: '127.0.0.1',
        'content-type': 'application/json',
        ...(protocol === 'anthropic'
          ? { 'x-api-key': credential }
          : { authorization: `Bearer ${credential}` }),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    },
    localEnvironment,
  );
}

test('ordinary HTTP admission enforces credentials, inference scope, direct loopback and live preview selection', async () => {
  const { app, previews, forwarded } = await setup();
  expect((await models(app)).status).toBe(401);
  expect((await models(app, 'read-only')).status).toBe(403);
  const denied = await models(app, credential, '192.0.2.1');
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({
    error: { code: 'local_inference_credential_required' },
  });
  for (const response of [
    await models(app, credential),
    await completion(app, 'openai', defaultInput),
    await completion(app, 'anthropic', defaultInput),
  ]) {
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'local-v1-gateway',
    });
  }
  expect(forwarded).toEqual([]);
  await previews.setEnabled('local-v1-gateway', true);
  const response = await models(app, credential);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    object: 'list',
    data: [{ id: model }],
  });
  expect(
    (
      await completion(app, 'openai', {
        ...defaultInput,
        model: 'fixture:unlisted',
      })
    ).status,
  ).toBe(404);
  expect(forwarded).toEqual([]);
});

test('Anthropic requests with both credential transports are refused before generation', async () => {
  const { app, previews, forwarded } = await setup();
  await previews.setEnabled('local-v1-gateway', true);
  const ambiguous = await completion(app, 'anthropic', defaultInput, {
    authorization: `Bearer ${credential}`,
  });
  expect(ambiguous.status).toBe(400);
  expect(await ambiguous.json()).toEqual({
    error: { code: 'ambiguous_credential' },
  });
  expect(forwarded).toEqual([]);
});

test('the gateway rejects a pre-admitted operator session even on direct loopback', async () => {
  const { routes, previews, forwarded } = await setup();
  await previews.setEnabled('local-v1-gateway', true);
  const request = new Request('http://127.0.0.1/chat/completions', {
    method: 'POST',
    headers: { host: '127.0.0.1', 'content-type': 'application/json' },
    body: JSON.stringify(defaultInput),
  });
  setRuntimeAuthenticatedRequestPrincipal(request, {
    kind: 'credential',
    credential,
    source: 'session',
    authority: 'operator-session',
    operatorSession: {
      sessionId: 'operator-session',
      passkeyId: 'operator-passkey',
      boundDeviceId: 'operator-device',
      expiresAt: Number.MAX_SAFE_INTEGER,
      idleExpiresAt: Number.MAX_SAFE_INTEGER,
      isCurrent: () => true,
    },
  });
  const denied = await routes.fetch(request, localEnvironment);
  expect(denied.status).toBe(403);
  expect(await denied.json()).toEqual({
    error: { code: 'local_inference_credential_required' },
  });
  expect(forwarded).toEqual([]);
});

test('four live OpenAI streams fill the shared gateway capacity for Anthropic', async () => {
  const { app, previews, forwarded } = await setup({ stall: true });
  await previews.setEnabled('local-v1-gateway', true);
  const input = { ...defaultInput, stream: true };
  const live = await Promise.all(
    Array.from({ length: 4 }, () => completion(app, 'openai', input)),
  );
  try {
    expect(live.map((response) => response.status)).toEqual([
      200, 200, 200, 200,
    ]);
    const overflow = await completion(app, 'anthropic', input);
    expect(overflow.status).toBe(429);
    expect(await overflow.json()).toMatchObject({
      type: 'error',
      error: { type: 'rate_limit_error' },
    });
    expect(forwarded).toHaveLength(4);
  } finally {
    await Promise.all(live.map((response) => response.body?.cancel()));
  }
});

test.each(['openai', 'anthropic'] as const)(
  '%s clients receive buffered and streamed output from one configured provider',
  async (protocol) => {
    const { app, previews, forwarded, observed } = await setup();
    await previews.setEnabled('local-v1-gateway', true);
    const buffered = await completion(app, protocol, defaultInput);
    expect(buffered.status).toBe(200);
    expect(await buffered.json()).toMatchObject(
      protocol === 'openai'
        ? {
            model,
            choices: [
              { message: { content: 'answer' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 7, completion_tokens: 2 },
          }
        : {
            model,
            content: [{ text: 'answer' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 7, output_tokens: 2 },
          },
    );
    const streaming = await completion(app, protocol, {
      ...defaultInput,
      stream: true,
    });
    expect(streaming.status).toBe(200);
    expect(streaming.headers.get('content-type')).toContain(
      'text/event-stream',
    );
    expect(streaming.headers.get('x-accel-buffering')).toBe('no');
    const body = await streaming.text();
    expect(body).toContain('"answer"');
    expect(body).toContain(
      protocol === 'openai' ? 'data: [DONE]' : 'event: message_stop',
    );
    expect(forwarded).toHaveLength(2);
    expect(forwarded[0]).toMatchObject({
      authorization: 'Bearer provider-key',
      body: {
        model: 'model',
        messages: [{ role: 'user', content: 'private prompt' }],
      },
    });
    expect(observed).toHaveLength(2);
    expect(observed[0]).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.usage.input_tokens': 7,
      'gen_ai.usage.output_tokens': 2,
    });
    expect(JSON.stringify(observed)).not.toMatch(
      /private prompt|provider-key|fixture-inference-credential|answer/,
    );
  },
);

test.each(['openai', 'anthropic'] as const)(
  '%s stream cancellation closes the upstream without recording a completion',
  async (protocol) => {
    const { app, previews, observed, upstreamDisconnected } = await setup({
      stall: true,
    });
    await previews.setEnabled('local-v1-gateway', true);
    const response = await completion(app, protocol, {
      ...defaultInput,
      stream: true,
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Expected a live SSE response.');
    const decoder = new TextDecoder();
    let streamed = '';
    while (!streamed.includes('"answer"')) {
      const part = await reader.read();
      if (part.done)
        throw new Error('The provider answer never reached the client.');
      streamed += decoder.decode(part.value, { stream: true });
    }
    await reader.cancel();
    await expect.poll(upstreamDisconnected).toBe(true);
    expect(observed).toEqual([]);
  },
);

test('upstream failure returns a fixed wire error without provider detail', async () => {
  const { app, previews, observed, forwarded } = await setup({ refuse: true });
  await previews.setEnabled('local-v1-gateway', true);
  const response = await completion(app, 'anthropic', defaultInput);
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({
    type: 'error',
    error: {
      type: 'api_error',
      message: 'The configured provider could not complete the request.',
    },
  });
  expect(forwarded).toHaveLength(1);
  expect(observed).toEqual([]);
});
