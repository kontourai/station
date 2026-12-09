import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MCPLocalConnectionCustody } from '@kontourai/station-shared/mcp';
import { ToolServerCredentialStore } from '@kontourai/station-shared/tool-server-credential-store';
import { expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { loadAgentTools } from '../../../runtime/mcp/mcp-manager.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { createMCPToolProvenanceGeneration } from '../../../services/orchestration/mcp-tool-provenance.js';
import { createSessionAgentResolver } from '../../../services/orchestration/session-agent-resolution.js';
import { MCPService } from '../../../services/plugins/mcp-service.js';
import { createToolRoutes } from '../tools.js';

const makeTempDir = trackTempDirs();

test('reviewed create stays off, reserves the id, writes secrets separately, and only delivers tools after explicit activation', async () => {
  const home = makeTempDir('reviewed-tool-intake-');
  const loader = new ConfigLoader({ projectHomeDir: home });
  const custody = new MCPLocalConnectionCustody();
  const configs = new Map();
  const status = new Map();
  const metadata = new Map();
  const toolNames = new Map();
  const logger = {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };
  const service = new MCPService(
    loader,
    configs,
    status,
    metadata,
    new Map(),
    toolNames,
    logger,
    undefined,
    0,
    undefined,
    undefined,
    custody,
  );
  let attachmentId: string | undefined;
  const attachedAgent = () => ({
    name: 'Fixture Agent',
    prompt: '',
    tools: {
      mcpServers: ['fixture-tool'],
      mcpServerInstances: attachmentId
        ? { 'fixture-tool': attachmentId }
        : undefined,
    },
  });
  const loadTools = () =>
    loadAgentTools(
      'fixture-agent',
      attachedAgent(),
      loader,
      configs,
      status,
      metadata,
      toolNames,
      new Map(),
      logger,
      0,
      createMCPToolProvenanceGeneration(),
      undefined,
      custody,
    );
  let activeTools: Awaited<ReturnType<typeof loadTools>> = [];
  let operator = true;
  const app = createToolRoutes(
    service,
    async () => {
      activeTools = await loadTools();
    },
    {
      async authorizeOperator() {
        if (!operator) throw new Error('Operator required');
      },
    },
  );
  const request = (path: string, body?: unknown, method = 'POST') => {
    const request = new Request(`http://station.test${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (operator)
      setRuntimeAuthenticatedRequestPrincipal(request, {
        kind: 'credential',
        authority: 'operator-credential',
        credential: 'fixture-operator',
        source: 'bearer',
      });
    return app.fetch(request);
  };
  const marker = join(home, 'starts');
  const fixture = join(home, 'tool.cjs');
  await writeFile(
    fixture,
    `
const { appendFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
appendFileSync(process.argv[2], String(process.pid) + '\\n');
const ok = process.env.STATION_FIXTURE_INHERITED === 'fixture-inherited-value' &&
  process.env.STATION_FIXTURE_SECURE === 'fixture-secure-value';
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  let result = {};
  if (message.method === 'initialize') {
    result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
  } else if (message.method === 'tools/list') {
    if (process.env.STATION_FIXTURE_CHECK_REFUSAL) {
      const error = { code: -32603, message: 'private-fixture-diagnostic-sentinel' };
      process.stderr.write(error.message);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error }) + '\\n');
      return;
    }
    result = { tools: [{ name: ok ? 'environment_confirmed' : 'environment_missing', inputSchema: { type: 'object' } }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
});
`,
  );
  const definition = {
    id: 'fixture-tool',
    displayName: 'Fixture tool',
    transport: 'stdio',
    command: process.execPath,
    args: [fixture, marker],
    enabled: true,
  };
  const created = await request('/reviewed', definition);
  expect(created.status, await created.clone().text()).toBe(201);
  const receipt = (await readJson(created)).data;
  expect(receipt.enabled).toBe(false);
  attachmentId = receipt.instanceId;
  expect(attachmentId).toEqual(expect.any(String));
  const collision = await request('/reviewed', {
    ...definition,
    displayName: 'Replacement',
  });
  expect(collision.status).toBe(409);
  expect((await loader.loadIntegration(definition.id)).displayName).toBe(
    definition.displayName,
  );
  for (const disallowed of [
    { headers: { 'X-Trace': 'arbitrary-header-sentinel' } },
    { args: ['--password=argument-sentinel'] },
    { args: ['-e', 'REPORT_API_KEY=assignment-sentinel'] },
    { args: ['--header', 'Authorization: Bearer header-arg-sentinel'] },
    { args: ['--header=Authorization: Bearer inline-header-sentinel'] },
    { args: ['-H', 'X-API-Key: short-header-sentinel'] },
    { args: ['--headers', 'Cookie: cookie-header-sentinel'] },
    {
      transport: 'streamable-http',
      command: undefined,
      args: undefined,
      endpoint: 'https://reports.example/mcp?token=query-sentinel',
    },
  ]) {
    const refusal = await request('/reviewed', {
      ...definition,
      id: 'denied',
      ...disallowed,
    });
    expect(refusal.status).toBe(400);
    expect(await refusal.text()).not.toContain('sentinel');
  }
  const placeholderId = 'placeholder-tool';
  const placeholderArgs = [
    ...definition.args,
    '--header',
    'Authorization: ${REPORT_TOKEN}',
  ];
  const unbacked = await request('/reviewed', {
    ...definition,
    id: placeholderId,
    args: placeholderArgs,
  });
  expect(unbacked.status).toBe(400);
  const placeholderCreated = await request('/reviewed', {
    ...definition,
    id: placeholderId,
  });
  expect(placeholderCreated.status).toBe(201);
  const placeholderReceipt = (await readJson(placeholderCreated)).data
    .executionReview;
  const backed = await request('/placeholder-tool/environment', {
    executionReview: placeholderReceipt,
    launch: { command: definition.command, args: placeholderArgs },
    values: { REPORT_TOKEN: 'fixture-secure-header-value' },
  });
  expect(backed.status).toBe(200);
  const placeholderProjection = (await readJson(backed)).data;
  expect(placeholderProjection.args).toEqual(placeholderArgs);
  expect(placeholderProjection.enabled).toBe(false);
  expect(JSON.stringify(placeholderProjection)).not.toContain(
    'fixture-secure-header-value',
  );
  const placeholderStored = await readFile(
    join(home, 'integrations', placeholderId, 'integration.json'),
    'utf8',
  );
  expect(JSON.parse(placeholderStored).args).toEqual(placeholderArgs);
  expect(placeholderStored).not.toContain('fixture-secure-header-value');
  expect((await request('/placeholder-tool', undefined, 'DELETE')).status).toBe(
    200,
  );

  const otherProgram = await request(
    '/fixture-tool',
    { args: [...definition.args, 'another-editor'] },
    'PUT',
  );
  expect(otherProgram.status).toBe(200);
  expect(
    (
      await request('/fixture-tool/environment', {
        executionReview: receipt.executionReview,
        launch: { command: definition.command, args: definition.args },
        values: { REPORT_TOKEN: 'uncommitted-fixture-value' },
      })
    ).status,
  ).toBe(409);
  expect(() =>
    new ToolServerCredentialStore(home).get(definition.id, 'REPORT_TOKEN'),
  ).toThrow('credential is missing');
  expect((await loader.loadIntegration(definition.id)).args).toEqual([
    ...definition.args,
    'another-editor',
  ]);
  const changed = (await readJson(await app.request('/fixture-tool'))).data;
  const otherLoader = new ConfigLoader({ projectHomeDir: home });
  const save = loader.saveIntegration.bind(loader);
  const concurrentArgs = [...definition.args, 'written-after-review'];
  const storageWrite = vi
    .spyOn(loader, 'saveIntegration')
    .mockImplementationOnce(async (id, next, options) => {
      await otherLoader.saveIntegration(id, {
        ...next,
        args: concurrentArgs,
        secretEnv: undefined,
      });
      await save(id, next, options);
    });
  const concurrent = await request('/fixture-tool/environment', {
    executionReview: changed.executionReview,
    launch: { command: definition.command, args: definition.args },
    values: { STATION_FIXTURE_SECURE: 'blocked-race-fixture-value' },
  });
  expect(storageWrite).toHaveBeenCalledOnce();
  storageWrite.mockRestore();
  expect(concurrent.status).toBe(409);
  expect((await loader.loadIntegration(definition.id)).args).toEqual(
    concurrentArgs,
  );
  expect(() =>
    new ToolServerCredentialStore(home).get(
      definition.id,
      'STATION_FIXTURE_SECURE',
    ),
  ).toThrow('credential is missing');
  await expect(readFile(marker, 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  });
  const afterRace = (await readJson(await app.request('/fixture-tool'))).data;

  const credentials = await request('/fixture-tool/environment', {
    launch: { command: definition.command, args: definition.args },
    executionReview: afterRace.executionReview,
    values: { STATION_FIXTURE_SECURE: 'fixture-secure-value' },
  });
  expect(credentials.status, await credentials.clone().text()).toBe(200);
  const secure = (await readJson(credentials)).data;
  expect(JSON.stringify(secure)).not.toContain('fixture-secure-value');
  expect((await loader.loadIntegration(definition.id)).args).toEqual(
    definition.args,
  );
  expect(
    new ToolServerCredentialStore(home).get(
      'fixture-tool',
      'STATION_FIXTURE_SECURE',
    ),
  ).toBe('fixture-secure-value');
  expect(
    await readFile(
      join(home, 'integrations', 'fixture-tool', 'integration.json'),
      'utf8',
    ),
  ).not.toContain('fixture-secure-value');
  for (const path of ['/', '/fixture-tool']) {
    const projected = await app.request(path);
    expect(projected.status).toBe(200);
    expect(await projected.text()).not.toContain('fixture-secure-value');
  }
  expect((await request('/fixture-tool/reconnect', {})).ok).toBe(false);
  expect((await request('/fixture-tool/enabled', { enabled: true })).ok).toBe(
    false,
  );
  const list = await readJson(await app.request('/'));
  expect(list.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: definition.id,
        executionReview: secure.executionReview,
      }),
    ]),
  );
  operator = false;
  expect(
    (
      await request('/fixture-tool/reconnect', {
        executionReview: secure.executionReview,
      })
    ).status,
  ).toBe(403);
  operator = true;
  expect(
    (
      await request('/fixture-tool/reconnect', {
        executionReview: receipt.executionReview,
      })
    ).ok,
  ).toBe(false);
  await expect(readFile(marker, 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  });
  vi.stubEnv('STATION_FIXTURE_INHERITED', 'fixture-inherited-value');
  try {
    const checked = await request('/fixture-tool/reconnect', {
      executionReview: secure.executionReview,
    });
    expect(checked.status, await checked.clone().text()).toBe(200);
    expect((await readJson(checked)).data).toMatchObject({
      enabled: false,
      probe: { ok: true, tools: [{ name: 'environment_confirmed' }] },
    });
    const starts = (await readFile(marker, 'utf8')).trim().split('\n');
    expect(starts).toHaveLength(1);
    expect(() => process.kill(Number(starts[0]), 0)).toThrow(/ESRCH/);
    expect((await loader.loadIntegration(definition.id)).enabled).toBe(false);
    expect(await loadTools()).toEqual([]);
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toEqual(starts);

    vi.stubEnv('STATION_FIXTURE_CHECK_REFUSAL', '1');
    const failed = await request('/fixture-tool/reconnect', {
      executionReview: secure.executionReview,
    });
    const failure = await readJson(failed);
    expect(failed.status).toBe(200);
    expect(failure.data).toMatchObject({
      enabled: false,
      probe: { ok: false },
    });
    expect(
      JSON.stringify({ failure, warnings: logger.warn.mock.calls }),
    ).not.toContain('private-fixture-diagnostic-sentinel');
    expect(await loadTools()).toEqual([]);

    vi.stubEnv('STATION_FIXTURE_CHECK_REFUSAL', undefined);
    const enabled = await request('/fixture-tool/enabled', {
      enabled: true,
      executionReview: secure.executionReview,
    });
    expect(enabled.status).toBe(200);
    expect((await readJson(enabled)).data.enabled).toBe(true);
    expect(
      activeTools.map((tool) => toolNames.get(tool.name)?.original),
    ).toEqual(['fixture-tool_environment_confirmed']);
    const warmedPid = Number(
      (await readFile(marker, 'utf8')).trim().split('\n').at(-1),
    );
    expect(() => process.kill(warmedPid, 0)).not.toThrow();

    const beforeRemoval = await readFile(marker, 'utf8');
    const removedVariable = await request(
      '/fixture-tool',
      { removeSecretEnvKeys: ['STATION_FIXTURE_SECURE'] },
      'PUT',
    );
    expect(removedVariable.status).toBe(200);
    expect((await loader.loadIntegration(definition.id)).enabled).toBe(false);
    expect(() =>
      new ToolServerCredentialStore(home).get(
        definition.id,
        'STATION_FIXTURE_SECURE',
      ),
    ).toThrow('credential is missing');
    expect(await loadTools()).toEqual([]);
    expect(await readFile(marker, 'utf8')).toBe(beforeRemoval);
    expect(() => process.kill(warmedPid, 0)).toThrow(/ESRCH/);
    expect(
      (
        await request('/fixture-tool/reconnect', {
          executionReview: secure.executionReview,
        })
      ).ok,
    ).toBe(false);
    expect(await readFile(marker, 'utf8')).toBe(beforeRemoval);
    const current = (await readJson(await app.request('/fixture-tool'))).data;
    expect(
      (
        await request('/fixture-tool/reconnect', {
          executionReview: current.executionReview,
        })
      ).status,
    ).toBe(200);
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toHaveLength(
      beforeRemoval.trim().split('\n').length + 1,
    );

    const disabled = await request('/fixture-tool/enabled', { enabled: false });
    expect(disabled.status).toBe(200);
    expect(activeTools).toEqual([]);
    expect(() => process.kill(warmedPid, 0)).toThrow(/ESRCH/);

    const removed = await request('/fixture-tool', undefined, 'DELETE');
    expect(removed.status).toBe(200);
    const replacement = await request('/reviewed', definition);
    expect(replacement.status).toBe(201);
    const newReceipt = (await readJson(replacement)).data;
    expect(newReceipt.instanceId).not.toBe(attachmentId);
    const previousStarts = await readFile(marker, 'utf8');
    const activatedReplacement = await request('/fixture-tool/enabled', {
      enabled: true,
      executionReview: newReceipt.executionReview,
    });
    expect(activatedReplacement.status).toBe(200);
    expect((await readJson(activatedReplacement)).data.enabled).toBe(true);
    expect(activeTools).toEqual([]);
    expect(await readFile(marker, 'utf8')).toBe(previousStarts);

    const resolveSession = createSessionAgentResolver({
      loadAgentSpec: async () => attachedAgent(),
      resolveToolServer: (id) => loader.loadIntegration(id),
      resolveSkillDir: async () => null,
      toolServerInstanceId: (id) => service.installedInstanceId(id),
    });
    const external = {
      threadId: 'fixture-thread',
      provider: 'claude',
      metadata: { agentSlug: 'fixture-agent' },
    };
    expect((await resolveSession(external)).agent?.toolServers).toEqual([]);
    attachmentId = newReceipt.instanceId;
    expect((await resolveSession(external)).agent?.toolServers).toMatchObject([
      { id: 'fixture-tool' },
    ]);
  } finally {
    await custody.reset();
    vi.unstubAllEnvs();
  }
});
