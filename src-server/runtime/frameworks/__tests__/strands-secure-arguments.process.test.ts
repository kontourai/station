/**
 * #6081: the Strands runtime starts configured stdio MCP servers with the
 * managed launcher's secure-argument handling.
 *
 * Every case drives the real `loadStrandsTools` caller against a real child
 * (`__fixtures__/strands-argv-recorder-mcp.mjs`, which marks that it started
 * and answers its argv through its one tool), so what is asserted is the argv
 * the operating system actually delivered and the status, metadata and logs
 * the loader actually produced.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import {
  MISSING_TOOL_SERVER_ARGUMENT_VALUE,
  TOOL_SERVER_ARGUMENTS_UNVERIFIED,
  UNSAVED_TOOL_SERVER_SECURE_FIELD,
} from '@kontourai/station-contracts/tool-server-arguments';
import {
  type ChildWorkloadLaunch,
  installChildWorkloadLauncher,
} from '@kontourai/station-shared/child-workload';
import {
  connectMCP,
  MCPLocalConnectionCustody,
  withMCPChildEnvironment,
} from '@kontourai/station-shared/mcp';
import { McpClient } from '@strands-agents/sdk';
import { afterEach, expect, test, vi } from 'vitest';
import { failFixtureArgumentUrlIteration } from '../../../../packages/contracts/src/__tests__/tool-server-arguments.fixture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createCustodiedStrandsClient } from '../strands-mcp-custody.js';
import {
  destroyStrandsAgentTools,
  loadStrandsTools,
} from '../strands-tool-loader.js';

const makeTempDir = trackTempDirs();
const recorder = fileURLToPath(
  new URL('./__fixtures__/strands-argv-recorder-mcp.mjs', import.meta.url),
);
// Assembled at runtime so the fixture never reads as a stored credential.
const resolvedValue = ['fx', 'strands', 'resolved', 'Value', '123'].join('-');
const placeholder = '$' + '{FIXTURE_TOKEN}';

const owned: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const release of owned.splice(0).reverse()) await release();
  installChildWorkloadLauncher(() => undefined);
});

/**
 * A pass-through workload launcher, standing in for the server's managed
 * scope launcher: it records what it was asked to prepare and when the
 * workload it prepared was closed.
 */
function recordingLauncher() {
  const prepared: Array<{ command: string; args: readonly string[] }> = [];
  const closed = vi.fn(async () => {});
  installChildWorkloadLauncher((command, args, env): ChildWorkloadLaunch => {
    prepared.push({ command, args: [...args] });
    return {
      command,
      args: [...args],
      env,
      started: () => {},
      close: closed,
    };
  });
  return { prepared, closed };
}

function loader(def: Record<string, unknown>) {
  const custody = new MCPLocalConnectionCustody();
  const state = {
    mcpClients: new Map<string, McpClient>(),
    agentMcpClients: new Map<string, string[]>(),
  };
  const logger = {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };
  const opts = {
    serverPort: 41031,
    mcpCustody: custody,
    configLoader: { loadIntegration: vi.fn(async () => def) } as never,
    mcpConnectionStatus: new Map<
      string,
      { connected: boolean; error?: string }
    >(),
    integrationMetadata: new Map(),
    toolNameMapping: new Map(),
    toolNameReverseMapping: new Map(),
    logger,
  };
  owned.push(async () => {
    await destroyStrandsAgentTools('fixture-agent', state);
    expect((await custody.shutdown()).state).toBe('settled');
  });
  const run = () =>
    loadStrandsTools({
      slug: 'fixture-agent',
      spec: { tools: { mcpServers: ['fixture'], available: ['*'] } } as never,
      opts: opts as never,
      state,
    });
  /** Everything the loader reported: status, metadata and every log call. */
  const reported = () =>
    inspect(
      {
        status: [...opts.mcpConnectionStatus],
        metadata: [...opts.integrationMetadata],
        logs: Object.values(logger).map((entry) => entry.mock.calls),
      },
      { depth: 12, showHidden: true },
    );
  return { run, state, opts, reported };
}

/** The argv the child received, as its one tool answers it. */
async function deliveredArgv(tools: readonly { execute?: unknown }[]) {
  expect(tools).toHaveLength(1);
  const result = (await (
    tools[0]!.execute as (input: unknown) => Promise<unknown>
  )({})) as { content: Array<{ text: string }> };
  return JSON.parse(result.content[0]!.text) as string[];
}

function recorderDefinition(
  marker: string,
  env: Record<string, string>,
  extraArgs: string[] = [],
) {
  return {
    id: 'fixture',
    kind: 'mcp',
    transport: 'stdio',
    command: process.execPath,
    args: [recorder, marker, ...extraArgs, placeholder],
    storedEnvNames: ['FIXTURE_TOKEN'],
    env,
  };
}

test('a secure reference resolves in the child argv while the definition, status and logs keep the placeholder', async () => {
  const marker = join(makeTempDir('strands-secure-arg-'), 'argv.json');
  const def = recorderDefinition(marker, { FIXTURE_TOKEN: resolvedValue });
  const stored = structuredClone(def);
  const { run, state, opts, reported } = loader(def);

  const tools = await run();

  expect(opts.mcpConnectionStatus.get('fixture')).toEqual({ connected: true });
  expect(state.mcpClients.has('fixture')).toBe(true);
  // The stored definition is untouched, and nothing the loader reported
  // while connecting carries the value.
  expect(def).toEqual(stored);
  expect(reported()).not.toContain(resolvedValue);
  // The operating system delivered the resolved value to the child, which
  // answers its argv through its one tool over the real connection.
  expect(await deliveredArgv(tools)).toEqual([resolvedValue]);
});

