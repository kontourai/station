/**
 * A provider that is away at a start keeps only its own Agents out, Station's
 * Assistant included. The others and every chat are there, and those left out
 * come back by themselves. The real `StationRuntime` and the real AWS client run here, against a stand-in
 * for Amazon Bedrock's model list.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';

vi.mock('../routes/runtime-routes.js', () => ({
  configureRuntimeRoutes: () => ({
    schedulerService: { stop: async () => {} },
    notificationService: { shutdown: () => {} },
    kitLifecycleReady: Promise.resolve(),
  }),
}));
vi.mock('chokidar', () => ({
  watch: () => ({
    on: vi.fn().mockReturnThis(),
    close: async () => {},
  }),
}));
vi.mock('../bootstrap/station-http-server.js', () => ({
  stationHttpServer: (config: { configure(app: Hono): unknown }) => ({
    start: async () => {
      await config.configure(new Hono());
      return { port: 0 };
    },
    stop: async () => {},
    isRunning: () => true,
  }),
}));
vi.mock('../../routes/operations/voice.js', () => ({
  attachVoiceWebSocket: vi.fn(),
  pinnedVoiceUpgrade: vi.fn(() => () => undefined),
}));
vi.mock('../../providers/llm/bedrock.js', async (original) => ({
  ...(await original<typeof import('../../providers/llm/bedrock.js')>()),
  checkBedrockCredentials: async () => false,
}));
vi.mock('../bootstrap/runtime-startup.js', async (original) => ({
  ...(await original<typeof import('../bootstrap/runtime-startup.js')>()),
  checkOllamaAvailability: async () => false,
}));
vi.mock('../bootstrap/store-integrity-verification.js', () => ({
  startStoreIntegrityVerification: () => () => {},
}));
vi.mock('../bootstrap/engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: async () => {},
}));
vi.mock('../bootstrap/native-engine-adoption.js', async (original) => ({
  ...(await original<
    typeof import('../bootstrap/native-engine-adoption.js')
  >()),
  adoptDetectedNativeEngines: async () => ({ outcomes: {} }),
}));

const { StationRuntime } = await import('../bootstrap/station-runtime.js');

const makeTempDir = trackTempDirs();
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

type Answer = 'away' | 'expired' | 'other model' | 'silent' | 'ready';
const MODEL = 'stand-in.model';

/** The Assistant and an Agent on Amazon Bedrock, and an Agent on another. */
async function start(first: Answer) {
  let answer = first;
  const reply = (response: ServerResponse, status: number, body: unknown) =>
    response
      .writeHead(status, {
        'content-type': 'application/json',
        ...(status === 403
          ? { 'x-amzn-errortype': 'ExpiredTokenException' }
          : {}),
      })
      .end(JSON.stringify(body));
  const bedrock = createServer((request, response) => {
    if (answer === 'silent') return;
    if (answer === 'away') return void request.socket.destroy();
    if (answer === 'expired')
      return void reply(response, 403, { message: 'The token is expired' });
    if (request.url?.startsWith('/inference-profiles'))
      return void reply(response, 200, { inferenceProfileSummaries: [] });
    const modelId = answer === 'ready' ? MODEL : 'another.model';
    reply(response, 200, {
      modelSummaries: [
        {
          modelId,
          modelArn: `arn:aws:bedrock:us-east-1::foundation-model/${modelId}`,
          modelName: modelId,
          providerName: 'Stand-in',
          inputModalities: ['TEXT'],
          outputModalities: ['TEXT'],
          responseStreamingSupported: true,
          inferenceTypesSupported: ['ON_DEMAND'],
        },
      ],
    });
  });
  await new Promise<void>((resolve) => bedrock.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    bedrock.closeAllConnections();
    await new Promise((resolve) => bedrock.close(resolve));
  });
  vi.stubEnv(
    'AWS_ENDPOINT_URL_BEDROCK',
    `http://127.0.0.1:${(bedrock.address() as AddressInfo).port}`,
  );
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'stand-in');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'stand-in');
  vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');

  const home = makeTempDir('station-assistant-away-');
  await ensureStationHomeSchema(home);
  const write = (path: string[], value: unknown) => {
    mkdirSync(join(home, ...path.slice(0, -1)), { recursive: true });
    writeFileSync(join(home, ...path), JSON.stringify(value));
  };
  write(['config', 'app.json'], {
    defaultModel: MODEL,
    defaultLLMProvider: 'cloud',
    builtinAgentEngineConnectionId: null,
  });
  const provider = (id: string, type: string, config: object) => ({
    id,
    type,
    name: id,
    enabled: true,
    capabilities: ['llm'],
    config,
  });
  write(
    ['config', 'providers.json'],
    [
      provider('cloud', 'bedrock', {
        region: 'us-east-1',
        defaultModel: MODEL,
      }),
      provider('local', 'ollama', {
        baseUrl: 'http://127.0.0.1:1',
        defaultModel: 'fixture:latest',
      }),
    ],
  );
  for (const [slug, modelConnectionId, modelId] of [
    ['helper', 'local', 'fixture:latest'],
    ['cloudy', 'cloud', MODEL],
  ] as const)
    write(['agents', slug, 'agent.json'], {
      name: slug,
      prompt: 'Help.',
      execution: { agentConnectionId: 'station', modelConnectionId, modelId },
    });
  const runtime = new StationRuntime({
    projectHomeDir: home,
    port: 31_144,
    host: '127.0.0.1',
  }) as any;
  closers.push(() => runtime.shutdown());
  await runtime.initialize();
  const context = runtime.buildRuntimeContext();
  return {
    runtime,
    loaded: (slug: string) => context.activeAgents.has(slug),
    reason: (slug = 'station') =>
      context.getAgentActivationFailure(slug)?.reason,
    settled: () =>
      vi.waitFor(
        () => expect(context.getAgentConfigurationRevision()).not.toBeNull(),
        { timeout: 15_000, interval: 100 },
      ),
    now: (next: Answer) => {
      answer = next;
    },
  };
}

