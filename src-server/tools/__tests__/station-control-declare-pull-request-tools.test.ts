/**
 * #3161: the `declare_pull_request` tool through the real MCP server (an
 * in-process station-control connection, as an engine holds), against a
 * recording Station. What is proved is what the tool sends and what it will
 * not: the exact identity and nothing that names a session, a turn or a call,
 * and the group the tool is listed under.
 */
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import type { StationControlCallerRecordResolver } from '../../runtime/mcp/station-control-caller.js';
import { claudeInProcessStationControlOptions } from '../../runtime/mcp/station-control-in-process.js';
import { __resetStationControlMcpTokensForTests } from '../../runtime/mcp/station-control-mcp-token.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import { INTERNAL_API_TOKEN_HEADER } from '../../utils/internal-api-token.js';
import { stationControlToolCatalog } from '../station-control-mcp-server.js';

const resolveRecord: StationControlCallerRecordResolver = () => ({
  principal: { id: LOCAL_OPERATOR_PRINCIPAL_ID, source: 'session-owner' },
  localProjectId: 'local-project-a',
  projectIdSource: 'session-record',
  projectSlug: 'project-a',
});

const LEAF = '/api/orchestration/station-control/declare-pull-request';
const recorded: { path: string; body: unknown; internal: boolean }[] = [];
let answer: unknown = { status: 'declared' };
let server: ReturnType<typeof serve>;
let answers: unknown[] = [];

beforeAll(async () => {
  const app = new Hono();
  app.all('*', async (c) => {
    recorded.push({
      path: c.req.path,
      internal: c.req.header(INTERNAL_API_TOKEN_HEADER) !== undefined,
      body: c.req.method === 'POST' ? await c.req.json() : undefined,
    });
    const response = answers.length ? answers.shift() : answer;
    return response === undefined
      ? c.text('Unavailable', 503)
      : c.json(response as never);
  });
  let resolvePort!: (value: number) => void;
  const listening = new Promise<number>((resolve) => {
    resolvePort = resolve;
  });
  server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info) =>
    resolvePort((info as AddressInfo).port),
  );
  process.env.STATION_API_BASE = `http://127.0.0.1:${await listening}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.STATION_API_BASE;
});

beforeEach(() => {
  __resetStationControlMcpTokensForTests();
  recorded.length = 0;
  answer = { status: 'declared' };
  answers = [];
});

function memoryTransport() {
  const sent: any[] = [];
  const transport: any = {
    start: async () => {},
    close: async () => {},
    send: async (message: unknown) => {
      sent.push(message);
    },
  };
  const request = async (id: number, method: string, params = {}) => {
    setImmediate(() =>
      transport.onmessage({ jsonrpc: '2.0', id, method, params }),
    );
    for (let i = 0; i < 1_000; i += 1) {
      const found = sent.find((m) => m.id === id);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no response for ${id}`);
  };
  return { transport, request };
}

async function connect() {
  const options = claudeInProcessStationControlOptions(() => resolveRecord);
  const instance = options.createInProcessStationControl('op-declare-tool');
  const { transport, request } = memoryTransport();
  await instance.connect(transport);
  await request(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'engine', version: '1' },
  });
  let id = 10;
  return {
    close: () => instance.close(),
    call: (args: Record<string, unknown>) => {
      id += 1;
      return request(id, 'tools/call', {
        name: 'declare_pull_request',
        arguments: args,
      });
    },
    guide: (name: string, args: Record<string, unknown>) => {
      id += 1;
      return request(id, 'tools/call', { name, arguments: args });
    },
    list: () => {
      id += 1;
      return request(id, 'tools/list');
    },
  };
}

const PR = {
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'owner', name: 'repo' },
  ref: '42',
};