test.each([
  { label: 'missing', env: {} as Record<string, string> },
  { label: 'empty', env: { FIXTURE_TOKEN: '' } },
])(
  'a $label secure value starts no child and reports the Station-owned recovery message',
  async ({ env }) => {
    // An inherited value of the same name must never stand in for it.
    vi.stubEnv('FIXTURE_TOKEN', resolvedValue);
    const marker = join(makeTempDir('strands-secure-missing-'), 'argv.json');
    const { run, state, opts, reported } = loader(
      recorderDefinition(marker, env),
    );

    expect(await run()).toEqual([]);

    expect(existsSync(marker)).toBe(false);
    expect(state.mcpClients.size).toBe(0);
    expect(opts.mcpConnectionStatus.get('fixture')).toEqual({
      connected: false,
      error: MISSING_TOOL_SERVER_ARGUMENT_VALUE,
    });
    expect(reported()).not.toContain(resolvedValue);
  },
);

test('a classification failure starts no child and reports the Station-owned recovery message', async () => {
  const marker = join(makeTempDir('strands-secure-unverified-'), 'argv.json');
  const { run, state, opts, reported } = loader(
    recorderDefinition(marker, { FIXTURE_TOKEN: resolvedValue }, [
      'https://example.test/?fixture-fault=1',
    ]),
  );
  const parser = failFixtureArgumentUrlIteration();
  try {
    expect(await run()).toEqual([]);
  } finally {
    parser.mockRestore();
  }

  expect(existsSync(marker)).toBe(false);
  expect(state.mcpClients.size).toBe(0);
  expect(opts.mcpConnectionStatus.get('fixture')).toEqual({
    connected: false,
    error: TOOL_SERVER_ARGUMENTS_UNVERIFIED,
  });
  expect(reported()).not.toContain(resolvedValue);
});

test('a reference to a declared secure field that was never saved starts no child and reports the Station message, as the managed launch does', async () => {
  // A reviewed create before its secrets are saved, or an import: the
  // argument names a field the definition declares as required, and no value
  // was ever stored. An inherited value of the same name must not fill it.
  vi.stubEnv('FIXTURE_TOKEN', resolvedValue);
  const workload = recordingLauncher();
  const marker = join(makeTempDir('strands-secure-unsaved-'), 'argv.json');
  const def = {
    id: 'fixture',
    kind: 'mcp',
    transport: 'stdio',
    command: process.execPath,
    args: [recorder, marker, placeholder],
    requiredEnvNames: ['FIXTURE_TOKEN'],
  };
  const { run, state, opts, reported } = loader(def);

  expect(await run()).toEqual([]);

  expect(existsSync(marker)).toBe(false);
  expect(workload.prepared).toEqual([]);
  expect(state.mcpClients.size).toBe(0);
  expect(opts.mcpConnectionStatus.get('fixture')).toEqual({
    connected: false,
    error: UNSAVED_TOOL_SERVER_SECURE_FIELD,
  });
  expect(reported()).not.toContain(resolvedValue);

  // The managed launch refuses the same definition with the same error.
  const managed = await connectMCP(
    withMCPChildEnvironment(def as never, undefined),
    { singleStdioProcess: true },
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(managed).toMatchObject({ message: UNSAVED_TOOL_SERVER_SECURE_FIELD });
  expect(existsSync(marker)).toBe(false);
  expect(workload.prepared).toEqual([]);
});

test('the Strands custody prepares the workload for the resolved argv and still retires it with the transport', async () => {
  const workload = recordingLauncher();
  const marker = join(makeTempDir('strands-secure-workload-'), 'argv.json');
  const { run, state, opts } = loader(
    recorderDefinition(marker, { FIXTURE_TOKEN: resolvedValue }),
  );

  const tools = await run();

  expect(opts.mcpConnectionStatus.get('fixture')).toEqual({ connected: true });
  expect(workload.prepared).toEqual([
    {
      command: process.execPath,
      args: [recorder, marker, resolvedValue],
    },
  ]);
  expect(await deliveredArgv(tools)).toEqual([resolvedValue]);
  expect(workload.closed).not.toHaveBeenCalled();
  await destroyStrandsAgentTools('fixture-agent', state);
  expect(workload.closed).toHaveBeenCalled();
});

test('a missing secure value prepares no workload', async () => {
  const workload = recordingLauncher();
  const marker = join(makeTempDir('strands-secure-no-workload-'), 'argv.json');
  const { run, opts } = loader(recorderDefinition(marker, {}));

  await run();

  expect(opts.mcpConnectionStatus.get('fixture')?.error).toBe(
    MISSING_TOOL_SERVER_ARGUMENT_VALUE,
  );
  expect(workload.prepared).toEqual([]);
  expect(existsSync(marker)).toBe(false);
});

test('a failed spawn through the custody client names no argv and carries no resolved value', async () => {
  const custody = new MCPLocalConnectionCustody();
  owned.push(async () => {
    expect((await custody.shutdown()).state).toBe('settled');
  });
  const home = makeTempDir('strands-secure-spawn-error-');
  const args = [`Authorization: Bearer ${placeholder}`];
  const client = createCustodiedStrandsClient(
    custody.acquire('fixture', 'managed'),
    { command: join(home, 'no-program'), args },
    undefined,
    { names: ['FIXTURE_TOKEN'], values: { FIXTURE_TOKEN: resolvedValue } },
  );

  const failure = await client.listTools().then(
    () => undefined,
    (error: unknown) => error,
  );

  expect(failure).toBeInstanceOf(Error);
  const seen = inspect(failure, { depth: 12, showHidden: true });
  expect(seen).toContain('Could not start the tool server program.');
  expect(seen).not.toContain(resolvedValue);
  expect(seen).not.toContain('spawnargs');
  expect(args).toEqual([`Authorization: Bearer ${placeholder}`]);
});
