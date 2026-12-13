/**
 * #6085: a registry install (Apps › Discover) and a plugin update give a
 * contributed Agent that names no engine the same engine a direct install
 * does (#5995): the registry install takes the preview's pick or the engine
 * Station's default Agent uses; an update gives that default to an Agent it
 * adds, and leaves Agents that were already installed, and any recorded
 * choice (#5996), as they were. Behind the `plugin-agent-engine-choice`
 * Feature Preview.
 *
 * Real pieces: the preview, registry install and update routes as the
 * runtime composes them, the real install transaction, a real Git pull for
 * the update and plugin Agent synchronization, and a real `ConfigLoader`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { writePluginAgentEngineOverride } from '../../../domain/plugin-agent-operator-overrides.js';
import {
  clearAll,
  registerPluginRegistryProvider,
} from '../../../providers/registries/registry.js';
import type { FeaturePreviewSelector } from '../../../services/feature-previews/feature-preview-registry.js';
import { PluginVisibilityService } from '../../../services/plugins/plugin-visibility-service.js';
import { createPluginRoutes } from '../plugins.js';
import { createRegistryRoutes } from '../registry.js';
import { TEST_OPERATOR_PRINCIPAL } from './plugin-visibility-test-support.js';

const makeTempDir = trackTempDirs();
afterEach(() => clearAll());

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as never;

function git(cwd: string, ...args: string[]) {
  execFileSync(
    'git',
    [
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'user.name=Fixture',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, stdio: 'ignore', windowsHide: true },
  );
}

/** Writes plugin `demo` declaring `slugs`, each Agent naming no engine. */
function writePlugin(dir: string, version: string, slugs: string[]) {
  for (const slug of slugs) {
    mkdirSync(join(dir, 'agents', slug), { recursive: true });
    writeFileSync(
      join(dir, 'agents', slug, 'agent.json'),
      JSON.stringify({ name: slug, prompt: `Be ${slug}.` }),
    );
  }
  writeFileSync(
    join(dir, 'plugin.json'),
    JSON.stringify({
      name: 'demo',
      version,
      agents: slugs.map((slug) => ({ slug })),
    }),
  );
}

function harness() {
  const home = makeTempDir('station-plugin-agent-engine-registry-');
  ensureStationHomeSchemaSync(home);
  mkdirSync(join(home, 'plugins'), { recursive: true });
  mkdirSync(join(home, 'agents'), { recursive: true });
  const source = join(home, 'source-demo');
  const state = { previewOn: true };
  const agentEngineChoice = {
    preview: {
      select: ({
        enabled,
        disabled,
      }: {
        enabled: () => unknown;
        disabled: () => unknown;
      }) => (state.previewOn ? enabled() : disabled()),
    } as unknown as FeaturePreviewSelector,
    describe: async () => ({
      defaultConnectionId: 'claude' as never,
      connectionIds: ['claude', 'codex'],
    }),
  };
  const app = withOperatorPrincipal(
    createPluginRoutes(home, logger, undefined, {
      visibility: {
        service: new PluginVisibilityService(home),
        resolvePrincipal: () => TEST_OPERATOR_PRINCIPAL,
        listKnownPrincipals: () => [],
      },
      applyConfigurationMutation: undefined as never,
      settleProviderAdapterRetirements: async () => {},
      agentEngineChoice,
    }),
  );
  const registryApp = withOperatorPrincipal(
    createRegistryRoutes(
      { getProjectHomeDir: () => home } as never,
      async () => {},
      undefined,
      undefined,
      { logger, agentEngineChoice },
    ),
  );
  const post = (target: typeof app, path: string, body?: unknown) =>
    target.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  return {
    home,
    source,
    state,
    app,
    /** Lists `demo` in a registry, served from `source`. */
    listInRegistry(slugs: string[]) {
      writePlugin(source, '1.0.0', slugs);
      registerPluginRegistryProvider({
        registryKey: 'engine-test-registry',
        listAvailable: async () => [],
        listInstalled: async () => [],
        resolveSource: async (id: string) => (id === 'demo' ? source : null),
        install: async () => ({ success: false, message: 'unused' }),
        uninstall: async () => ({ success: false, message: 'unused' }),
      } as never);
    },
    /** Discover's flow: preview by registry id, then install from it. */
    async registryInstall(extra: Record<string, unknown> = {}) {
      const preview = (await (
        await post(app, '/preview', { registryId: 'demo' })
      ).json()) as any;
      const response = await post(registryApp, '/plugins/install', {
        id: 'demo',
        consent: {
          permissions: preview.permissions.required,
          contentDigest: preview.contentDigest,
          grantRevision: preview.grantRevision,
          registryTrustRevision: preview.registryTrustRevision,
          dependencies: [],
        },
        ...extra,
      });
      return { status: response.status, body: (await response.json()) as any };
    },
    /** `demo` installed from a Git source, which Update pulls. */
    async installFromGit(slugs: string[]) {
      writePlugin(source, '1.0.0', slugs);
      git(source, 'init', '-q', '-b', 'main');
      git(source, 'add', '.');
      git(source, 'commit', '-q', '-m', 'initial');
      const preview = (await (
        await post(app, '/preview', { source })
      ).json()) as any;
      const response = await post(app, '/install', {
        source,
        skip: [],
        consent: {
          contentDigest: preview.contentDigest,
          grantRevision: preview.grantRevision,
          permissions: preview.permissions.required,
          dependencies: [],
        },
      });
      expect(response.status, JSON.stringify(await response.json())).toBe(200);
      // The installed copy keeps the source's history; track it so Update's
      // `git pull --ff-only` has an upstream, as a cloned plugin does.
      const installed = join(home, 'plugins', 'demo');
      git(installed, 'remote', 'add', 'origin', source);
      git(installed, 'fetch', '-q', 'origin');
      git(installed, 'branch', '--set-upstream-to=origin/main', 'main');
    },
    async update(slugs: string[]) {
      writePlugin(source, '1.1.0', slugs);
      git(source, 'add', '.');
      git(source, 'commit', '-q', '-m', 'update');
      const response = await post(app, '/demo/update');
      return { status: response.status, body: (await response.json()) as any };
    },
    async engineOf(slug: string) {
      return (await loader.loadAgent(slug)).execution?.agentConnectionId;
    },
  };
}

