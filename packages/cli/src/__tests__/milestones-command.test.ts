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
 * only the documented projection, follows by polling across a `missed` page,
 * and reports a refusal with a nonzero exit.
 */

/** A turn id an older Station might still send; it is never printed. */
const TURN_1 = `turn:${'1'.padStart(64, '0')}`;

const milestone = (fields: Record<string, unknown>) => ({
  kind: 'turn.finished',
  sessionId: 'session-1',
  conversationId: 'conversation-1',
  projectId: 'project-1',
  turnId: TURN_1,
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
  /** Responses left open: a poll Station is holding. */
  const heldOpen: ServerResponse[] = [];
  const requests: Array<{
    pathname: string;
    search: URLSearchParams;
    headers: IncomingMessage['headers'];
  }> = [];

  beforeEach(async () => {
    sigintListeners = process.listenerCount('SIGINT');
    consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    requests.length = 0;
    pollReplies = [];
    heldOpen.length = 0;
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
        if (!reply) return send(404, { success: false, error: 'Not found' });
        // `hold`: Station found nothing yet and keeps the poll open.
        if (reply.body === 'hold') return void heldOpen.push(res);
        return send(reply.status, reply.body);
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
                kind: 'person.needed',
                sessionId: 'session-2',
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
    expect(lines[0]).toBe(
      `2027-01-15T08:00:00.000Z  ${'turn.finished'.padEnd(29)}  session-1  Project project-1`,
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
            // A field an older Station sent is dropped like any other.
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
          kind: 'turn.finished',
          sessionId: 'session-1',
          conversationId: 'conversation-1',
          projectId: 'project-1',
          pullRequest: { ref: '5868' },
          occurredAt: '2027-01-15T08:00:00.000Z',
        },
      ],
      cursor: 'm1.0123456789abcdef.abc',
      missed: { reason: 'behind' },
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
    expect(warned()).toMatch(
      /Missed milestones: the feed cannot continue from that cursor/,
    );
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

  test('--follow keeps polling: it prints each milestone as it arrives, says when some were missed and carries on from that page, and ends on Ctrl-C with exit 130', async () => {
    const page = (cursor: string, extra: Record<string, unknown>) => ({
      status: 200,
      body: { success: true, data: { milestones: [], cursor, ...extra } },
    });
    pollReplies = [
      page('cursor-1', { milestones: [milestone({ requestId: 'r1' })] }),
      // Nothing happened for the whole of one poll.
      page('cursor-2', {}),
      // The reader fell behind: the page says so and carries what is held.
      page('cursor-3', {
        missed: { reason: 'behind' },
        milestones: [milestone({ requestId: 'r3' })],
      }),
      page('cursor-4', { milestones: [milestone({ requestId: 'r4' })] }),
      { status: 200, body: 'hold' },
    ];
    const following = run(['--follow', '--json', '--after=cursor-0']);
    await expect.poll(() => heldOpen.length, { timeout: 15_000 }).toBe(1);
    // Ctrl-C, as the terminal delivers it, while a poll is held.
    process.emit('SIGINT');
    expect(await following).toBe(130);
    expect(printed().map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ frame: 'milestone', requestId: 'r1' }),
      { frame: 'missed', reason: 'behind' },
      expect.objectContaining({ frame: 'milestone', requestId: 'r3' }),
      expect.objectContaining({ frame: 'milestone', requestId: 'r4' }),
    ]);
    // No turn id, even from a Station that still sends one.
    for (const text of ['turnId', 'turn:'])
      expect(printed().join(' ')).not.toContain(text);
    // Each poll continued from the cursor the one before returned, asked
    // Station to hold it, and never asked for a stream.
    expect(requests.map((request) => request.pathname)).toEqual(
      Array(5).fill('/api/orchestration/milestones'),
    );
    expect(requests.map((request) => request.search.get('after'))).toEqual([
      'cursor-0',
      'cursor-1',
      'cursor-2',
      'cursor-3',
      'cursor-4',
    ]);
    expect(
      requests.every((request) => request.search.get('waitMs') === '50000'),
    ).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
  });

  test.each([
    [401, 'authentication_required'],
    [403, 'insufficient_scope'],
    [403, 'authority_changed'],
    [503, 'authentication_unavailable'],
  ] as const)(
    '--follow ends with the refusal, and does not ask again, on %s `%s`',
    async (status, code) => {
      pollReplies = [
        {
          status: 200,
          body: {
            success: true,
            data: { milestones: [milestone({})], cursor: 'cursor-1' },
          },
        },
        { status, body: { error: { code } } },
      ];
      // The command fails, which is how the CLI exits non-zero.
      const error = await run(['--follow']).catch((caught) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ status, code });
      expect(printed()).toHaveLength(1);
      expect(requests).toHaveLength(2);
      expect(process.listenerCount('SIGINT')).toBe(sigintListeners);
    },
  );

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
