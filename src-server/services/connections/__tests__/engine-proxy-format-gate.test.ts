import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createConnectionServiceForTest } from './connection-service-test-helper.js';

const KEY = 'sk-proxy-key-for-the-stub';
/** Text a server might say: it must never reach a refusal. */
const SERVER_WORDS = 'internal-hostname-db7.corp.example';

/** What a path answers: the protocol's own validation error, or a bare status. */
type Routes = Partial<Record<string, 'openai' | 'anthropic' | number>>;

const OPENAI_ERROR = {
  error: { message: SERVER_WORDS, type: 'invalid_request_error' },
};
const ANTHROPIC_ERROR = {
  type: 'error',
  error: { type: 'invalid_request_error', message: SERVER_WORDS },
};

/** A proxy whose routes answer as the test says, recording what it was asked. */
async function startProxy(routes: Routes, hold?: Promise<void>) {
  const seen: string[] = [];
  const server: Server = createServer(async (request, response) => {
    const path = (request.url ?? '').split('?')[0] ?? '';
    seen.push(`${request.method} ${path}`);
    // A check held open: the request is seen, and answered once released.
    await hold;
    const route = routes[path] ?? 404;
    const status = typeof route === 'number' ? route : 400;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify(
        route === 'anthropic' ? ANTHROPIC_ERROR : { ...OPENAI_ERROR },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const ENGINE_CAPABILITIES = [
  'agent-runtime',
  'session-lifecycle',
  'tool-calls',
  'interrupt',
  'approvals',
  'reasoning-events',
] as const;

function build(
  engine: 'claude' | 'codex',
  baseUrl: string,
  options: { routedTo?: string } = {},
) {
  const proxy: {
    id: string;
    type: string;
    name: string;
    enabled: boolean;
    capabilities: string[];
    config: Record<string, unknown>;
  } = {
    id: 'proxy-1',
    type: 'openai-compat',
    name: 'Proxy',
    enabled: true,
    capabilities: ['llm'],
    config: { baseUrl, apiKey: KEY, isProxy: true },
  };
  const providerService = {
    // Each read is a fresh copy, as the file-backed store gives one.
    listProviderConnections: vi.fn(() => [structuredClone(proxy)]),
    // What is saved is what is read back, as the real store does.
    saveProviderConnection: vi.fn(async (saved: typeof proxy) => {
      proxy.config = saved.config;
    }),
    // The store's own compare-and-write: `update` sees the stored record.
    updateProviderConnection: vi.fn(
      async (
        _id: string,
        update: (current: typeof proxy) => typeof proxy | undefined,
      ) => {
        const next = update(structuredClone(proxy));
        if (!next) return false;
        proxy.config = next.config;
        return true;
      },
    ),
    deleteProviderConnection: vi.fn(),
    checkHealth: vi.fn().mockResolvedValue(true),
  };
  let appConfig: Record<string, unknown> = {
    defaultModel: 'claude-sonnet',
    agentConnections: options.routedTo
      ? { [engine]: { config: { proxyConnectionId: options.routedTo } } }
      : {},
  };
  const updateAppConfig = vi.fn(async (updates: Record<string, unknown>) => {
    appConfig = { ...appConfig, ...updates };
    return appConfig;
  });
  const service = createConnectionServiceForTest(
    providerService as never,
    () =>
      [
        {
          provider: engine,
          metadata: {
            displayName: engine,
            description: 'A runtime.',
            capabilities: ENGINE_CAPABILITIES,
            connectionId: engine,
            engineId: engine,
            builtin: true,
          },
          getPrerequisites: vi.fn().mockResolvedValue([]),
        },
      ] as never,
    async () => [],
    () => ({ connections: [] }),
    async () => appConfig as never,
    updateAppConfig as never,
  );
  const route = (proxyConnectionId: string, name: string = engine) =>
    service.saveConnection({
      id: engine,
      kind: 'agent',
      type: engine,
      name,
      enabled: true,
      description: 'A runtime.',
      capabilities: [...ENGINE_CAPABILITIES],
      config: { proxyConnectionId },
      status: 'ready',
      prerequisites: [],
      lastCheckedAt: null,
    } as never);
  return { service, route, updateAppConfig, proxy };
}

const ANTHROPIC_ONLY: Routes = {
  '/v1/messages': 'anthropic',
  '/v1/chat/completions': 'openai',
};
const RESPONSES_ONLY: Routes = { '/v1/responses': 'openai' };

describe('routing an engine through a proxy asks the proxy for the engine’s format first', () => {
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
  });

  test('Claude Code is routed through a proxy that answers Anthropic’s format, and the answer is kept', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { route, updateAppConfig, service } = build('claude', proxy.baseUrl);

    await route('proxy-1');

    expect(updateAppConfig).toHaveBeenCalled();
    const written = updateAppConfig.mock.calls[0]?.[0] as unknown as {
      agentConnections: { claude: { config: { proxyConnectionId: string } } };
    };
    expect(written.agentConnections.claude.config.proxyConnectionId).toBe(
      'proxy-1',
    );
    // What was found is the provider's own evidence from then on.
    expect(service.getModelConnectionCheck('proxy-1')?.formats).toEqual({
      'openai-chat': 'answers',
      'openai-responses': 'does-not-answer',
      'anthropic-messages': 'answers',
    });
  });

  test('Claude Code is refused a proxy that does not answer it, in a fixed sentence, and nothing is written', async () => {
    proxy = await startProxy(RESPONSES_ONLY);
    const { route, updateAppConfig } = build('claude', proxy.baseUrl);

    const refused = await route('proxy-1').catch((error: Error) => error);

    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(
      "This proxy does not answer Anthropic's format, which Claude Code needs. Station does not translate between formats.",
    );
    expect((refused as Error).message).not.toContain(SERVER_WORDS);
    expect(updateAppConfig).not.toHaveBeenCalled();
  });

  test('Codex needs Responses, not Messages', async () => {
    proxy = await startProxy(RESPONSES_ONLY);
    const ok = build('codex', proxy.baseUrl);
    await ok.route('proxy-1');
    expect(ok.updateAppConfig).toHaveBeenCalled();
    await proxy.close();

    proxy = await startProxy(ANTHROPIC_ONLY);
    const refused = build('codex', proxy.baseUrl);
    await expect(refused.route('proxy-1')).rejects.toThrow(
      "This proxy does not answer OpenAI's Responses format, which Codex needs. Station does not translate between formats.",
    );
    expect(refused.updateAppConfig).not.toHaveBeenCalled();
  });

  test('a proxy that cannot be asked is not taken to answer', async () => {
    // The key is refused on every route, so no format can be told.
    proxy = await startProxy({
      '/v1/messages': 401,
      '/v1/chat/completions': 401,
      '/v1/responses': 401,
    });
    const { route, updateAppConfig } = build('claude', proxy.baseUrl);

    const refused = await route('proxy-1').catch((error: Error) => error);

    expect((refused as Error).message).toBe(
      "Station could not confirm that this proxy answers Anthropic's format, which Claude Code needs. Check its address and key on its provider page, then try again.",
    );
    expect(updateAppConfig).not.toHaveBeenCalled();
  });

  test('a proxy that is no longer reachable is refused the same way, not saved', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { baseUrl } = proxy;
    await proxy.close();
    proxy = undefined;
    const { route, updateAppConfig } = build('claude', baseUrl);

    await expect(route('proxy-1')).rejects.toThrow(/could not confirm/);
    expect(updateAppConfig).not.toHaveBeenCalled();
  });

  test('an engine kept on the proxy it already uses is not asked again, so a rename never waits on the network', async () => {
    proxy = await startProxy(RESPONSES_ONLY);
    const { route, updateAppConfig } = build('claude', proxy.baseUrl, {
      routedTo: 'proxy-1',
    });

    await route('proxy-1', 'Renamed engine');

    expect(updateAppConfig).toHaveBeenCalled();
    // The saved list may be read for its models, but no format is asked.
    expect(proxy.seen.filter((entry) => entry.startsWith('POST'))).toEqual([]);
  });

  test('the proxy is asked afresh each time, not trusted from an earlier answer', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const first = build('claude', proxy.baseUrl);
    await first.route('proxy-1');
    const asked = () =>
      proxy?.seen.filter((entry) => entry.startsWith('POST')).length ?? 0;
    // Each format is asked of its route and of a control path.
    expect(asked()).toBe(6);

    // Another look, as a second route to the same proxy would make.
    await first.service.checkSavedFormats('proxy-1');
    expect(asked()).toBe(12);
  });
});