describe('declare_pull_request tool', () => {
  test('sends the identity to its own leaf, and returns the answer as the tool result', async () => {
    const client = await connect();
    const reply = await client.call({ ...PR, label: 'The fix' });
    expect(recorded.filter((entry) => entry.internal)).toEqual([
      {
        path: LEAF,
        internal: true,
        body: { ...PR, label: 'The fix' },
      },
    ]);
    expect(reply.result.isError).not.toBe(true);
    expect(JSON.parse(reply.result.content[0].text)).toEqual({
      status: 'declared',
    });
    await client.close();
  });

  // The model names a pull request, never a session, turn or call: whatever
  // else it writes is dropped before the request leaves.
  test('never forwards a session, turn or call a model writes into its arguments', async () => {
    const client = await connect();
    await client.call({
      ...PR,
      sessionId: 'someone-elses',
      threadId: 'someone-elses',
      turnId: 'turn-9',
      callId: 'call-9',
      nativeId: '42',
    });
    const [sent] = recorded.filter((entry) => entry.internal);
    expect(sent?.body).toEqual(PR);
    await client.close();
  });

  test.each([
    ['a zero ref', { ...PR, ref: '0' }],
    ['a ref with a leading zero', { ...PR, ref: '07' }],
    ['a ref that is not a number', { ...PR, ref: '42abc' }],
    ['a repository as one string', { ...PR, repository: 'owner/repo' }],
    ['no host', { ...PR, host: undefined }],
    ['an empty label', { ...PR, label: '' }],
  ])('refuses %s before it calls Station', async (_case, args) => {
    const client = await connect();
    const reply = await client.call(args as Record<string, unknown>);
    expect(reply.error !== undefined || reply.result?.isError === true).toBe(
      true,
    );
    expect(recorded.filter((entry) => entry.internal)).toEqual([]);
    await client.close();
  });

  test.each(['already-declared', 'no-active-turn'])(
    'hands %s back as the result, not an error',
    async (status) => {
      answer = { status };
      const client = await connect();
      const reply = await client.call(PR);
      expect(reply.result.isError).not.toBe(true);
      expect(JSON.parse(reply.result.content[0].text)).toEqual({ status });
      await client.close();
    },
  );

  test('a refusal from Station is a tool error', async () => {
    answer = {
      success: false,
      error: 'The pull request could not be read.',
    };
    const client = await connect();
    const reply = await client.call(PR);
    expect(reply.result.isError).toBe(true);
    await client.close();
  });

  test('is listed with the Tasks tools and is not marked read-only', async () => {
    const tool = stationControlToolCatalog().find(
      (entry) => entry.name === 'declare_pull_request',
    );
    expect(tool).toMatchObject({ group: 'Tasks', readOnly: false });
    const client = await connect();
    const listed = await client.list();
    const entry = listed.result.tools.find(
      (item: { name: string }) => item.name === 'declare_pull_request',
    );
    expect(entry._meta['ai.kontour/tool-group']).toBe('Tasks');
    expect(entry.annotations.readOnlyHint).toBe(false);
    await client.close();
  });
});

test('declare_file sends the path to its own leaf and nothing that names a session', async () => {
  const client = await connect();
  const file = { path: '/work/out/report.html', label: 'Quarterly report' };
  const reply = await client.guide('declare_file', {
    ...file,
    sessionId: 'someone-elses',
    turnId: 'turn-9',
  });
  expect(recorded.filter((entry) => entry.internal)).toEqual([
    {
      path: '/api/orchestration/station-control/declare-file',
      internal: true,
      body: file,
    },
  ]);
  expect(JSON.parse(reply.result.content[0].text)).toEqual({
    status: 'declared',
  });
  recorded.length = 0;
  const empty = await client.guide('declare_file', { path: '' });
  expect(empty.error !== undefined || empty.result?.isError === true).toBe(
    true,
  );
  expect(recorded.filter((entry) => entry.internal)).toEqual([]);
  expect(
    stationControlToolCatalog().find((entry) => entry.name === 'declare_file'),
  ).toMatchObject({ group: 'Tasks', readOnly: false });
  await client.close();
});

