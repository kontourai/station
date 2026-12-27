/**
 * What another Station may call: the exact routes the table lets through, and
 * every address this Station itself calls on another one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  isStationCommand,
  PEER_CHAT_CALLS,
  stationMayCall,
} from '../station-connection-calls.js';
import FIRST_VERSION from './fixtures/station-calls-first-version.json' with {
  type: 'json',
};
import { scanRegisteredLeafRoutes } from './pairing-route-leaf-scan.js';

const SERVER_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const STAGE = 'stage_01234567-89ab-4cde-8fab-0123456789ab';
const DELEGATION = 'orchestration:read orchestration:operate';
const may = (method: string, address: string, scope = DELEGATION): boolean => {
  const url = new URL(address, 'http://station.test');
  return stationMayCall({
    method,
    path: url.pathname,
    query: url.searchParams,
    scope,
  });
};

/** What an address must be asked with to be a Station's call at all. */
const NEEDS: Record<string, string> = {
  '/api/orchestration/events': '?threadId=x1',
  '/api/analytics/usage-rollup': '?localOnly=1',
};
/** Every real route, called with an id where its pattern has one. */
const routes = [
  ...new Map(
    scanRegisteredLeafRoutes(
      join(SERVER_ROOT, 'runtime/routes/runtime-routes.ts'),
    ).map(({ method, path }) => [`${method} ${path}`, { method, path }]),
  ).values(),
];
const letThrough = (scope: string) =>
  routes
    .filter(({ method, path }) =>
      may(
        method,
        `${path
          .replace('/:stageId', `/${STAGE}`)
          .replace(/:[A-Za-z]+(?:\{[^}]*\})?/g, 'x1')}${NEEDS[path] ?? ''}`,
        scope,
      ),
    )
    .map(({ method, path }) => `${method} ${path}`)
    .sort();

test('the routes a connected Station can reach are exactly these', () => {
  expect(routes.length).toBeGreaterThan(1_000);
  expect(
    letThrough(DELEGATION),
    'A route is now open to other Stations, or no longer is. If a Station needs it, list it in station-connection-calls.ts and here; if not, close it there.',
  ).toEqual([
    'DELETE /api/orchestration/attachment-staging/:stageId',
    'DELETE /api/orchestration/conversations/:conversationId/inbox/:clientTurnId',
    'GET /api/agents',
    'GET /api/agents/:slug',
    'GET /api/analytics/usage-rollup',
    'GET /api/attachments/:ref',
    'GET /api/auth/authority',
    'GET /api/connections/:id',
    'GET /api/connections/agents',
    'GET /api/connections/models',
    'GET /api/conversations/:id/open',
    'GET /api/conversations/search',
    'GET /api/orchestration/attachment-staging/capability',
    'GET /api/orchestration/commands/receipts',
    'GET /api/orchestration/commands/receipts/:commandId',
    'GET /api/orchestration/conversations/:conversationId/context-boundary/:idempotencyKey',
    'GET /api/orchestration/conversations/:conversationId/event-window',
    'GET /api/orchestration/conversations/:conversationId/inbox',
    'GET /api/orchestration/conversations/:conversationId/turn-deliveries/:clientTurnId',
    'GET /api/orchestration/conversations/:conversationId/usage-tree',
    'GET /api/orchestration/delegations/:taskId',
    'GET /api/orchestration/delegations/:taskId/events',
    'GET /api/orchestration/delegations/attempts/:attemptId',
    'GET /api/orchestration/events',
    'GET /api/orchestration/providers',
    'GET /api/orchestration/providers/:provider/commands',
    'GET /api/orchestration/providers/:provider/models',
    'GET /api/orchestration/session-reads/:sessionId/turn-directory',
    'GET /api/orchestration/sessions',
    'GET /api/orchestration/sessions/:threadId',
    'GET /api/orchestration/sessions/:threadId/checkpoint-restores',
    'GET /api/orchestration/sessions/:threadId/checkpoints',
    'GET /api/orchestration/sessions/:threadId/child-work/:childId/instructions',
    'GET /api/orchestration/sessions/:threadId/child-work/:childId/transcript',
    'GET /api/orchestration/sessions/:threadId/content/:ref',
    'GET /api/orchestration/sessions/:threadId/event-page',
    'GET /api/orchestration/sessions/:threadId/event-window',
    'GET /api/orchestration/sessions/:threadId/input-requests/:requestId',
    'GET /api/orchestration/sessions/:threadId/requests/:requestId',
    'GET /api/orchestration/sessions/:threadId/requests/:requestId/content-binding',
    'GET /api/orchestration/sessions/:threadId/usage-limit',
    'GET /api/orchestration/sessions/read-model',
    'GET /api/projects',
    'GET /api/projects/:slug',
    'GET /api/settings/managed-policy',
    'GET /api/system/machine',
    'GET /api/system/machine-load',
    'POST /agents/:slug/conversation-imports',
    'POST /api/orchestration/attachment-staging/prepare',
    'POST /api/orchestration/attachment-staging/reconcile',
    'POST /api/orchestration/chat',
    'POST /api/orchestration/chat/:conversationId/continue',
    'POST /api/orchestration/chat/background',
    'POST /api/orchestration/chat/delegated',
    'POST /api/orchestration/commands',
    'POST /api/orchestration/conversations/:conversationId/inbox',
    'POST /api/orchestration/delegations',
    'POST /api/orchestration/delegations/:taskId/continue',
    'POST /api/orchestration/delegations/:taskId/interrupt',
    'POST /api/orchestration/delegations/:taskId/respond',
    'POST /api/orchestration/delegations/options',
    'POST /api/project-contributions/query',
    'PUT /api/orchestration/attachment-staging/:stageId',
  ]);
});

