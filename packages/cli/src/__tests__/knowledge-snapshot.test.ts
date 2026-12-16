import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { runCli } from '../cli.js';

const temp = trackTempDirs();
const api = 'http://127.0.0.1:41817';
let folder: string;
let enabled: boolean;
const source = vi.fn<typeof fetch>();
beforeEach(() => {
  folder = join(temp('knowledge-snapshot-'), 'snapshot');
  enabled = true;
  source.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === `${api}/api/feature-previews`)
        return Response.json({
          success: true,
          data: [{ id: 'scoped-recall', enabled }],
        });
      return source(input, init);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function snapshot(provider: string, ref: string) {
  return runCli([
    'knowledge',
    'snapshot',
    provider,
    ref,
    `--out=${folder}`,
    `--api-base=${api}`,
  ]);
}
test('preview off prevents source reads and file creation', async () => {
  enabled = false;
  await expect(snapshot('github', 'test/notes/15')).rejects.toThrow(
    /Scoped recall/,
  );
  expect(source).not.toHaveBeenCalled();
  expect(existsSync(folder)).toBe(false);
});
test('a custom record is copied once without publishing or overwriting it', async () => {
  const file = join(folder, '..', 'custom.json');
  writeFileSync(
    file,
    JSON.stringify({
      title: 'Review',
      text: 'Deploy CANARY-412',
      unused: 'omit this',
    }),
  );
  await snapshot('json', file);
  const note = join(folder, 'json.txt');
  const contents = readFileSync(note, 'utf8');
  expect(contents).toContain('Review\n\nDeploy CANARY-412');
  expect(contents).not.toContain('omit this');
  await expect(snapshot('json', file)).rejects.toThrow(/EEXIST/);
  expect(readFileSync(note, 'utf8')).toBe(contents);
  expect(source).not.toHaveBeenCalled();
});

test('without an output override the copy goes to a fresh folder directly under the user home', async () => {
  const home = temp('station-copy-home-');
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  const file = join(home, 'input.json');
  writeFileSync(file, JSON.stringify({ title: 'Local', text: 'Review first' }));
  await runCli(['knowledge', 'snapshot', 'json', file, `--api-base=${api}`]);
  const copies = readdirSync(home).filter((name) =>
    name.startsWith('Station-json-'),
  );
  expect(copies).toHaveLength(1);
  expect(readFileSync(join(home, copies[0], 'json.txt'), 'utf8')).toContain(
    'Review first',
  );
});
const fixtures = [
  {
    id: 'github',
    ref: 'owner/repo/52',
    url: 'https://api.github.com/repos/owner/repo/issues/52',
    key: 'GITHUB_TOKEN',
    reply: { number: 52, title: 'Question', body: 'Current guidance' },
  },
  {
    id: 'notion',
    ref: 'a'.repeat(32),
    url: `https://api.notion.com/v1/pages/${'a'.repeat(32)}/markdown`,
    key: 'NOTION_TOKEN',
    reply: {
      id: 'a'.repeat(32),
      markdown: 'Current guidance',
      unknown_block_ids: [],
      truncated: false,
    },
  },
  {
    id: 'drive',
    ref: 'docID',
    url: 'https://www.googleapis.com/drive/v3/files/docID/export?mimeType=text%2Fplain',
    key: 'GOOGLE_DRIVE_TOKEN',
    reply: 'Current guidance',
  },
  {
    id: 'linear',
    ref: 'OPS-42',
    url: 'https://api.linear.app/graphql',
    key: 'LINEAR_API_KEY',
    reply: {
      data: {
        issue: {
          identifier: 'OPS-42',
          title: 'One',
          description: 'Current guidance',
        },
      },
    },
  },
  {
    id: 'confluence',
    ref: 'abc-123/14',
    url: 'https://api.atlassian.com/ex/confluence/abc-123/wiki/api/v2/pages/14?body-format=atlas_doc_format',
    key: 'CONFLUENCE_TOKEN',
    reply: {
      id: '14',
      title: 'Handbook',
      body: {
        atlas_doc_format: {
          value: JSON.stringify({
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [
                  { type: 'text', text: 'Current' },
                  { type: 'text', text: ' ' },
                  { type: 'text', text: 'guidance' },
                ],
              },
            ],
          }),
        },
      },
    },
  },
  {
    id: 'qdrant',
    ref: 'notes/1',
    url: 'https://vector.example/collections/notes/points/1',
    key: 'QDRANT_API_KEY',
    reply: { result: { id: 1, payload: { text: 'Current guidance' } } },
  },
];
test.each(fixtures)(
  '$id sends only the source credential to the selected endpoint',
  async ({ id, ref, url, key, reply }) => {
    vi.stubEnv(key, 'fixture-token');
    vi.stubEnv('STATION_SNAPSHOT_QDRANT_URL', 'https://vector.example');
    source.mockResolvedValueOnce(
      typeof reply === 'string' ? new Response(reply) : Response.json(reply),
    );
    await snapshot(id, ref);
    expect(source).toHaveBeenCalledTimes(1);
    const [input, init] = source.mock.calls[0];
    expect(String(input)).toBe(url);
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    expect(headers.get(id === 'qdrant' ? 'api-key' : 'authorization')).toBe(
      ['linear', 'qdrant'].includes(id)
        ? 'fixture-token'
        : 'Bearer fixture-token',
    );
    expect(headers.has('cookie')).toBe(false);
    if (id === 'linear')
      expect(JSON.parse(String(init?.body)).variables).toEqual({ id: ref });
    const contents = readFileSync(join(folder, `${id}.txt`), 'utf8');
    expect(contents).toContain(ref);
    expect(contents).toContain('Current guidance');
    expect(contents).not.toContain('fixture-token');
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
      'fixture-token',
    );
  },
);
test('reads only the requested MCP resource and closes the negotiated session', async () => {
  vi.stubEnv('STATION_SNAPSHOT_MCP_URL', 'http://127.0.0.1:41818/mcp');
  vi.stubEnv('STATION_SNAPSHOT_MCP_TOKEN', 'fixture-mcp');
  const uri = 'notes://one';
  source
    .mockResolvedValueOnce(
      Response.json(
        {
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { resources: {} },
          },
        },
        { headers: { 'Mcp-Session-Id': 'session' } },
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({
        jsonrpc: '2.0',
        id: 2,
        result: { contents: [{ uri, text: 'Current guidance' }] },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  await snapshot('mcp', uri);
  expect(
    source.mock.calls.map(([, init]) =>
      init?.body ? JSON.parse(String(init.body)).method : init?.method,
    ),
  ).toEqual([
    'initialize',
    'notifications/initialized',
    'resources/read',
    'DELETE',
  ]);
  const init = source.mock.calls[2][1];
  expect(new Headers(init?.headers).get('Mcp-Session-Id')).toBe('session');
  expect(JSON.parse(String(init?.body)).params).toEqual({ uri });
  expect(readFileSync(join(folder, 'mcp.txt'), 'utf8')).toContain(
    'Current guidance',
  );
});
test('rejects incomplete, oversized and denied reads without leaking error text', async () => {
  vi.stubEnv('NOTION_TOKEN', 'fixture');
  source.mockResolvedValueOnce(
    Response.json({
      id: 'b'.repeat(32),
      markdown: 'partial',
      truncated: true,
      unknown_block_ids: [],
    }),
  );
  await expect(snapshot('notion', 'b'.repeat(32))).rejects.toThrow(
    /incomplete/,
  );
  expect(existsSync(folder)).toBe(false);
  source.mockResolvedValueOnce(new Response('private detail', { status: 403 }));
  await expect(snapshot('github', 'test/notes/15')).rejects.toThrow(
    /^Source request failed \(HTTP 403\)\.$/,
  );
  source.mockResolvedValueOnce(
    Response.json({ number: 15, title: 'x'.repeat(65537) }),
  );
  await expect(snapshot('github', 'test/notes/15')).rejects.toThrow(/64 KiB/);
  source.mockResolvedValueOnce(new Response('x'.repeat(1048577)));
  await expect(snapshot('github', 'test/notes/15')).rejects.toThrow(/1 MiB/);
  expect(existsSync(folder)).toBe(false);
});
test('refuses a substituted point or a reflected credential', async () => {
  vi.stubEnv('STATION_SNAPSHOT_QDRANT_URL', 'https://vector.example');
  vi.stubEnv('QDRANT_API_KEY', 'test-secret-abc');
  for (const [id, body] of [
    [58, 'Wrong point'],
    [1, 'Echoed test-secret-abc'],
  ]) {
    source.mockResolvedValueOnce(
      Response.json({ result: { id, payload: { text: body } } }),
    );
    await expect(snapshot('qdrant', 'notes/1')).rejects.toThrow(/incomplete/);
    expect(existsSync(folder)).toBe(false);
  }
});
test('rejects ambiguous identifiers and untrusted transport before sending credentials', async () => {
  vi.stubEnv('STATION_SNAPSHOT_QDRANT_URL', 'http://vector.example');
  await expect(snapshot('qdrant', 'notes/1')).rejects.toThrow(/HTTPS/);
  await expect(snapshot('github', 'owner/../13')).rejects.toThrow(
    /Invalid source/,
  );
  await expect(
    snapshot('mcp', 'notes://token@private.example'),
  ).rejects.toThrow(/credentials/);
  expect(source).not.toHaveBeenCalled();
  expect(existsSync(folder)).toBe(false);
});
