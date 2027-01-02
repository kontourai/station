import { ChildProcess } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { expect, onTestFinished, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  createNativeExecutionWorkspace,
  runWithNativeExecutionWorkspace,
} from '../../../runtime/conversation/native-execution-workspace.js';
import { loadLspTools } from '../../../runtime/tools/lsp-tools.js';
import { createLogger } from '../../../utils/logger.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import * as processUtils from '../../infra/process-utils.js';
import { LspPoolService } from '../lsp-pool-service.js';
import { LspStdio } from '../lsp-stdio.js';

const makeTempDir = trackTempDirs();
const fakeServer = String.raw`
const fs = require('node:fs');
const [journal, outside] = process.argv.slice(2);
let opened;
let data = Buffer.alloc(0);
const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };
const localLocation = () => ({ uri: opened.uri, range });
const say = (id, result) => {
  const body = Buffer.from(JSON.stringify({jsonrpc: '2.0', id, result}));
  process.stdout.write('Content-Length: ' + body.length + '\r\n\r\n');
  process.stdout.write(body);
};
const handle = (message) => {
  switch (message.method) {
    case 'initialize':
      fs.appendFileSync(journal, 'start ' + message.params.rootUri + '\n');
      say(message.id, {capabilities: {definitionProvider: true, referencesProvider: true, hoverProvider: true, diagnosticProvider: {}}});
      break;
    case 'textDocument/didOpen': opened = message.params.textDocument; break;
    case 'textDocument/didClose': opened = undefined; break;
    case 'textDocument/definition': say(message.id, localLocation()); break;
    case 'textDocument/references': say(message.id, [localLocation(), {uri: outside, range}]); break;
    case 'textDocument/hover': say(message.id, {contents: opened.text}); break;
    case 'textDocument/diagnostic': say(message.id, {kind: 'full', items: [{range, message: 'example diagnostic'}]}); break;
    case 'shutdown': fs.appendFileSync(journal, 'shutdown\n'); say(message.id, null); break;
    case 'exit': process.exit(0);
  }
};
process.stdin.on('data', (chunk) => {
  data = Buffer.concat([data, chunk]);
  while (data.length) {
    const split = data.indexOf('\r\n\r\n');
    if (split < 0) return;
    const length = Number(data.subarray(16, split).toString());
    if (data.length < split + 4 + length) return;
    const message = JSON.parse(data.subarray(split + 4, split + 4 + length).toString());
    data = data.subarray(split + 4 + length);
    handle(message);
  }
});
`;

function makeWorkspace() {
  const home = makeTempDir('station-lsp-test-');
  const root = join(home, 'workspace');
  mkdirSync(root);
  const outside = join(home, 'outside.ts');
  writeFileSync(outside, 'outside workspace');
  const file = join(root, 'inside.ts');
  writeFileSync(file, 'const item = 1;');
  const program = join(home, 'fake-server.cjs');
  writeFileSync(program, fakeServer);
  const journal = join(home, 'events');
  return {
    home,
    root: realpathSync.native(root),
    journal,
    outside,
    file,
    server: {
      workspaceRoot: realpathSync.native(root),
      command: process.execPath,
      args: [program, journal, pathToFileURL(outside).href],
      extensions: ['.ts'],
      languageId: 'typescript',
    },
  };
}

const position = { path: 'inside.ts', line: 0, character: 6 };