test('inference and home transfer open their own family, and only with their permission', () => {
  const plain = new Set(letThrough(DELEGATION));
  const added = (permission: string) =>
    letThrough(`${DELEGATION} ${permission}`).filter(
      (route) => !plain.has(route),
    );
  expect(added('inference:invoke')).toEqual([
    'GET /api/connections/model-inventory',
    'GET /api/inference/manifest',
    'GET /v1/models',
    'POST /api/inference/completions',
    'POST /v1/chat/completions',
    'POST /v1/messages',
  ]);
  const home = added('home:transfer');
  expect(home.length).toBeGreaterThan(10);
  expect(
    home.filter((route) => !/^[A-Z]+ \/api\/home-authority\//.test(route)),
  ).toEqual([]);
});

describe('what the query must say', () => {
  test.each([
    ['one chat’s events', '/api/orchestration/events?threadId=a', true],
    ['everybody’s events', '/api/orchestration/events', false],
    [
      'two chats named at once',
      '/api/orchestration/events?threadId=a&threadId=b',
      false,
    ],
    [
      'this Station’s own usage',
      '/api/analytics/usage-rollup?localOnly=1',
      true,
    ],
    ['usage asked further on', '/api/analytics/usage-rollup', false],
    [
      'usage with both answers',
      '/api/analytics/usage-rollup?localOnly=1&localOnly=0',
      false,
    ],
    [
      'work on a third Station',
      '/api/orchestration/delegations/t1?environmentId=c',
      false,
    ],
    ['its own work', '/api/orchestration/delegations/t1', true],
    [
      'everybody’s events through one chat’s stream',
      '/api/orchestration/events?threadId=a&includeGeneral=1',
      false,
    ],
    [
      'a page of a session',
      '/api/orchestration/sessions/a?view=window-v1&turnLimit=3',
      true,
    ],
    ['the whole session', '/api/orchestration/sessions/a', true],
    [
      'another view of a session',
      '/api/orchestration/sessions/a?view=workspace-collisions-v1',
      false,
    ],
    [
      'a page named twice',
      '/api/orchestration/sessions/a?view=window-v1&view=x',
      false,
    ],
    [
      'the changed files of a turn',
      '/api/orchestration/sessions/a/checkpoints?diff=turn',
      false,
    ],
    [
      'which time a request was asked',
      '/api/orchestration/sessions/a/requests/r?eventId=e',
      true,
    ],
    [
      'usage of one of the owner’s Projects',
      '/api/analytics/usage-rollup?localOnly=1&projectSlug=kites',
      false,
    ],
  ])('%s', (_name, address, allowed) => {
    expect(may('GET', address)).toBe(allowed);
  });
});

test('a parameter nobody listed is refused, whatever the address', () => {
  const all = `${DELEGATION} inference:invoke home:transfer`;
  const open = routes.flatMap(({ method, path }) => {
    const address = `${path
      .replace('/:stageId', `/${STAGE}`)
      .replace(/:[A-Za-z]+(?:\{[^}]*\})?/g, 'x1')}`;
    const needs = NEEDS[path] ?? '';
    return may(method, `${address}${needs}`, all)
      ? [{ method, address, needs }]
      : [];
  });
  expect(open.length).toBeGreaterThan(70);
  expect(
    open
      .filter(({ method, address, needs }) =>
        may(method, `${address}${needs || '?'}&somethingNew=1`, all),
      )
      .map(({ method, address }) => `${method} ${address}`),
  ).toEqual([]);
});

test('only the commands Stations send', () => {
  expect(
    [
      'interruptTurn',
      'steerTurn',
      'steerTurnOnce',
      'inspectSteerInput',
      'respondToRequest',
      'stopSession',
      'discardDraft',
      'setApprovalMode',
      'adoptSession',
      'startSession',
      'anythingNew',
    ].filter(isStationCommand),
  ).toEqual([
    'interruptTurn',
    'steerTurn',
    'steerTurnOnce',
    'inspectSteerInput',
    'respondToRequest',
    'stopSession',
    'discardDraft',
  ]);
});

/** Files that put another Station's credential on a request, and what they call. */
const SENDERS: Record<string, readonly string[]> = {
  'services/remote-stations/remote-station-forwarder.ts': [
    // Used by the delegation code and the chat tunnel, below.
  ],
  'tools/station-control-delegation.ts': [
    'GET /.well-known/station/v1',
    'POST /api/orchestration/delegations',
    'POST /api/orchestration/delegations/options',
    'GET /api/orchestration/delegations/x1',
    'GET /api/orchestration/delegations/x1?includeSettlement=1&settlementAttemptId=a',
    'GET /api/orchestration/delegations/x1/events',
    'GET /api/orchestration/delegations/x1/events?cursor=c&limit=5',
    'GET /api/orchestration/delegations/attempts/x1',
    'POST /api/orchestration/delegations/x1/continue',
    'POST /api/orchestration/delegations/x1/respond',
    'POST /api/orchestration/delegations/x1/interrupt',
    'GET /api/orchestration/sessions/read-model',
    'GET /api/orchestration/sessions/read-model?limit=5',
    'GET /api/orchestration/sessions/x1',
    'GET /api/orchestration/sessions/x1/event-page?afterSequence=1&limit=5',
    'GET /api/orchestration/sessions/x1/requests/x1/content-binding',
    'POST /api/orchestration/commands',
    'POST /api/orchestration/chat',
    'POST /api/orchestration/chat/background',
    'POST /api/orchestration/chat/delegated',
    'POST /api/orchestration/chat/x1/continue',
    'GET /api/agents',
    'GET /api/agents/x1',
    'GET /api/projects/x1',
    'GET /api/connections/agents',
    'GET /api/connections/models',
    'GET /api/connections/x1',
  ],
  'routes/environments/peer-chat-routes.ts': [
    'POST /agents/x1/conversation-imports',
    'GET /api/auth/authority',
  ],
  'services/projects/fleet-placement.ts': [
    'POST /api/project-contributions/query?includeRunnerCapacity=1',
    'POST /api/orchestration/delegations/options',
  ],
  'services/orchestration/standing-agent-peer.ts': [
    'GET /api/orchestration/conversations/x1/inbox',
    'GET /api/agents/x1',
  ],
  'services/peers/peer-machine-facts-service.ts': ['GET /api/system/machine'],
  'services/peers/peer-machine-load-service.ts': [
    'GET /api/system/machine-load',
  ],
  'services/ssh/remote-session-reader.ts': [
    'GET /api/orchestration/sessions/read-model',
    'GET /api/orchestration/sessions/x1?view=window-v1',
    'GET /api/conversations/search?query=x',
  ],
  'analytics/usage-rollup-service.ts': [
    'GET /api/analytics/usage-rollup?from=a&to=b&localOnly=1&pageSize=50&groupBy=day&cursor=c&drilldown=0&includeAggregate=1',
  ],
  'services/inference/fleet-candidate-service.ts': [
    'GET /api/inference/manifest',
  ],
  'services/inference/fleet-probe-service.ts': [
    'POST /api/inference/completions',
  ],
  'runtime/conversation/fleet-inference-model.ts': [
    'POST /api/inference/completions',
  ],
  'services/orchestration/home-transfer-room-probe.ts': [
    'POST /api/home-authority/rooms/x1/identity',
  ],
  'runtime/routes/project-room-mirror-transport.ts': [
    'POST /api/home-authority/project-rooms/mirror',
  ],
  'runtime/routes/project-room-setup-transport.ts': [
    'POST /api/home-authority/project-rooms/standby',
  ],
};
const ALL = `${DELEGATION} inference:invoke home:transfer`;

test.each(
  Object.entries(SENDERS).flatMap(([file, calls]) =>
    calls.map((call) => [call, file] as const),
  ),
)('%s, which this Station calls on another (%s)', (call) => {
  const [method, address] = call.split(' ') as [string, string];
  expect(may(method, address, ALL)).toBe(true);
});

describe('two Stations of different versions', () => {
  // What the first version with a list lets through, each address with the
  // parameters it knows. That version is out and never changes, so neither
  // does the file.
  const first = Object.entries(FIRST_VERSION).map(([route, names]) => {
    const [method = '', path = ''] = route.split(' ');
    const address = path
      .replace('/:stageId', `/${STAGE}`)
      .replace(/:[A-Za-z]+/g, 'x1');
    return { route, method, path, address, names: names as string[] };
  });

  /** Learned since: the call, and what the other Station announces first. */
  const ANNOUNCED = new Map<string, string>([]);
  /** Its routes need this parameter, so no update breaks what works there. */
  const WORKS_SINCE = new Set([
    'GET /api/orchestration/sessions/x1/requests/x1?eventId',
    'GET /api/orchestration/sessions/x1/input-requests/x1?eventId',
  ]);

  test('an older Station lets through what this one sends', () => {
    const sent = [
      ...Object.values(SENDERS).flat(),
      // Chats on a paired Station: each line with every parameter it may send.
      ...PEER_CHAT_CALLS.flatMap((line) =>
        routes
          .map(({ method, path }) => ({
            method,
            address: path
              .replace('/:stageId', `/${STAGE}`)
              .replace(/:[A-Za-z]+(?:\{[^}]*\})?/g, 'x1'),
          }))
          .filter(
            ({ method, address }) =>
              method === line.method &&
              line.path.test(address) &&
              // Some fixed addresses have the shape of an id, and are closed.
              may(method, `${address}${NEEDS[address] ?? ''}`, ALL),
          )
          .map(
            ({ method, address }) =>
              `${method} ${address}?${(line.query ?? []).join('=1&')}`,
          ),
      ),
    ];
    expect(sent.length).toBeGreaterThan(PEER_CHAT_CALLS.length + 30);
    const unknown = sent.filter((call) => {
      const [method, target = ''] = call.split(' ');
      const url = new URL(target, 'http://station.test');
      const known = first.find(
        (entry) => entry.method === method && entry.address === url.pathname,
      );
      return (
        !known ||
        ![...url.searchParams.keys()].every((name) =>
          known.names.includes(name),
        )
      );
    });
    expect(
      unknown.filter((call) => !ANNOUNCED.has(call) && !WORKS_SINCE.has(call)),
      'An older Station refuses this call, so an update would break a connection that works. Send it only after the other Station has announced that it knows it, and name that announcement in ANNOUNCED.',
    ).toEqual([]);
  });

  test('this Station lets through what an older one sends', () => {
    const inThePast = first.flatMap(({ method, path, address, names }) => {
      const needs = NEEDS[path] ?? '';
      return [
        `${method} ${address}${needs}`,
        ...names
          .filter((name) => !needs.includes(`${name}=`))
          .map(
            (name) =>
              `${method} ${address}${needs || '?'}&${name}=${name === 'view' ? 'window-v1' : '1'}`,
          ),
      ];
    });
    expect(inThePast.length).toBeGreaterThan(110);
    expect(
      inThePast.filter((call) => {
        const [method = '', address = ''] = call.split(' ');
        return !may(method, address, ALL);
      }),
      'Stations of an earlier version still send this. Refusing it breaks their connection.',
    ).toEqual([]);
  });
});

