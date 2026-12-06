import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';

/**
 * `station conversation delete <agent> <conversationId> --confirm`, driven
 * through `runCli` against a real HTTP server standing in for the owner-scoped
 * delete route. `bin.ts` turns a rejection of `runCli` into a printed error and
 * exit code 1, so a "not found" the CLI swallowed would exit 0 with nothing
 * deleted: the chat stays in the person's history and a script is told it went.
 */
describe('station conversation delete over HTTP', () => {
  let server: ReturnType<typeof createServer>;
  let apiBase = '';
  let consoleLog: MockInstance;
  const requests: Array<{ method: string; path: string }> = [];
  let reply: { status: number; body: unknown };

  beforeEach(async () => {
    consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    requests.length = 0;
    reply = { status: 200, body: { success: true } };
    server = createServer((req, res) => {
      requests.push({
        method: req.method ?? 'GET',
        path: new URL(req.url ?? '/', 'http://127.0.0.1').pathname,
      });
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise((resolve) => server.close(resolve));
  });

  test('a conversation Station cannot find is an error the process exits non-zero on', async () => {
    reply = {
      status: 404,
      body: {
        success: false,
        error: 'Conversation not found',
        code: 'owned_conversation_not_found',
      },
    };
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'conversation',
        'delete',
        'ops-agent',
        'conversation-1',
        '--confirm',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('Conversation not found');
    expect(requests).toEqual([
      {
        method: 'DELETE',
        path: '/agents/ops-agent/conversations/conversation-1/owned',
      },
    ]);
  });

  test('a deleted conversation prints the result and does not throw', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'conversation',
      'delete',
      'ops-agent',
      'conversation-1',
      '--confirm',
      `--api-base=${apiBase}`,
    ]);

    expect(consoleLog).toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  test('without --confirm nothing is sent', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'conversation',
        'delete',
        'ops-agent',
        'conversation-1',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('--confirm');
    expect(requests).toEqual([]);
  });
});
