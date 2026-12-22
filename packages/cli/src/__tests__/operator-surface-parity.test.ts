import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AUTOMATION_OPERATOR_OPERATIONS,
  AUTOMATION_OPERATOR_SURFACE,
  type AutomationOperatorOperation,
} from '@kontourai/station-contracts/automation';
import {
  REVIEW_EVIDENCE_OPERATOR_SURFACE,
  type ReviewEvidenceOperatorOperation,
} from '@kontourai/station-contracts/review-evidence';
import {
  SCHEDULER_OPERATOR_SURFACE,
  type SchedulerOperatorOperation,
} from '@kontourai/station-contracts/scheduler';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { actionsFor } from '../help.js';
import { readBody } from './helpers/http-test-helpers.js';
import {
  completedReviewRequest,
  reviewReceipt,
} from './helpers/review-evidence-fixtures.js';

// The operator contracts name each verb's CLI action and HTTP route. Help
// advertises the actions and `surfaces.ts` dispatches them; these tests drive
// every contract entry through the real CLI and check the request it sends.

const RECEIPT_ID = reviewReceipt.receiptId;
const REVIEW_REQUEST =
  '{"requestId":"request-1","mode":"initial","target":{"kind":"git-range","projectSlug":"demo","baseRevision":"origin/main","headRevision":"HEAD"},"implementerAgentSlug":"terra","reviewers":[{"reviewerId":"reviewer-1","executorAgentSlug":"station","lens":{"id":"architecture","instructions":"Review exact seams."}}]}';

const REVIEW_ARGS: Record<ReviewEvidenceOperatorOperation, string[]> = {
  run: ['demo', `--data=${REVIEW_REQUEST}`],
  status: ['demo', 'request-1'],
  list: ['demo'],
  read: ['demo', RECEIPT_ID],
};

const SCHEDULE_ARGS: Record<SchedulerOperatorOperation, string[]> = {
  list: [],
  providers: [],
  stats: [],
  status: [],
  preview: ['0 9 * * *', '1'],
  logs: ['daily-report', '5'],
  create: ['--data={"name":"daily-report","prompt":"Generate report"}'],
  update: ['daily-report', '--data={"prompt":"Updated report"}'],
  run: ['daily-report'],
  enable: ['daily-report'],
  disable: ['daily-report'],
  delete: ['daily-report'],
};

function concretePath(template: string): string {
  return template
    .replace(':projectSlug', 'demo')
    .replace(':requestId', 'request-1')
    .replace(':receiptId', RECEIPT_ID)
    .replace(':target', 'daily-report');
}

const FINGERPRINT = 'f'.repeat(64);
const RULE_BODY =
  '{"name":"Diagnose","match":{"type":"github.workflow_run.completed","where":{"run.conclusion":"failure"}},"action":{"kind":"dispatch-task","projectId":"station","agentId":"repairer","instructions":"Diagnose.","budget":{"maxTurns":2,"maxTokens":1000,"maxWallRuntimeMs":60000}},"rateLimit":{"maxStartsPerHour":1}}';
const AUTOMATION_ARGS: Record<AutomationOperatorOperation, string[]> = {
  'list-sources': [],
  'create-source': [
    '--data={"kind":"github-poll","name":"Main","repository":"kontourai/station"}',
  ],
  'enable-source': ['source-1'],
  'disable-source': ['source-1'],
  'delete-source': ['source-1'],
  'list-rules': [],
  'create-rule': [
    `--data=${RULE_BODY.replace('{', '{"sourceId":"source-1",')}`,
  ],
  'update-rule': ['rule-1', `--data=${RULE_BODY}`],
  'enable-rule': ['rule-1'],
  'disable-rule': ['rule-1'],
  'delete-rule': ['rule-1'],
  deliveries: ['--limit=5'],
  episodes: [],
  'retry-episode': ['rule-1', '42'],
  'answer-step': ['a'.repeat(64), 'b'.repeat(32), 'yes'],
  'reset-stream': ['source-1', 'issue'],
};
const AUTOMATION_TARGETS: Partial<Record<AutomationOperatorOperation, string>> =
  {
    'enable-source': 'source-1',
    'disable-source': 'source-1',
    'delete-source': 'source-1',
    'update-rule': 'rule-1',
    'enable-rule': 'rule-1',
    'disable-rule': 'rule-1',
    'delete-rule': 'rule-1',
    'retry-episode': encodeURIComponent('rule-1:42'),
    'answer-step': 'a'.repeat(64),
    'reset-stream': 'source-1',
  };

const automationPage = {
  deliveries: [
    {
      deliveryKey: 'a'.repeat(64),
      sourceId: 'source-1',
      semanticKey: 'workflow_run:1:1:completed',
      eventType: 'github.workflow_run.completed',
      receivedAt: '2026-11-04T00:00:00.000Z',
      updatedAt: '2026-11-04T00:00:00.000Z',
      outcome: 'matched',
      ruleId: 'rule-observe',
      decisions: [
        {
          ruleId: 'rule-observe',
          ruleName: 'Observe',
          mode: 'observe',
          outcome: 'would-start',
          actionKind: 'dispatch-task',
          projectId: 'station',
          agentId: 'repairer',
          episodeId: '1',
          decidedAt: '2026-11-04T00:00:00.000Z',
        },
      ],
    },
  ],
  polls: [],
};
const requests: string[] = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  requests.push(`${req.method} ${url.pathname}`);
  if (req.method !== 'GET') await readBody(req);
  // The review client validates what it reads back, so its routes answer with
  // real shapes; scheduler replies are printed as-is.
  const reviews = url.pathname.match(/^\/api\/projects\/demo\/reviews(\/.*)?$/);
  const data = !reviews
    ? url.pathname === '/automations/deliveries'
      ? automationPage
      : url.pathname === '/automations/rules' ||
          url.pathname === '/automations/sources'
        ? { configurationFingerprint: FINGERPRINT, rules: [], sources: [] }
        : {}
    : reviews[1]?.startsWith('/requests/') || req.method === 'POST'
      ? completedReviewRequest
      : reviews[1]
        ? reviewReceipt
        : [reviewReceipt];
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ success: true, data }));
});
let apiBase = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  apiBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  requests.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return () => vi.restoreAllMocks();
});