/** Addresses in those files that this Station calls on itself. */
const ON_ITSELF = new Set([
  'tools/station-control-delegation.ts /api/environments/peers',
  'tools/station-control-delegation.ts /api/environments/ssh',
]);

test('every address written in those files is one another Station lets through', () => {
  const written = Object.keys(SENDERS).flatMap((file) =>
    [
      ...readFileSync(join(SERVER_ROOT, file), 'utf8')
        .replace(/^\s*(?:\*|\/\/).*$/gm, '')
        .matchAll(/['"`}](\/(?:api|agents|v1)\/[^'"`\n]*)/g),
    ].map(([, address = '']) => ({
      file,
      address: address
        // `/${id}` is an id; anything put on behind a segment is its query.
        .replace(/\/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '/x1')
        .replace(/\$\{.*$/, '')
        .replace(/\?.*$/, ''),
    })),
  );
  expect(written.length).toBeGreaterThan(20);
  expect(
    written
      .filter(
        ({ file, address }) =>
          !ON_ITSELF.has(`${file} ${address}`) &&
          !['GET', 'POST'].some((method) =>
            may(method, `${address}${NEEDS[address] ?? ''}`, ALL),
          ),
      )
      .map(({ file, address }) => `${file} ${address}`),
    'This Station calls an address on another one that it would itself refuse. List it in station-connection-calls.ts, or in ON_ITSELF if it is never another Station’s.',
  ).toEqual([]);
});

/** Puts any credential on a request, whatever its variable is called. */
const CARRIES = /Bearer \$\{/;
/** Not another Station: what each of these signs in to instead. */
const ELSEWHERE = new Set([
  // Another Station, but with a grant of its own for one address, which is
  // no Station's connection and never reaches the gate as one.
  'analytics/recipient-source-read.ts',
  // This Station's own tools, for the engine it starts.
  'providers/adapters/acp-mcp-passthrough.ts',
  'providers/adapters/codex-mcp-passthrough.ts',
  'providers/adapters/station-default-tools-mcp.ts',
  'routes/mcp/station-control-external-client-routes.ts',
  'runtime/mcp/station-knowledge-native-tools.ts',
  // Reads the header that came in.
  'runtime/bootstrap/runtime-http.ts',
  // Model providers, tool servers, the relay, device hosts, GitHub and the
  // telemetry companion.
  'providers/llm/openai-compat-provider.ts',
  'routes/mcp/engine-oauth-proxy-route.ts',
  'services/automation/repair-publisher.ts',
  'services/connections/cloudflare-turn-provider.ts',
  'services/connections/credential-usage.ts',
  'services/connections/provider-format-check.ts',
  'services/connections/self-hosted-broker-client.ts',
  'services/devices/device-lab-http.ts',
  'services/devices/device-lab-stream.ts',
  'services/engine-host-auth/kiro-oidc/oidc.ts',
  'services/scheduling/external-monitor.ts',
  'services/telemetry-companion-control.ts',
  'services/remote-task-engines/bindings/cursor.ts',
  'services/remote-task-engines/bindings/devin.ts',
  'services/remote-task-engines/bindings/github-copilot.ts',
]);

test('a new place that calls another Station says here what it calls', () => {
  const files = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory())
        return entry.name.startsWith('__') ? [] : files(path);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
        ? [path]
        : [];
    });
  const carriers = files(SERVER_ROOT)
    .filter((path) => CARRIES.test(readFileSync(path, 'utf8')))
    .map((path) => relative(SERVER_ROOT, path));
  expect(carriers.length).toBeGreaterThan(8);
  expect(
    carriers.filter((file) => !(file in SENDERS) && !ELSEWHERE.has(file)),
    'This file signs in to something with a credential. If that is another Station, list what it calls in SENDERS; if not, name it in ELSEWHERE.',
  ).toEqual([]);
});