test('guide MCP validates batch bounds before any REST write and forwards exact per-project targets', async () => {
  const client = await connect();
  const target = {
    provider: 'github',
    host: 'github.com',
    owner: 'owner',
    repository: 'repo',
    ref: '42',
    project: 'project-a',
  };
  const overflow = await client.guide('write_pull_request_guides', {
    targets: Array.from({ length: 21 }, () => target),
  });
  expect(
    overflow.error !== undefined || overflow.result?.isError === true,
  ).toBe(true);
  expect(recorded.filter((entry) => entry.internal)).toEqual([]);
  answer = {
    success: true,
    data: {
      enabled: true,
      guide: null,
      run: { state: 'Running' },
      currentHeadSha: 'a'.repeat(40),
      excerptContents: [],
    },
  };
  const started = await client.guide('write_pull_request_guides', {
    targets: [target],
  });
  expect(started.result.isError).not.toBe(true);
  expect(recorded.filter((entry) => entry.internal)).toEqual([
    {
      path: '/api/pull-requests/github/github.com/owner/repo/42/guide',
      body: {},
      internal: true,
    },
  ]);
  recorded.length = 0;
  await client.guide('read_pull_request_guide', { target });
  expect(recorded.filter((entry) => entry.internal)).toEqual([
    {
      path: '/api/pull-requests/github/github.com/owner/repo/42/guide',
      body: undefined,
      internal: true,
    },
  ]);
  recorded.length = 0;
  await client.guide('write_pull_request_guides', {
    targets: [target],
    force: true,
  });
  expect(recorded.filter((entry) => entry.internal)).toEqual([
    {
      path: '/api/pull-requests/github/github.com/owner/repo/42/guide',
      body: { force: true },
      internal: true,
    },
  ]);
  await client.close();
});

test.each(['read_pull_request_guide', 'write_pull_request_guides'])(
  '%s marks route refusals as MCP errors',
  async (name) => {
    const client = await connect();
    const target = {
      provider: 'github',
      host: 'github.com',
      owner: 'owner',
      repository: 'repo',
      ref: '42',
      project: 'project-a',
    };
    answer = { success: false, error: 'Operator authentication required' };
    const response = await client.guide(
      name,
      name === 'read_pull_request_guide' ? { target } : { targets: [target] },
    );
    expect(recorded.filter((entry) => entry.internal)).toHaveLength(1);
    expect(response.result.isError).toBe(true);
    await client.close();
  },
);

test('a guide batch keeps admitted and refused targets while marking the batch as an MCP error', async () => {
  const client = await connect();
  const target = {
    provider: 'github',
    host: 'github.com',
    owner: 'owner',
    repository: 'repo',
    ref: '42',
    project: 'project-a',
  };
  answers = [
    { success: true, data: { enabled: true, run: { state: 'Running' } } },
    { success: false, error: 'Guide capacity reached' },
  ];
  const response = await client.guide('write_pull_request_guides', {
    targets: [target, { ...target, ref: '43' }],
  });
  expect(response.result.isError).toBe(true);
  const body = JSON.parse(response.result.content[0].text);
  expect(
    body.results.map(
      (entry: { result: { success: boolean } }) => entry.result.success,
    ),
  ).toEqual([true, false]);
  expect(recorded.filter((entry) => entry.internal)).toHaveLength(2);
  await client.close();
});

test('a failed guide read returns an MCP error when the server cannot return JSON', async () => {
  const client = await connect();
  answer = undefined;
  const response = await client.guide('read_pull_request_guide', {
    target: {
      provider: 'github',
      host: 'github.com',
      owner: 'owner',
      repository: 'repo',
      ref: '42',
      project: 'project-a',
    },
  });
  expect(response.result.isError).toBe(true);
  expect(JSON.parse(response.result.content[0].text)).toEqual({
    success: false,
    error: 'Guide read failed. Check project and provider access.',
  });
  await client.close();
});