describe('a route loaded from the stored config is checked once, before its first launch', () => {
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
  });

  const posts = () =>
    proxy?.seen.filter((entry) => entry.startsWith('POST')).length ?? 0;
  const launchOf = (
    service: ReturnType<typeof build>['service'],
    engine: 'claude' | 'codex' = 'claude',
  ) =>
    service.checkedEngineProxyLaunch(engine, { proxyConnectionId: 'proxy-1' });

  test('an unchecked route to a proxy that does not answer is refused at first use, in a fixed sentence, and nothing falls back', async () => {
    // As if loaded from app.json at boot: the provider has no stored answer.
    proxy = await startProxy(RESPONSES_ONLY);
    const { service } = build('claude', proxy.baseUrl, { routedTo: 'proxy-1' });
    expect(posts()).toBe(0);

    const refused = await launchOf(service).catch((error: Error) => error);

    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(
      "Station has not confirmed that this proxy answers Anthropic's format, which Claude Code needs. Check the proxy under Providers, then try again.",
    );
    expect((refused as Error).message).not.toContain(SERVER_WORDS);
    // It was asked, once, and not once per launch afterwards.
    const asked = posts();
    expect(asked).toBeGreaterThan(0);
    await launchOf(service).catch(() => undefined);
    await launchOf(service).catch(() => undefined);
    expect(posts()).toBe(asked);
  });

  test('launches that arrive together share one check', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service } = build('claude', proxy.baseUrl, { routedTo: 'proxy-1' });

    await Promise.all([
      launchOf(service),
      launchOf(service),
      launchOf(service),
    ]);

    expect(posts()).toBe(6);
  });

  test('a proxy that answers is launched through, and the answer is kept for every launch after', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service } = build('claude', proxy.baseUrl, { routedTo: 'proxy-1' });

    const launch = await launchOf(service);

    expect(launch.env?.ANTHROPIC_BASE_URL).toBe(
      proxy.baseUrl.replace('/v1', ''),
    );
    expect(launch.route?.connectionId).toBe('proxy-1');
    const asked = posts();
    await launchOf(service);
    expect(posts()).toBe(asked);
  });

  test('a stored route to a proxy that cannot carry it is refused in the route’s own sentence, and nothing is asked', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service, proxy: saved } = build('claude', proxy.baseUrl, {
      routedTo: 'proxy-1',
    });
    saved.config = { baseUrl: saved.config.baseUrl, isProxy: true };

    const refused = await launchOf(service).catch((error: Error) => error);

    expect((refused as Error).message).toBe(
      'Add a key to the selected proxy connection under Providers.',
    );
    expect(posts()).toBe(0);
  });

  test('a route checked when it was saved needs no check at launch', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service, route } = build('claude', proxy.baseUrl);
    await route('proxy-1');
    const asked = posts();

    await launchOf(service);

    expect(posts()).toBe(asked);
  });

  test('an engine on its own sign-in is never asked anything', async () => {
    proxy = await startProxy(RESPONSES_ONLY);
    const { service } = build('claude', proxy.baseUrl);

    const launch = await service.checkedEngineProxyLaunch('claude', {});

    expect(launch.route).toBeUndefined();
    expect(posts()).toBe(0);
  });

  describe('a launch uses only the configuration its check was asked of', () => {
    let replacement: Awaited<ReturnType<typeof startProxy>> | undefined;
    afterEach(async () => {
      await replacement?.close();
      replacement = undefined;
    });

    /** A launch whose first check is held open while the provider is edited. */
    async function launchWithProviderEditedDuringCheck(
      replacementRoutes: Routes,
    ) {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      proxy = await startProxy(ANTHROPIC_ONLY, held);
      replacement = await startProxy(replacementRoutes);
      const { service, proxy: saved } = build('claude', proxy.baseUrl, {
        routedTo: 'proxy-1',
      });
      const launching = launchOf(service).then(
        (launch) => ({ launch }),
        (error: Error) => ({ error }),
      );
      // The first check has reached the old address and waits there.
      for (let i = 0; i < 200 && posts() === 0; i += 1)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(posts()).toBeGreaterThan(0);
      // The address and key are replaced while the check is open.
      saved.config = {
        baseUrl: replacement.baseUrl,
        apiKey: 'sk-replacement-key',
        isProxy: true,
      };
      release();
      return {
        outcome: await launching,
        replacementPosts: () =>
          replacement?.seen.filter((entry) => entry.startsWith('POST'))
            .length ?? 0,
      };
    }

    test('a replacement that does not answer is refused, not launched on the old answer', async () => {
      const { outcome, replacementPosts } =
        await launchWithProviderEditedDuringCheck(RESPONSES_ONLY);

      expect('launch' in outcome).toBe(false);
      expect((outcome as { error: Error }).error.message).toMatch(
        /has not confirmed that this proxy answers/,
      );
      // The replacement was asked for itself, and said no.
      expect(replacementPosts()).toBeGreaterThan(0);
    });

    test('a replacement that answers is launched through only after it was asked, with its own address and key', async () => {
      const { outcome, replacementPosts } =
        await launchWithProviderEditedDuringCheck(ANTHROPIC_ONLY);

      const launch = (
        outcome as { launch: Awaited<ReturnType<typeof launchOf>> }
      ).launch;
      expect(replacementPosts()).toBe(6);
      expect(launch.env?.ANTHROPIC_BASE_URL).toBe(
        replacement?.baseUrl.replace('/v1', ''),
      );
      expect(launch.env?.ANTHROPIC_AUTH_TOKEN).toBe('sk-replacement-key');
    });
  });

  test('a proxy whose key changed since it was checked is asked again before launch', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service, route, proxy: saved } = build('claude', proxy.baseUrl);
    await route('proxy-1');
    const asked = posts();
    // The key changes under the route, and Station's record of the change
    // (the credential revision) moves with it.
    saved.config = {
      ...saved.config,
      apiKey: 'sk-another-key',
      credentialRevision: 'moved-on',
    };

    await launchOf(service);

    expect(posts()).toBeGreaterThan(asked);
  });
});

