/**
 * #5996: the engine and model a person picks for a plugin-contributed Agent
 * are kept outside the plugin's directory, so a plugin update keeps them,
 * while the author's prompt still updates. The entry is scoped to the plugin
 * it was recorded for: another plugin later contributing the slug does not
 * inherit it.
 *
 * Real pieces: the Agent routes behind the runtime auth boundary, a real
 * `AgentService` over a real `ConfigLoader` and home directory, and the real
 * plugin Agent synchronization an install, update and removal run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { capturePluginAgentInvocation } from '../../../domain/config-loader-agents.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import { synchronizePluginAgentDefinitions } from '../../../services/plugins/plugin-install-transaction.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createAgentRoutes } from '../agents.js';

const makeTempDir = trackTempDirs();
afterEach(() => {
  vi.unstubAllEnvs();
});

const SLUG = 'drops';
const PLUGIN = 'drops-plugin';

async function fixture() {
  vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
  const root = makeTempDir('station-plugin-agent-engine-');
  const home = join(root, 'station');
  const agentsDir = join(home, 'agents');
  mkdirSync(agentsDir, { recursive: true });
  let previous: { name: string; version: string; agents: unknown[] } | null =
    null;

  /** Install or update `plugin` with this copy of the Agent, for real. */
  const publish = async (
    plugin: string,
    agent: Record<string, unknown> | null,
  ) => {
    const pluginDir = join(root, `package-${plugin}-${Date.now()}`);
    mkdirSync(join(pluginDir, 'agents', SLUG), { recursive: true });
    if (agent)
      writeFileSync(
        join(pluginDir, 'agents', SLUG, 'agent.json'),
        JSON.stringify(agent),
      );
    const manifest = {
      name: plugin,
      version: '1',
      agents: agent ? [{ slug: SLUG }] : [],
    };
    await synchronizePluginAgentDefinitions({
      agentsDir,
      pluginDir,
      pluginName: plugin,
      projectHomeDir: home,
      manifest: manifest as never,
      previousManifest: previous as never,
    });
    previous = manifest;
  };
  await publish(PLUGIN, {
    name: 'Drops',
    prompt: 'Version one.',
    model: 'author-model',
    execution: { modelId: 'author-model', approvalMode: 'ask' },
  });

  const configLoader = new ConfigLoader({ projectHomeDir: home });
  const agentService = new AgentService(
    configLoader,
    { findLayoutsUsingAgent: () => [] } as never,
    new Map(),
    new Map(),
    new Map(),
    { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  );
  const security = new EnvironmentSecurityService({
    homeDir: join(root, 'security'),
  });
  const operator = await security.initialize();
  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger: createLogger({ name: 'plugin-agent-engine', level: 'error' }),
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate, request) =>
        request !== undefined &&
        security.authorizeCredential(candidate, request),
      recognizeCredential: (candidate) => security.verifyCredential(candidate),
      resolveGrantedScope: (candidate) =>
        security.resolveGrantedScope(candidate),
      resolveCredentialAuthority: (candidate) =>
        security.verifyOperatorCredential(candidate)
          ? 'operator-credential'
          : undefined,
      resolveCredentialDeviceId: () => undefined,
      resolveCredentialLocality: (candidate) =>
        security.credentialLocality(candidate),
      resolveCredentialMintKind: (candidate) =>
        security.credentialMintKind(candidate),
      allowedOrigins: [],
    },
  });
  app.route(
    '/api/agents',
    createAgentRoutes(
      agentService,
      { listSkills: () => [] } as never,
      (async (operation: (begin: () => void) => Promise<unknown>) =>
        operation(() => undefined)) as never,
      () => undefined,
    ),
  );

  const put = async (body: unknown) => {
    const res = await app.request(`/api/agents/${SLUG}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${operator.credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  /** What every reader, the catalog and a session start see. */
  const effective = () => configLoader.loadAgent(SLUG);
  const onDisk = () =>
    JSON.parse(readFileSync(join(agentsDir, SLUG, 'agent.json'), 'utf-8'));

  return { home, publish, put, effective, onDisk };
}

test('a reviewed policy checks the operator model before changing a plugin approval override', async () => {
  const f = await fixture();
  expect(
    (
      await f.put({
        execution: { modelId: 'operator-model', approvalMode: 'ask' },
      })
    ).status,
  ).toBe(200);
  const sharedTurns = {
    version: 'station.agent-shared-turns/v1',
    mode: 'model-only',
    allowedModelIds: ['writer:latest'],
  };
  const authored = {
    modelId: 'author-model',
    approvalMode: 'ask',
    sharedTurns,
  };
  await f.publish(PLUGIN, {
    name: 'Drops',
    prompt: 'Version two.',
    execution: authored,
  });
  const edit = (modelId: string) =>
    f.put({
      execution: { modelId, sharedTurns },
      editorSave: { expectedSharedTurns: sharedTurns },
    });
  expect((await edit('stale')).status).toBe(409);
  expect((await f.effective()).execution?.approvalMode).toBe('ask');
  expect((await edit('operator-model')).status).toBe(200);
  expect((await f.effective()).execution).toEqual({
    approvalMode: 'connection-default',
    modelId: 'operator-model',
    sharedTurns,
  });
  expect(f.onDisk().execution).toEqual(authored);
});

test("a plugin update keeps the person's engine and model and still updates the author's prompt", async () => {
  const f = await fixture();
  const saved = await f.put({
    prompt: 'Version one.',
    model: 'sonnet',
    // The editor resends the approval default it was shown.
    execution: {
      agentConnectionId: 'claude',
      modelId: 'sonnet',
      approvalMode: 'ask',
    },
  });
  expect(saved.status).toBe(200);
  expect(saved.body.data.execution).toMatchObject({
    agentConnectionId: 'claude',
    modelId: 'sonnet',
  });
  // The plugin's own file keeps the author's values and execution block.
  expect(f.onDisk().model).toBe('author-model');
  expect(f.onDisk().execution).toEqual({
    modelId: 'author-model',
    approvalMode: 'ask',
  });
  const store = JSON.parse(
    readFileSync(join(f.home, 'plugin-agent-overrides.json'), 'utf-8'),
  );
  expect(store.agents[SLUG]).toEqual({
    plugin: PLUGIN,
    execution: { agentConnectionId: 'claude', modelId: 'sonnet' },
    model: 'sonnet',
  });

  await f.publish(PLUGIN, {
    name: 'Drops',
    prompt: 'Version two.',
    model: 'author-model-2',
    execution: { modelId: 'author-model-2', approvalMode: 'ask' },
  });
  const after = await f.effective();
  expect(after.prompt).toBe('Version two.');
  expect(after.model).toBe('sonnet');
  expect(after.execution).toEqual({
    agentConnectionId: 'claude',
    modelId: 'sonnet',
    approvalMode: 'ask',
  });
  // A session start reads the same choice.
  const captured = await capturePluginAgentInvocation(f.home, SLUG, PLUGIN);
  expect(captured.read().execution?.agentConnectionId).toBe('claude');
});

test('an unrelated save resends the shown engine and pins nothing', async () => {
  const f = await fixture();
  const res = await f.put({
    description: 'Mine',
    model: 'author-model',
    execution: { modelId: 'author-model', approvalMode: 'ask' },
  });
  expect(res.status).toBe(200);
  expect(existsSync(join(f.home, 'plugin-agent-overrides.json'))).toBe(false);
  await f.publish(PLUGIN, {
    name: 'Drops',
    prompt: 'Version two.',
    model: 'author-model-2',
    execution: { modelId: 'author-model-2' },
  });
  const after = await f.effective();
  expect(after.model).toBe('author-model-2');
  expect(after.execution?.modelId).toBe('author-model-2');
});

test("moving the Agent onto Station's engine survives an update that names one", async () => {
  const f = await fixture();
  expect(
    (await f.put({ execution: { agentConnectionId: 'codex' } })).status,
  ).toBe(200);
  expect((await f.put({ execution: null })).status).toBe(200);
  await f.publish(PLUGIN, {
    name: 'Drops',
    prompt: 'Version two.',
    execution: { agentConnectionId: 'claude', modelId: 'author-model-2' },
  });
  const after = await f.effective();
  expect(after.execution?.agentConnectionId).toBeUndefined();
  expect(after.execution?.modelId).toBeUndefined();
});

test('after the plugin is removed, another plugin contributing the Agent does not inherit the choice', async () => {
  const f = await fixture();
  expect(
    (
      await f.put({
        model: 'sonnet',
        execution: { agentConnectionId: 'claude', modelId: 'sonnet' },
      })
    ).status,
  ).toBe(200);
  await f.publish(PLUGIN, null);
  await expect(f.effective()).rejects.toThrow(/not found/);
  await f.publish('another-plugin', {
    name: 'Drops',
    prompt: 'Someone else.',
    model: 'their-model',
    execution: { modelId: 'their-model' },
  });
  const after = await f.effective();
  expect(after.model).toBe('their-model');
  expect(after.execution).toEqual({ modelId: 'their-model' });
});
