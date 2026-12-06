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
 * `http.createServer` that answers the feed's route: the command reaches it
 * as a person (no station-control caller header), passes its flags, prints
 * only the documented projection, follows by asking again after the interval,
 * and ends with a short line and a nonzero exit when Station refuses.
 */

const PREVIEW_OFF = {
  success: false,
  code: 'feature_preview_disabled',
  error: 'Enable Milestone feed in Settings → Advanced → Feature previews.',
  previewId: 'milestone-feed',
  settingsPath: '/settings?view=feature-previews&highlight=feature-previews',
};

const milestone = (fields: Record<string, unknown> = {}) => ({
  kind: 'turn.finished',
  sessionId: 'session-1',
  conversationId: 'conversation-1',
  at: '2027-01-15T08:00:00.000Z',
  ...fields,
});

const page = (
  milestones: unknown[],
  cursor: string,
  more = false,
): { status: number; body: unknown } => ({
  status: 200,
  body: { success: true, data: { milestones, cursor, more } },
});

describe('station milestones', () => {
  let server: ReturnType<typeof createServer>;
  let apiBase = '';
  let consoleLog: MockInstance;
  /** SIGINT listeners before a test ran, to prove the command removes its own. */
  let sigintListeners = 0;
  /** What the route answers, in order; the last one repeats. */
  let replies: Array<{ status: number; body: unknown }>;
  const requests: Array<{
    pathname: string;
    search: URLSearchParams;
    headers: IncomingMessage['headers'];
    at: number;
  }> = [];

  beforeEach(async () => {
    sigintListeners = process.listenerCount('SIGINT');
    consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    requests.length = 0;
    replies = [];
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      requests.push({
        pathname: url.pathname,
        search: url.searchParams,
        headers: req.headers,
        at: Date.now(),
      });
      const reply = replies.length > 1 ? replies.shift()! : replies[0];
      res.writeHead(reply?.status ?? 404, {
        'Content-Type': 'application/json',
      });
      res.end(JSON.stringify(reply?.body ?? { success: false }));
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

  test('prints one line per milestone and the cursor to continue from, as the person, for the Project in the path', async () => {
    replies = [
      page(
        [
          milestone(),
          milestone({
            kind: 'person.needed',
            sessionId: 'session-2',
            conversationId: undefined,
            at: '2027-01-15T08:00:00.500Z',
          }),
        ],
        'cursor-2',
        true,
      ),
    ];
    expect(
      await run(['--project=station', '--after=cursor-1', '--limit=2']),
    ).toBe(undefined);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toBe('/api/orchestration/milestones/station');
    expect(Object.fromEntries(requests[0]!.search)).toEqual({
      after: 'cursor-1',
      limit: '2',
    });
    // A person's credential, never a station-control caller.
    expect(requests[0]!.headers.authorization).toBe('Bearer test-person');
    expect(
      Object.keys(requests[0]!.headers).filter((name) =>
        name.startsWith('x-station-control'),
      ),
    ).toEqual([]);
    expect(printed()).toEqual([
      `2027-01-15T08:00:00.000Z  ${'turn.finished'.padEnd(13)}  session-1`,
      `2027-01-15T08:00:00.500Z  ${'person.needed'.padEnd(13)}  session-2`,
      'Next: --after=cursor-2',
      'More: read again at once.',
    ]);
  });

  test('--json prints the documented fields and drops anything else the Station sent', async () => {
    replies = [
      page(
        [
          milestone({
            title: 'A title a newer Station might add',
            outputText: 'and its answer',
            turnId: 'turn:abc',
            projectId: 'project-1',
          }),
        ],
        'cursor-2',
      ),
    ];
    await run(['--project=station', '--json']);
    expect(JSON.parse(printed().join('\n'))).toEqual({
      milestones: [
        {
          kind: 'turn.finished',
          sessionId: 'session-1',
          conversationId: 'conversation-1',
          at: '2027-01-15T08:00:00.000Z',
        },
      ],
      cursor: 'cursor-2',
      more: false,
    });
  });

  test('says so when there are none', async () => {
    replies = [page([], 'cursor-1')];
    await run(['--project=station']);
    expect(printed()).toEqual(['No milestones.', 'Next: --after=cursor-1']);
  });

  test('a Project is required, a positional is refused, and --interval belongs to --follow', async () => {
    await expect(run([])).rejects.toThrow(
      'Name the Project with --project=<slug>.',
    );
    await expect(run(['station'])).rejects.toThrow(
      'Unexpected argument: station. Name the Project with --project=<slug>.',
    );
    await expect(run(['--project=a', '--interval=2'])).rejects.toThrow(
      '--interval applies to --follow.',
    );
    await expect(
      run(['--project=a', '--follow', '--limit=5']),
    ).rejects.toThrow('--limit applies to one page; --follow prints every one.');
    expect(requests).toEqual([]);
  });

  test.each(['0', '0.5', '-1', 'soon', '1s'])(
    '--interval=%s is refused before anything is asked',
    async (interval) => {
      await expect(
        run(['--project=a', '--follow', `--interval=${interval}`]),
      ).rejects.toThrow(/--interval is a number of seconds, at least 1\./u);
      expect(requests).toEqual([]);
    },
  );

  test('with the preview off the command fails and names the preview and where to turn it on', async () => {
    replies = [{ status: 404, body: PREVIEW_OFF }];
    for (const args of [[], ['--follow']]) {
      const error = await run(['--project=a', ...args]).catch(
        (caught) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect(describeCliError(error)).toMatch(
        /Enable Milestone feed in Settings → Advanced → Feature previews/,
      );
    }
    expect(printed()).toEqual([]);
  });

  test('a Station that predates the feed is reported as too old, not as an empty feed', async () => {
    const error = await run(['--project=a']).catch((caught) => caught);
    expect(describeCliError(error)).toMatch(
      /does not serve the milestone feed\. Update Station/,
    );
  });

  test('--follow asks again after the interval, prints each milestone once as it is found, and ends on Ctrl-C with exit 130', async () => {
    replies = [
      page([], 'cursor-1'),
      page([milestone({ sessionId: 'session-a' })], 'cursor-2'),
      page([], 'cursor-3'),
      page([milestone({ sessionId: 'session-b' })], 'cursor-4'),
      page([], 'cursor-5'),
    ];
    const following = run(['--project=a', '--follow', '--interval=1', '--json']);
    await expect
      .poll(() => requests.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(5);
    // Ctrl-C, as the terminal delivers it, while the follower is waiting.
    process.emit('SIGINT');
    expect(await following).toBe(130);
    expect(printed().map((line) => JSON.parse(line).sessionId)).toEqual([
      'session-a',
      'session-b',
    ]);
    // Each read continued from the cursor the one before returned, and each
    // that found nothing waited the interval.
    expect(requests.slice(0, 5).map((r) => r.search.get('after'))).toEqual([
      null,
      'cursor-1',
      'cursor-2',
      'cursor-3',
      'cursor-4',
    ]);
    for (const n of [1, 2, 3, 4])
      expect(requests[n]!.at - requests[n - 1]!.at).toBeGreaterThanOrEqual(950);
    expect(
      requests.every(
        (r) => r.pathname === '/api/orchestration/milestones/a',
      ),
    ).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
  });

  test.each([
    [401, 'authentication_required'],
    [403, 'insufficient_scope'],
    [503, 'authentication_unavailable'],
    [404, 'feature_preview_disabled'],
  ] as const)(
    '--follow ends with the refusal, and does not ask again, on %s `%s`',
    async (status, code) => {
      replies = [
        page([milestone()], 'cursor-1', true),
        {
          status,
          body:
            status === 404
              ? PREVIEW_OFF
              : { error: { code } },
        },
      ];
      // The command fails, which is how the CLI exits non-zero, with one line.
      const error = await run(['--project=a', '--follow']).catch(
        (caught) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ status });
      expect(describeCliError(error).split('\n')).toHaveLength(1);
      expect(printed()).toHaveLength(1);
      expect(requests).toHaveLength(2);
      expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
    },
  );
});
