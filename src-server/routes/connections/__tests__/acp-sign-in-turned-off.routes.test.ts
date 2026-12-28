import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ACPConnectionConfig } from '@kontourai/station-contracts/acp';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { installationsFixture } from '../../../__test-utils__/installations-fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  loadOrCreateAgentRegistry,
  registerEngineConnection,
} from '../../../domain/agent-registry.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { BUILTIN_ACP_ENGINES } from '../../../providers/llm/builtin-acp-engines.js';
import {
  clearAll,
  registerACPConnectionRegistryProvider,
} from '../../../providers/registries/registry.js';
import {
  resetEngineAuthStatus,
  setEngineStatusTestHooks,
} from '../../../services/acp/engine-auth-status.js';
import { EngineSignInService } from '../../../services/acp/engine-sign-in.js';
import { createACPSignInRoutes } from '../acp-sign-in.js';

/**
 * Opening an engine page mounts the sign-in panel, which asks for the
 * connection's sign-in status on its own. The status answer comes from the
 * engine's own status command, so that read runs it only for a connection that
 * is added and turned on. A runner that records every command it is asked to
 * run stands in for the engine.
 */
const makeTempDir = trackTempDirs();

beforeEach(() => {
  registerACPConnectionRegistryProvider(
    { listAvailable: () => BUILTIN_ACP_ENGINES.map((entry) => ({ ...entry })) },
    'builtin-acp-connections',
    true,
  );
});
afterEach(() => {
  clearAll();
  resetEngineAuthStatus();
  setEngineStatusTestHooks({});
});

async function panel(input: {
  enabled: boolean;
  registered: boolean;
  acpEnabled?: boolean;
}) {
  const loader = new ConfigLoader({
    projectHomeDir: makeTempDir('station-sign-in-off-'),
  });
  // A file the lookup resolves; the runner below stands in for running it.
  const program = join(makeTempDir('station-sign-in-off-bin-'), 'cursor-agent');
  writeFileSync(program, '#!/bin/sh\n');
  chmodSync(program, 0o755);
  // Stamps the home's schema before anything else is written into it.
  await loadOrCreateAgentRegistry(loader);
  const cursor: ACPConnectionConfig = {
    id: 'cursor',
    name: 'Cursor',
    command: program,
    args: [],
    enabled: input.enabled,
  };
  await loader.saveACPConfig({ connections: [cursor] } as never);
  if (input.acpEnabled === false)
    await loader.updateAppConfig({
      agentConnections: { acp: { enabled: false } },
    });
  if (input.registered) await registerEngineConnection(loader, 'cursor');
  const ran: string[] = [];
  setEngineStatusTestHooks({
    runner: async (command, args) => {
      ran.push([command, ...args].join(' '));
      return {
        stdout: JSON.stringify({ isAuthenticated: true }),
        stderr: '',
        code: 0,
      };
    },
  });
  const routes = createACPSignInRoutes({
    ctx: { configLoader: loader },
    service: new EngineSignInService({
      terminal: {
        open: async () => ({ terminalId: 't', exited: new Promise(() => {}) }),
        close: async () => undefined,
      },
    }),
    installations: installationsFixture(makeTempDir('installations-')),
  });
  const read = async () => {
    const response = await routes.request('/connections/cursor/sign-in');
    return {
      status: response.status,
      body: (await response.json()) as {
        data: { status: { state: string; source: string } };
      },
    };
  };
  return { read, ran };
}

describe('the ACP sign-in panel read', () => {
  test('a turned-off connection starts nothing and answers from what is recorded', async () => {
    const { read, ran } = await panel({ enabled: false, registered: true });
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(ran).toEqual([]);
    expect(body.data.status).toMatchObject({ state: 'unknown' });
    expect(body.data.status.source).not.toBe('status-command');
  });

  test('a connection saved but never registered starts nothing', async () => {
    const { read, ran } = await panel({ enabled: true, registered: false });
    expect((await read()).status).toBe(200);
    expect(ran).toEqual([]);
  });

  test('a connection under a turned-off ACP switch starts nothing', async () => {
    const { read, ran } = await panel({
      enabled: true,
      registered: true,
      acpEnabled: false,
    });
    expect((await read()).status).toBe(200);
    expect(ran).toEqual([]);
  });

  test('an added, turned-on connection is still asked', async () => {
    const { read, ran } = await panel({ enabled: true, registered: true });
    const { body } = await read();
    expect(ran).toHaveLength(1);
    expect(body.data.status).toMatchObject({
      state: 'authenticated',
      source: 'status-command',
    });
  });
});
