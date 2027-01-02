import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as processUtils from '../../infra/process-utils.js';
import { LspStdio } from '../lsp-stdio.js';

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