describe('one prerequisite rule for every writer of a route', () => {
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
  });

  test('Sol 1: the dedicated route and the shared writer refuse a keyless proxy with the same sentence', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { route, service, proxy: saved } = build('claude', proxy.baseUrl);
    saved.config = { baseUrl: saved.config.baseUrl, isProxy: true };

    const dedicated = await route('proxy-1').catch((error: Error) => error);
    const shared = await service
      .assertEngineRoutesAnswer(undefined, {
        claude: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
      } as never)
      .catch((error: Error) => error);

    expect((dedicated as Error).message).toBe(
      'Add a key to the selected proxy connection under Providers.',
    );
    expect((shared as Error).message).toBe((dedicated as Error).message);
    expect(proxy.seen.filter((entry) => entry.startsWith('POST'))).toEqual([]);
  });
});

describe('asking a saved provider for its formats', () => {
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
  });

  test('the answer belongs to the configuration it was asked of: an edit retires it', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service, proxy: saved } = build('claude', proxy.baseUrl);

    await service.checkSavedFormats('proxy-1');
    expect(service.getModelConnectionCheck('proxy-1')?.formats).toBeDefined();

    saved.config = { ...saved.config, baseUrl: `${proxy.baseUrl}/other` };
    expect(service.getModelConnectionCheck('proxy-1')?.formats).toBeUndefined();
  });

  test('a provider that is not there is not found, and one with no address has no formats', async () => {
    proxy = await startProxy(ANTHROPIC_ONLY);
    const { service, proxy: saved } = build('claude', proxy.baseUrl);

    await expect(service.checkSavedFormats('nope')).rejects.toThrow(
      /not found/,
    );
    saved.type = 'ollama';
    await expect(service.checkSavedFormats('proxy-1')).rejects.toThrow(
      /Only a provider with an address/,
    );
  });
});
