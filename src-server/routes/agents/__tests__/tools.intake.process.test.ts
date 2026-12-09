import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ToolServerCredentialStore } from '@kontourai/station-shared/tool-server-credential-store';
import { expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { MCPService } from '../../../services/plugins/mcp-service.js';
import { createToolRoutes } from '../tools.js';

const makeTempDir = trackTempDirs();

test('reviewed create stays off, reserves the id, writes secrets separately, and checks once with the reviewed environment', async () => {
  const home = makeTempDir('reviewed-tool-intake-');
  const loader = new ConfigLoader({ projectHomeDir: home });
  const service = new MCPService(
    loader,
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    { warn: vi.fn() },
  );
  let operator = true;
  const app = createToolRoutes(service, vi.fn(), {
    async authorizeOperator() {
      if (!operator) throw new Error('Operator required');
    },
  });
  const post = (path: string, body: unknown) => {
    const request = new Request(`http://station.test${path}`, {
      method: 'POST',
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
  const created = await post('/reviewed', definition);
  expect(created.status, await created.clone().text()).toBe(201);
  const receipt = (await readJson(created)).data;
  expect(receipt.enabled).toBe(false);
  const collision = await post('/reviewed', {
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
    {
      transport: 'streamable-http',
      command: undefined,
      args: undefined,
      endpoint: 'https://reports.example/mcp?token=query-sentinel',
    },
  ]) {
    const refusal = await post('/reviewed', {
      ...definition,
      id: 'denied',
      ...disallowed,
    });
    expect(refusal.status).toBe(400);
    expect(await refusal.text()).not.toContain('sentinel');
  }
  const credentials = await post('/fixture-tool/environment', {
    executionReview: receipt.executionReview,
    values: { STATION_FIXTURE_SECURE: 'fixture-secure-value' },
  });
  expect(credentials.status, await credentials.clone().text()).toBe(200);
  const secure = (await readJson(credentials)).data;
  expect(JSON.stringify(secure)).not.toContain('fixture-secure-value');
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
  expect((await post('/fixture-tool/reconnect', {})).ok).toBe(false);
  expect((await post('/fixture-tool/enabled', { enabled: true })).ok).toBe(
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
      await post('/fixture-tool/reconnect', {
        executionReview: secure.executionReview,
      })
    ).status,
  ).toBe(403);
  operator = true;
  expect(
    (
      await post('/fixture-tool/reconnect', {
        executionReview: receipt.executionReview,
      })
    ).ok,
  ).toBe(false);
  await expect(readFile(marker, 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  });
  vi.stubEnv('STATION_FIXTURE_INHERITED', 'fixture-inherited-value');
  try {
    const checked = await post('/fixture-tool/reconnect', {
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
  } finally {
    vi.unstubAllEnvs();
  }
});