describe('Station starts while the provider of some Agents is away', {
  timeout: 90_000,
}, () => {
  test.each([
    ['away', "Station can't reach Amazon Bedrock. It tries again by itself."],
    [
      'expired',
      "Amazon Bedrock didn't accept Station's AWS sign-in. Sign in to AWS again on the Station computer.",
    ],
    [
      'other model',
      `Amazon Bedrock doesn't offer the model '${MODEL}' for this account and region. Choose another one.`,
    ],
  ] as const)(
    '%s: the other Agent works, and those left out say why and come back',
    async (answer, reason) => {
      const station = await start(answer);
      expect(station.loaded('helper')).toBe(true);
      expect(station.loaded('default')).toBe(false);
      expect(station.loaded('cloudy')).toBe(false);
      expect(station.reason()).toBe(reason);
      expect(station.reason('cloudy')).toBe(reason);
      await station.settled();

      // Saving something meanwhile must not stop the others either.
      await station.runtime.reloadAgents();
      await station.settled();
      expect(station.loaded('helper')).toBe(true);
      expect(station.reason()).toBe(reason);

      station.now('ready');
      await vi.waitFor(
        () => {
          expect(station.loaded('default')).toBe(true);
          expect(station.loaded('cloudy')).toBe(true);
        },
        { timeout: 40_000, interval: 100 },
      );
      expect(station.reason()).toBeUndefined();
      expect(station.reason('cloudy')).toBeUndefined();
    },
  );

  test('a try that fails for another reason says the new one', async () => {
    const station = await start('away');
    station.now('expired');
    await vi.waitFor(
      () => expect(station.reason()).toContain("didn't accept Station's AWS"),
      { timeout: 40_000, interval: 100 },
    );
    expect(station.loaded('default')).toBe(false);
  });

  test('a provider that takes the request and says nothing does not hold the start', async () => {
    const from = performance.now();
    const station = await start('silent');
    expect(performance.now() - from).toBeLessThan(20_000);
    expect(station.loaded('helper')).toBe(true);
    expect(station.reason()).toBe(
      "Station can't reach Amazon Bedrock. It tries again by itself.",
    );

    // While it is asked again, chats and settings never wait for it.
    station.runtime.modelCatalog.clearCache();
    let waited = 0;
    const until = performance.now() + 4_000;
    while (performance.now() < until) {
      const asked = performance.now();
      await station.runtime.serializeAgentConfigurationAccess(async () => {});
      waited = Math.max(waited, performance.now() - asked);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(station.runtime.modelCatalog.answerPending).toBe(true);
    expect(waited).toBeLessThan(1_500);
  });
});