async function dispatch(command: string, args: string[]): Promise<string[]> {
  const { runCli } = await import('../cli.js');
  await runCli([command, ...args, `--api-base=${apiBase}`]);
  return [...requests];
}

describe('independent review operator surface', () => {
  it('help advertises exactly the contract CLI actions', () => {
    expect(actionsFor('review')).toEqual(
      Object.values(REVIEW_EVIDENCE_OPERATOR_SURFACE).map(({ cli }) => cli),
    );
  });

  it.each(
    Object.entries(REVIEW_EVIDENCE_OPERATOR_SURFACE) as Array<
      [
        ReviewEvidenceOperatorOperation,
        { cli: string; method: string; path: string },
      ]
    >,
  )('review %s dispatches to its contract route', async (operation, entry) => {
    expect(
      await dispatch('review', [entry.cli, ...REVIEW_ARGS[operation]]),
    ).toEqual([`${entry.method} ${concretePath(entry.path)}`]);
  });
});

describe('scheduler operator surface', () => {
  it('help advertises exactly the contract CLI actions plus the jobs alias', () => {
    expect(actionsFor('schedule')).toEqual([
      'list',
      'jobs',
      ...Object.values(SCHEDULER_OPERATOR_SURFACE)
        .map(({ cli }) => cli)
        .filter((action) => action !== 'list'),
    ]);
  });

  it.each(
    Object.entries(SCHEDULER_OPERATOR_SURFACE) as Array<
      [
        SchedulerOperatorOperation,
        { cli: string; method: string; path: string },
      ]
    >,
  )(
    'schedule %s dispatches to its contract route',
    async (operation, entry) => {
      expect(
        await dispatch('schedule', [entry.cli, ...SCHEDULE_ARGS[operation]]),
      ).toEqual([`${entry.method} ${concretePath(entry.path)}`]);
    },
  );

  // This server answers no handshake a client can read, as an old one may.
  it.each([
    [
      'create',
      ['--data={"name":"d","prompt":"p","check":{"script":"exit 0"}}'],
    ],
    ['update', ['d', '--data={"check":{"script":"exit 0"}}']],
  ])(
    'schedule %s sends no check script to a Station that may drop it',
    async (action, args) => {
      await expect(dispatch('schedule', [action, ...args])).rejects.toThrow(
        /check scripts, so nothing was saved/,
      );
      expect(
        requests.filter((request) => request.includes('/scheduler/')),
      ).toEqual([]);
    },
  );

  it('schedule jobs is the list alias', async () => {
    const { method, path } = SCHEDULER_OPERATOR_SURFACE.list;
    expect(await dispatch('schedule', ['jobs'])).toEqual([`${method} ${path}`]);
  });
});

describe('automation operator surface', () => {
  it('help advertises exactly the contract CLI actions (#4513)', () => {
    expect(actionsFor('automation')).toEqual(
      AUTOMATION_OPERATOR_OPERATIONS.map(
        (operation) => AUTOMATION_OPERATOR_SURFACE[operation].cli,
      ),
    );
  });

  it.each(AUTOMATION_OPERATOR_OPERATIONS)(
    'automation %s dispatches to its contract route',
    async (operation) => {
      const entry = AUTOMATION_OPERATOR_SURFACE[operation];
      const target = AUTOMATION_TARGETS[operation];
      const path = (
        target ? entry.path.replace(':target', target) : entry.path
      ).replace(':stream', 'issue');
      const sent = await dispatch('automation', [
        entry.cli,
        ...AUTOMATION_ARGS[operation],
      ]);
      // A fingerprinted change reads the current fingerprint first; the
      // change itself is always the last request.
      expect(sent.at(-1)).toBe(`${entry.method} ${path}`);
    },
  );

  it('prints each delivery rule mode and decision (#4509)', async () => {
    await dispatch('automation', ['deliveries']);
    const printed = vi
      .mocked(console.log)
      .mock.calls.map((call) => call.join(' '))
      .concat(
        vi
          .mocked(process.stdout.write)
          .mock.calls.map((call) => String(call[0])),
      )
      .join('\n');
    const json = JSON.parse(printed.slice(printed.indexOf('{')));
    expect(json.deliveries[0].decisions).toEqual(
      automationPage.deliveries[0]!.decisions,
    );
  });

  it('refuses a non-numeric or zero limit before any request', async () => {
    // `--limit=0` used to pass the check whose own message says "positive".
    for (const limit of ['--limit=lots', '--limit=0', '--limit']) {
      await expect(
        dispatch('automation', ['deliveries', limit]),
        limit,
      ).rejects.toThrow('--limit must be a positive integer.');
    }
    expect(requests).toEqual([]);
  });
});