test("a registry install puts an Agent that names no engine on the default Agent's engine", async () => {
  const h = harness();
  h.listInRegistry(['drops']);
  const installed = await h.registryInstall();
  expect(installed.status, JSON.stringify(installed.body)).toBe(200);
  expect(await h.engineOf('drops')).toBe('claude');
});

test('a registry install honors the engine picked in the preview', async () => {
  const h = harness();
  h.listInRegistry(['drops', 'other']);
  const installed = await h.registryInstall({
    agentEngines: { drops: 'codex', other: null },
  });
  expect(installed.status, JSON.stringify(installed.body)).toBe(200);
  expect(await h.engineOf('drops')).toBe('codex');
  // `null` is Station's own engine, recorded as the choice.
  expect(await h.engineOf('other')).toBeUndefined();
});

test('a registry install refuses an engine that is not an enabled connection before installing', async () => {
  const h = harness();
  h.listInRegistry(['drops']);
  const refused = await h.registryInstall({ agentEngines: { drops: 'gone' } });
  expect(refused.status).toBe(400);
  expect(existsSync(join(h.home, 'agents', 'drops'))).toBe(false);
});

test('a registry install keeps an engine choice already recorded for the Agent', async () => {
  const h = harness();
  h.listInRegistry(['drops']);
  writePluginAgentEngineOverride(h.home, 'drops', 'demo', {
    execution: { agentConnectionId: 'codex' as never },
  });
  expect((await h.registryInstall()).status).toBe(200);
  expect(await h.engineOf('drops')).toBe('codex');
});

test('with the preview off, a registry install chooses nothing', async () => {
  const h = harness();
  h.state.previewOn = false;
  h.listInRegistry(['drops']);
  expect(
    (await h.registryInstall({ agentEngines: { drops: 'codex' } })).status,
  ).toBe(200);
  expect(await h.engineOf('drops')).toBeUndefined();
});

test('an update gives an Agent it adds the default engine and leaves installed Agents and recorded choices alone', async () => {
  const h = harness();
  // Installed before the preview was on: neither Agent has a choice.
  h.state.previewOn = false;
  await h.installFromGit(['kept', 'chosen']);
  // The person picked Codex for `chosen` under Agents.
  writePluginAgentEngineOverride(h.home, 'chosen', 'demo', {
    execution: { agentConnectionId: 'codex' as never },
  });
  h.state.previewOn = true;
  const updated = await h.update(['kept', 'chosen', 'added']);
  expect(updated.status, JSON.stringify(updated.body)).toBe(200);
  expect(await h.engineOf('added')).toBe('claude');
  expect(await h.engineOf('chosen')).toBe('codex');
  // Already installed without a choice: the update does not move it.
  expect(await h.engineOf('kept')).toBeUndefined();
});

test('with the preview off, an update chooses nothing for an Agent it adds', async () => {
  const h = harness();
  h.state.previewOn = false;
  await h.installFromGit(['kept']);
  const updated = await h.update(['kept', 'added']);
  expect(updated.status, JSON.stringify(updated.body)).toBe(200);
  expect(await h.engineOf('added')).toBeUndefined();
});
