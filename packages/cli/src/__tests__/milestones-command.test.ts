import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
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
import { describeCliError } from '../cli.js';

/**
 * #5868: `station milestones` through `runCli` against a real
 * `http.createServer` that answers the feed's two person routes: the command
 * reaches each as a person (no station-control caller header), passes its
 * flags, prints only the documented projection, follows the stream across a
 * `missed` close, and reports a refusal with a nonzero exit.
 */

const milestone = (fields: Record<string, unknown>) => ({
  seq: 1_800_000_000_000,
  kind: 'turn.finished',
  sessionId: 'session-1',
  conversationId: 'conversation-1',
  projectId: 'project-1',
  turnId: 'turn-1',
  occurredAt: '2027-01-15T08:00:00.000Z',
  ...fields,
});

const PREVIEW_OFF = {
  success: false,
  code: 'feature_preview_disabled',
  error: 'Enable Milestone feed in Settings → Advanced → Feature previews.',
  previewId: 'milestone-feed',
  settingsPath: '/settings?view=feature-previews&highlight=feature-previews',
};

describe('station milestones', () => {
  let server: ReturnType<typeof createServer>;
  let apiBase = '';
  let consoleLog: MockInstance;
  let consoleError: MockInstance;
  /** SIGINT listeners before a test ran, to prove the command removes its own. */
  let sigintListeners = 0;
  /** What the poll route answers, in order; the last one repeats. */
  let pollReplies: Array<{ status: number; body: unknown }>;
  /** What each stream connection does, in order. */
  let streams: Array<(res: ServerResponse) => void>;
  const requests: Array<{
    pathname: string;
    search: URLSearchParams;
    headers: IncomingMessage['headers'];
  }> = [];

  const frame = (event: string, id: string, data: unknown) =>
    `event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;

  beforeEach(async () => {
    sigintListeners = process.listenerCount('SIGINT');
    consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    requests.length = 0;
    pollReplies = [];
    streams = [];
    server = createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      requests.push({
        pathname: url.pathname,
        search: url.searchParams,
        headers: req.headers,
      });
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (url.pathname === '/api/orchestration/milestones') {
        const reply =
          pollReplies.length > 1 ? pollReplies.shift()! : pollReplies[0];
        return reply
          ? send(reply.status, reply.body)
          : send(404, { success: false, error: 'Not found' });
      }
      if (url.pathname === '/api/orchestration/milestones/stream') {
        const next = streams.shift();
        if (!next) return send(404, PREVIEW_OFF);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return next(res);
      }
      send(404, { success: false, error: 'Unhandled route' });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  async function run(args: string[]) {
    const originalExitCode = process.exitCode;
    try {
      process.exitCode = undefined;
      const { runCli } = await import('../cli.js');
      await runCli([
        'milestones',
        ...args,
        `--api-base=${apiBase}`,
        '--credential=test-person',
      ]);
      return process.exitCode;
    } finally {
      process.exitCode = originalExitCode;
    }
  }
  const printed = () => consoleLog.mock.calls.map((call) => String(call[0]));
  const warned = () =>
    consoleError.mock.calls.map((call) => String(call[0])).join('\n');

  test('prints one line per milestone and the cursor to continue from, as the person', async () => {
    pollReplies = [
      {
        status: 200,
        body: {
          success: true,
          data: {
            milestones: [
              milestone({}),
              milestone({
                seq: 1_800_000_000_500,
                kind: 'person.needed',
                sessionId: 'session-2',
                turnId: undefined,
                projectId: undefined,
                requestId: 'request-9',
                occurredAt: '2027-01-15T08:00:00.500Z',
              }),
            ],
            cursor: 'm1.0123456789abcdef.abc',
          },
        },
      },
    ];
    expect(
      await run([
        '--project=station',
        '--after=m1.0123456789abcdef.1',
        '--limit=2',
      ]),
    ).toBe(undefined);
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]!.search)).toEqual({
      after: 'm1.0123456789abcdef.1',
      limit: '2',
      projectSlug: 'station',
    });
    // A person's credential, never a station-control caller.
    expect(requests[0]!.headers.authorization).toBe('Bearer test-person');
    expect(
      Object.keys(requests[0]!.headers).filter((name) =>
        name.startsWith('x-station-control'),
      ),
    ).toEqual([]);
    const lines = printed();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(
      /^2027-01-15T08:00:00\.000Z {2}turn\.finished +session-1 {2}turn turn-1, Project project-1$/,
    );
    expect(lines[1]).toMatch(
      /^2027-01-15T08:00:00\.500Z {2}person\.needed +session-2 {2}request request-9$/,
    );
    expect(lines[2]).toBe('Next: --after=m1.0123456789abcdef.abc');
  });

  test('--json prints the documented fields and drops anything else the Station sent', async () => {
    pollReplies = [
      {
        status: 200,
        body: {
          success: true,
          data: {
            milestones: [
              milestone({
                title: 'A title a newer Station might add',
                outputText: 'and its answer',
                pullRequest: { ref: '5868', owner: 'someone' },
              }),
            ],
            cursor: 'm1.0123456789abcdef.abc',
            missed: { reason: 'behind', earliestSeq: 1_800_000_000_000 },
            total: 12,
          },
        },
      },
    ];
    await run(['--json']);
    expect(JSON.parse(printed().join('\n'))).toEqual({
      milestones: [
        {
          seq: 1_800_000_000_000,
          kind: 'turn.finished',
          sessionId: 'session-1',
          conversationId: 'conversation-1',
          projectId: 'project-1',
          turnId: 'turn-1',
          pullRequest: { ref: '5868' },
          occurredAt: '2027-01-15T08:00:00.000Z',
        },
      ],
      cursor: 'm1.0123456789abcdef.abc',
      missed: { reason: 'behind', earliestSeq: 1_800_000_000_000 },
    });
  });

  test('says so when milestones were missed, and when there are none', async () => {
    pollReplies = [
      {
        status: 200,
        body: {
          success: true,
          data: {
            milestones: [],
            cursor: 'm1.0123456789abcdef.abc',
            missed: { reason: 'restarted' },
          },
        },
      },
    ];
    await run([]);
    expect(warned()).toMatch(/Missed milestones: Station restarted/);
    expect(printed()).toEqual([
      'No milestones.',
      'Next: --after=m1.0123456789abcdef.abc',
    ]);
  });

  test('with the preview off the command fails and names the preview and where to turn it on', async () => {
    pollReplies = [{ status: 404, body: PREVIEW_OFF }];
    for (const args of [[], ['--follow']]) {
      const error = await run(args).catch((caught) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(describeCliError(error)).toMatch(
        /Enable Milestone feed in Settings → Advanced → Feature previews/,
      );
    }
    expect(printed()).toEqual([]);
  });

  test('a Station that predates the feed is reported as too old, not as an empty feed', async () => {
    const error = await run([]).catch((caught) => caught);
    expect(describeCliError(error)).toMatch(
      /does not serve the milestone feed\. Update Station/,
    );
  });

  test('--follow prints each milestone as it arrives, carries on from where a closed stream left off, and ends on Ctrl-C with exit 130', async () => {
    streams = [
      (res) => {
        res.write(
          frame('milestone', 'cursor-1', milestone({ turnId: 'turn-1' })),
        );
        // The Station closes this reader: it fell behind.
        res.write(
          frame('missed', 'cursor-2', {
            reason: 'behind',
            earliestSeq: 1_800_000_000_900,
          }),
        );
        res.end();
      },
      (res) => {
        res.write(
          frame('milestone', 'cursor-3', milestone({ turnId: 'turn-9' })),
        );
      },
    ];
    const following = run(['--follow', '--json', '--after=cursor-0']);
    await expect.poll(() => printed().length, { timeout: 15_000 }).toBe(3);
    // Ctrl-C, as the terminal delivers it.
    process.emit('SIGINT');
    expect(await following).toBe(130);
    expect(printed().map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ frame: 'milestone', turnId: 'turn-1' }),
      { frame: 'missed', reason: 'behind', earliestSeq: 1_800_000_000_900 },
      expect.objectContaining({ frame: 'milestone', turnId: 'turn-9' }),
    ]);
    // The first connection resumed from --after, the second from the last
    // frame the first one delivered.
    expect(
      requests
        .filter((request) => request.pathname.endsWith('/stream'))
        .map((request) => request.headers['last-event-id']),
    ).toEqual(['cursor-0', 'cursor-2']);
    expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
  });

  test('--follow refuses --limit, and an unexpected argument', async () => {
    await expect(run(['--follow', '--limit=5'])).rejects.toThrow(
      '--limit applies to one page; --follow prints every one.',
    );
    await expect(run(['station'])).rejects.toThrow(
      'Unexpected argument: station. Use --project=<slug> to narrow to one Project.',
    );
    expect(requests).toEqual([]);
  });
});
