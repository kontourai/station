/**
 * #5995: installing a plugin gives each of its Agents that names no engine
 * the engine Station's default Agent uses, or the one picked in the install
 * preview, recorded as the person's engine choice (#5996) so an update keeps
 * it. Behind the `plugin-agent-engine-choice` Feature Preview.
 *
 * Real pieces: the preview and install routes, the real install transaction
 * and plugin Agent synchronization, and a real `ConfigLoader` reading what
 * every Agent reader sees.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import type { FeaturePreviewSelector } from '../../../services/feature-previews/feature-preview-registry.js';
import { registerPluginInstallRoutes } from '../plugin-install-routes.js';

const makeTempDir = trackTempDirs();

function fixture(options: {
  previewOn?: boolean;
  defaultConnectionId?: string | null;
}) {
  const home = makeTempDir('station-plugin-agent-engine-');
  mkdirSync(join(home, 'plugins'), { recursive: true });
  mkdirSync(join(home, 'agents'), { recursive: true });
  const state = { previewOn: options.previewOn ?? true };
  const preview = {
    select: ({
      enabled,
      disabled,
    }: {
      enabled: () => unknown;
      disabled: () => unknown;
    }) => (state.previewOn ? enabled() : disabled()),
  } as unknown as FeaturePreviewSelector;
  const routes = new Hono();
  registerPluginInstallRoutes(routes, {
    projectVisiblePlugins: () => (installed) => installed,
    agentsDir: join(home, 'agents'),
    logger: {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    } as never,
    pluginsDir: join(home, 'plugins'),
    projectHomeDir: home,
    agentEngineChoice: {
      preview,
      describe: async () => ({
        defaultConnectionId:
          options.defaultConnectionId === undefined
            ? ('claude' as never)
            : (options.defaultConnectionId as never),
        connectionIds: ['claude', 'codex'],
      }),
    },
  });
  const app = withOperatorPrincipal(routes);

  /** A plugin with one Agent naming no engine and one naming Codex. */
  const source = (version = '1.0.0') => {
    const dir = makeTempDir('station-plugin-agent-engine-source-');
    for (const slug of ['drops', 'pinned'])
      mkdirSync(join(dir, 'agents', slug), { recursive: true });
    writeFileSync(
      join(dir, 'agents', 'drops', 'agent.json'),
      JSON.stringify({ name: 'Drops', prompt: 'Drop things.' }),
    );
    writeFileSync(
      join(dir, 'agents', 'pinned', 'agent.json'),
      JSON.stringify({
        name: 'Pinned',
        prompt: 'Pinned.',
        execution: { agentConnectionId: 'codex' },
      }),
    );
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'drops-plugin',
        version,
        agents: [{ slug: 'drops' }, { slug: 'pinned' }],
      }),
    );
    return dir;
  };
  const previewOf = async (dir: string) => {
    const response = await app.request('/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: dir }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as any;
  };
  const install = async (dir: string, extra: Record<string, unknown> = {}) => {
    const preview = await previewOf(dir);
    const response = await app.request('/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: dir,
        skip: [],
        consent: {
          contentDigest: preview.contentDigest,
          grantRevision: preview.grantRevision,
          permissions: preview.permissions.required,
          dependencies: [],
        },
        ...extra,
      }),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  const engineOf = async (slug: string) =>
    (await loader.loadAgent(slug)).execution?.agentConnectionId;
  return { home, state, source, previewOf, install, engineOf };
}

const agentRow = (preview: any, slug: string) =>
  preview.components.find(
    (component: any) => component.type === 'agent' && component.id === slug,
  );

test("the preview offers the default Agent's engine only for an Agent that names none", async () => {
  const f = fixture({});
  const preview = await f.previewOf(f.source());
  expect(agentRow(preview, 'drops').engine).toEqual({
    defaultConnectionId: 'claude',
  });
  expect(agentRow(preview, 'pinned').engine).toBeUndefined();
  f.state.previewOn = false;
  expect(agentRow(await f.previewOf(f.source()), 'drops').engine).toBe(
    undefined,
  );
});

test("an install puts an Agent that names no engine on the default Agent's engine, and an update keeps it", async () => {
  const f = fixture({});
  const installed = await f.install(f.source());
  expect(installed.status).toBe(200);
  expect(await f.engineOf('drops')).toBe('claude');
  expect(await f.engineOf('pinned')).toBe('codex');
  // The plugin's own definition is unchanged; the choice is the person's.
  expect(
    JSON.parse(
      readFileSync(join(f.home, 'agents', 'drops', 'agent.json'), 'utf-8'),
    ).execution,
  ).toBeUndefined();
  // Recorded, the choice is no longer offered and an update keeps it.
  expect(agentRow(await f.previewOf(f.source('1.1.0')), 'drops').engine).toBe(
    undefined,
  );
  expect((await f.install(f.source('1.1.0'))).status).toBe(200);
  expect(await f.engineOf('drops')).toBe('claude');
});

test('the engine picked in the preview wins over the default', async () => {
  const f = fixture({});
  expect(
    (await f.install(f.source(), { agentEngines: { drops: 'codex' } })).status,
  ).toBe(200);
  expect(await f.engineOf('drops')).toBe('codex');
});

test('an engine that is not an enabled connection is refused before anything installs', async () => {
  const f = fixture({});
  const refused = await f.install(f.source(), {
    agentEngines: { drops: 'gone' },
  });
  expect(refused.status).toBe(400);
  expect(existsSync(join(f.home, 'agents', 'drops'))).toBe(false);
});

test('with no engine to offer, the Agent stays on Station engine as before', async () => {
  const f = fixture({ defaultConnectionId: null });
  expect((await f.install(f.source())).status).toBe(200);
  expect(await f.engineOf('drops')).toBeUndefined();
  expect(existsSync(join(f.home, 'plugin-agent-overrides.json'))).toBe(false);
});

test('with the preview off, nothing is chosen or recorded', async () => {
  const f = fixture({ previewOn: false });
  expect(
    (await f.install(f.source(), { agentEngines: { drops: 'codex' } })).status,
  ).toBe(200);
  expect(await f.engineOf('drops')).toBeUndefined();
});
