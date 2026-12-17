/**
 * #2809: `station registry install <id>` runs against the real preview and
 * registry install routes (real staging, real consent check, real install
 * transaction, a registry entry resolved through the registered provider);
 * only the transport is replaced, by handing the CLI's requests to the route
 * apps. The fixture entry contributes an Agent, which no permission
 * expresses, so the server refuses it without an operator decision: the
 * install lands only because the CLI carries one.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ParsedCoreArgs } from '../../../../packages/cli/src/commands/core-api.js';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  clearAll,
  registerPluginRegistryProvider,
} from '../../../providers/registries/registry.js';
import { createPluginRoutes } from '../plugins.js';
import { createRegistryRoutes } from '../registry.js';
import { operatorPluginVisibility } from './plugin-visibility-test-support.js';

type RouteApp = {
  request: (path: string, init?: RequestInit) => Response | Promise<Response>;
};

const transport = vi.hoisted(() => ({
  plugins: null as null | RouteApp,
  registry: null as null | RouteApp,
  calls: [] as Array<{ path: string; body: unknown }>,
  /** What each route answered, by request path. */
  answers: [] as Array<{ path: string; status: number; body: any }>,
  /** Runs once, after the preview answered and before the install is sent. */
  afterPreview: undefined as undefined | (() => void),
}));

vi.mock('@kontourai/station-sdk/client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk/client')>();
  return {
    ...actual,
    authenticatedFetch: vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      transport.calls.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const [app, prefix] = path.startsWith('/api/registry/')
        ? [transport.registry!, '/api/registry']
        : [transport.plugins!, '/api/plugins'];
      const response = await app.request(path.slice(prefix.length), {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
      });
      transport.answers.push({
        path,
        status: response.status,
        body: await response.clone().json(),
      });
      if (path === '/api/plugins/preview') {
        transport.afterPreview?.();
        transport.afterPreview = undefined;
      }
      return response;
    }),
  };
});

vi.mock(
  '../../../../packages/cli/src/commands/core-api.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../../packages/cli/src/commands/core-api.js')
      >();
    return {
      ...actual,
      configureApiCredential: vi.fn(),
      resolveApiBaseDetailed: vi.fn(() => ({
        apiBase: 'http://127.0.0.1:3999',
        source: 'loopback',
        station: undefined,
      })),
    };
  },
);

const makeTempDir = trackTempDirs();
const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as never;
const parsed: ParsedCoreArgs = {
  flags: {},
  positionals: [],
  repeatedFlags: {},
};

beforeEach(() => {
  transport.calls = [];
  transport.answers = [];
  transport.afterPreview = undefined;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  clearAll();
  vi.restoreAllMocks();
});

/** A Station home whose registry lists `demo`, served from `source`. */
function station() {
  const home = makeTempDir('station-registry-cli-install-');
  ensureStationHomeSchemaSync(home);
  mkdirSync(join(home, 'plugins'), { recursive: true });
  mkdirSync(join(home, 'agents'), { recursive: true });
  const source = join(home, 'source-demo');
  const writeSource = (prompt: string) => {
    mkdirSync(join(source, 'agents', 'helper'), { recursive: true });
    writeFileSync(
      join(source, 'agents', 'helper', 'agent.json'),
      JSON.stringify({ name: 'Helper', prompt }),
    );
    writeFileSync(
      join(source, 'plugin.json'),
      JSON.stringify({
        name: 'demo',
        version: '1.0.0',
        agents: [{ slug: 'helper' }],
      }),
    );
  };
  writeSource('Help the person.');
  registerPluginRegistryProvider({
    registryKey: 'cli-install-test-registry',
    listAvailable: async () => [],
    listInstalled: async () => [],
    resolveSource: async (id: string) => (id === 'demo' ? source : null),
    install: async () => ({ success: false, message: 'unused' }),
    uninstall: async () => ({ success: false, message: 'unused' }),
  } as never);
  transport.plugins = withOperatorPrincipal(
    createPluginRoutes(home, logger, undefined, {
      visibility: operatorPluginVisibility(home),
      applyConfigurationMutation: undefined as never,
      settleProviderAdapterRetirements: async () => {},
    }),
  );
  transport.registry = withOperatorPrincipal(
    createRegistryRoutes(
      { getProjectHomeDir: () => home } as never,
      async () => {},
      undefined,
      undefined,
      { logger },
    ),
  );
  return {
    home,
    writeSource,
    installed: () => existsSync(join(home, 'plugins', 'demo', 'plugin.json')),
    agentInstalled: () => existsSync(join(home, 'agents', 'helper')),
  };
}

const cli = async () =>
  (await import('../../../../packages/cli/src/commands/install.js'))
    .installRegistryPlugin;

test('without a decision the server refuses the entry, so the install below lands only on the decision the CLI carries', async () => {
  const s = station();
  const refused = await transport.registry!.request('/plugins/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'demo' }),
  });
  expect(refused.ok).toBe(false);
  expect(((await refused.json()) as any).consent).toMatchObject({
    reason: 'undisclosed-contributions',
  });
  expect(s.installed()).toBe(false);
});

test('an approved preview installs the registry entry through the real installer', async () => {
  const s = station();
  const installRegistryPlugin = await cli();

  await installRegistryPlugin(
    'demo',
    { ...parsed, flags: { yes: true } },
    null,
  );

  expect(transport.calls.map((call) => call.path)).toEqual([
    '/api/plugins/preview',
    '/api/registry/plugins/install',
  ]);
  expect((transport.calls[1].body as any).consent.contentDigest).toMatch(
    /^sha256:/,
  );
  expect(s.installed()).toBe(true);
  expect(s.agentInstalled()).toBe(true);
});

test('a declined preview sends no install and activates nothing', async () => {
  const s = station();
  const installRegistryPlugin = await cli();

  await expect(
    installRegistryPlugin('demo', parsed, async () => false),
  ).rejects.toThrow('the install was not approved');

  expect(transport.calls.map((call) => call.path)).toEqual([
    '/api/plugins/preview',
  ]);
  expect(s.installed()).toBe(false);
  expect(s.agentInstalled()).toBe(false);
});

test('an entry whose content changed after the preview is refused and installs nothing', async () => {
  const s = station();
  const installRegistryPlugin = await cli();
  transport.afterPreview = () => s.writeSource('Do something else.');

  await expect(
    installRegistryPlugin('demo', { ...parsed, flags: { yes: true } }, null),
  ).rejects.toThrow();

  // Refused because the bytes differ from the ones the decision was about.
  expect(transport.answers[1]).toMatchObject({
    path: '/api/registry/plugins/install',
    status: 400,
    body: { consent: { reason: 'content' } },
  });
  expect(transport.calls.map((call) => call.path)).toEqual([
    '/api/plugins/preview',
    '/api/registry/plugins/install',
  ]);
  expect(s.installed()).toBe(false);
  expect(s.agentInstalled()).toBe(false);
});