test('the native tool list and retained handlers follow the preview and current workspace', async () => {
  const { home, root, journal, server, file } = makeWorkspace();
  const pool = new LspPoolService(JSON.stringify([server]));
  const workspace = createNativeExecutionWorkspace(root);
  const registry = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'lsp-test' }),
  );
  const preview = registry.bind({
    id: 'lsp-code-intelligence',
    label: 'LSP code intelligence',
    description: 'Fixture',
  });
  const register = () =>
    runWithNativeExecutionWorkspace(workspace, () =>
      loadLspTools(preview, pool),
    );
  try {
    expect(register()).toEqual([]);
    await registry.setEnabled('lsp-code-intelligence', true);
    const tools = register();
    expect(tools.map(({ name }) => name)).toEqual([
      'lsp_definition',
      'lsp_references',
      'lsp_hover',
      'lsp_diagnostics',
    ]);
    const invoke = (name: string, input: unknown) => {
      const tool = tools.find((tool) => tool.name === name);
      if (!tool) throw new Error('Missing advertised LSP tool');
      return runWithNativeExecutionWorkspace(workspace, () =>
        tool.execute(input),
      );
    };
    expect(await invoke('lsp_definition', position)).toMatchObject({
      result: [
        { path: 'inside.ts', range: { start: { line: 0, character: 0 } } },
      ],
    });
    expect(await invoke('lsp_references', position)).toMatchObject({
      result: [{ path: 'inside.ts' }],
    });
    writeFileSync(file, 'const item = 2;');
    expect(await invoke('lsp_hover', position)).toEqual({
      result: { contents: 'const item = 2;' },
    });
    expect(
      await invoke('lsp_diagnostics', { path: position.path }),
    ).toMatchObject({
      result: [{ message: 'example diagnostic' }],
    });
    expect(readFileSync(journal, 'utf8').trim().split('\n')).toEqual([
      `start ${pathToFileURL(root).href}`,
    ]);
    await registry.setEnabled('lsp-code-intelligence', false);
    expect(register()).toEqual([]);
    expect(await invoke('lsp_hover', position)).toMatchObject({
      isError: true,
      code: 'feature_preview_disabled',
    });
    await registry.setEnabled('lsp-code-intelligence', true);
    workspace.close();
    expect(await invoke('lsp_hover', position)).toMatchObject({
      isError: true,
    });
  } finally {
    await pool.close();
  }
  expect(readFileSync(journal, 'utf8')).toContain('shutdown\n');
});

test('workspace traversal and a symlinked parent are refused before launching a server', async () => {
  const { home, root, journal, server } = makeWorkspace();
  symlinkSync(
    home,
    join(root, 'escape'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const pool = new LspPoolService(JSON.stringify([server]));
  try {
    for (const path of ['../outside.ts', 'escape/outside.ts']) {
      await expect(
        pool.query(root, 'definition', { path, position }),
      ).rejects.toMatchObject({
        code: 'lsp_workspace_path_refused',
      });
    }
    expect(() => readFileSync(journal)).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  } finally {
    await pool.close();
  }
});

test('a missing binary yields a degraded result and idle servers shut down', async () => {
  const { home, root, server, journal } = makeWorkspace();
  const config = JSON.stringify([
    { ...server, command: join(home, 'uninstalled-server') },
  ]);
  const unavailable = new LspPoolService(config);
  try {
    await expect(
      unavailable.query(root, 'hover', { path: position.path, position }),
    ).rejects.toMatchObject({
      code: 'lsp_server_unavailable',
    });
  } finally {
    await unavailable.close();
  }
  const pool = new LspPoolService(JSON.stringify([server]));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await pool.query(root, 'hover', { path: position.path, position });
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    await expect
      .poll(() => readFileSync(journal, 'utf8'), { timeout: 3000 })
      .toContain('shutdown\n');
  } finally {
    vi.useRealTimers();
    await pool.close();
  }
});

test('the pool can reacquire an idle slot after process teardown rejects', async () => {
  const { root, server } = makeWorkspace();
  const pool = new LspPoolService(JSON.stringify([server]));
  const close = LspStdio.prototype.close;
  const closeSpy = vi.spyOn(LspStdio.prototype, 'close');
  const query = () =>
    pool.query(root, 'hover', { path: position.path, position });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await query();
    closeSpy.mockImplementationOnce(async function (this: LspStdio) {
      await close.call(this);
      throw new Error('fixture teardown rejection');
    });
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    await expect(closeSpy.mock.results[0]?.value).rejects.toThrow(
      'fixture teardown rejection',
    );
    await expect(query()).resolves.toEqual({ contents: 'const item = 1;' });
  } finally {
    vi.useRealTimers();
    closeSpy.mockRestore();
    await pool.close();
  }
});

test('a configured workspace alias matches the canonical session root', async () => {
  const { home, root, server } = makeWorkspace();
  const alias = join(home, 'alias');
  symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const pool = new LspPoolService(
    JSON.stringify([{ ...server, workspaceRoot: alias }]),
  );
  try {
    await expect(
      pool.query(root, 'hover', { path: position.path, position }),
    ).resolves.toEqual({ contents: 'const item = 1;' });
  } finally {
    await pool.close();
  }
});

test('the pool refuses a fifth workspace without spawning its server', async () => {
  const workspaces = Array.from({ length: 5 }, makeWorkspace);
  const pool = new LspPoolService(
    JSON.stringify(workspaces.map(({ server }) => server)),
  );
  try {
    for (const { root } of workspaces.slice(0, 4)) {
      await expect(
        pool.query(root, 'hover', { path: position.path, position }),
      ).resolves.toEqual({ contents: 'const item = 1;' });
    }
    const { root, journal } = workspaces[4];
    await expect(
      pool.query(root, 'hover', { path: position.path, position }),
    ).rejects.toMatchObject({ code: 'lsp_capacity' });
    expect(() => readFileSync(journal)).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  } finally {
    await pool.close();
  }
});

// Control read boundaries that a real pipe could coalesce between writes.
function stdioFixture() {
  const proc = new ChildProcess();
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  proc.stdout = stdout;
  proc.stdin = stdin;
  const release = vi.fn();
  const spawn = vi
    .spyOn(processUtils, 'spawnOwnedChild')
    .mockReturnValue({ proc, release });
  onTestFinished(() => spawn.mockRestore());
  const rpc = new LspStdio('fixture', [], process.cwd());
  onTestFinished(async () => {
    proc.emit('exit', 0, null);
    await rpc.close();
  });
  function request() {
    const pending = rpc.request('textDocument/references', {});
    const packet: Buffer = stdin.read();
    const { id } = JSON.parse(
      packet.toString('utf8', packet.indexOf('\r\n\r\n') + 4),
    );
    return { id, pending };
  }
  return { rpc, request, stdout, proc, release };
}

test('stdio preserves a fragmented 1 MiB reply, split UTF-8 and adjacent frames', async () => {
  const { request, stdout } = stdioFixture();
  const first = request();
  const second = request();
  const encode = (id: number, result: string) =>
    Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }));
  const result = `🌐${'a'.repeat(1024 * 1024 - encode(second.id, '🌐').length)}`;
  const body = encode(second.id, result);
  const header = `Content-Length: ${body.length}\r\nX-Pad: `.padEnd(4096, 'x');
  stdout.write(header.slice(0, 4095));
  stdout.write(`${header.slice(4095)}\r\n\r\n`);
  const split = body.indexOf('🌐') + 1;
  stdout.write(body.subarray(0, split));
  for (let offset = split; offset < body.length - 1; offset += 257) {
    stdout.write(
      body.subarray(offset, Math.min(offset + 257, body.length - 1)),
    );
  }
  const tail = encode(first.id, 'next');
  stdout.write(
    Buffer.concat([
      body.subarray(-1),
      Buffer.from(`Content-Length: ${tail.length}\r\n\r`),
    ]),
  );
  stdout.write(Buffer.concat([Buffer.from('\n'), tail]));
  await expect(Promise.all([first.pending, second.pending])).resolves.toEqual([
    'next',
    result,
  ]);
});

test.each([
  'x'.repeat(4096),
  `${'Content-Length: 1\r\nX-Pad: '.padEnd(4097, 'x')}\r\n\r\n`,
  'Content-Length: 1048577\r\n\r\n',
  'Content-Length: 1\r\nContent-Length: 1\r\n\r\n',
])(
  'stdio rejects invalid framing (%#) before waiting for the body',
  async (header) => {
    const { request, stdout, rpc } = stdioFixture();
    const { pending } = request();
    stdout.write(header);
    expect(rpc.failed).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'lsp_protocol_error' });
  },
);

test('exit during a partial reply rejects pending and later requests and releases once', async () => {
  const { request, stdout, proc, rpc, release } = stdioFixture();
  const { pending } = request();
  stdout.write('Content-Length: 1048576\r\n\r\n{');
  proc.emit('exit', 1, null);
  await expect(pending).rejects.toMatchObject({ code: 'lsp_transport_closed' });
  await expect(rpc.request('shutdown')).rejects.toMatchObject({
    code: 'lsp_transport_closed',
  });
  await Promise.all([rpc.close(), rpc.close()]);
  expect(release).toHaveBeenCalledTimes(1);
});
