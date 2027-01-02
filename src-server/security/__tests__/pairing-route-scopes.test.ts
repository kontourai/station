import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  PAIRING_SCOPES,
  PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
  pairingScopeIncludes,
  pairingScopePresetString,
} from '@kontourai/station-contracts';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { isOperatorSessionLeaf } from '../../services/identity/operator-sessions.js';
import {
  assertRuntimeHttpRouteCoverage,
  credentialAuthorizedForScope,
  EXTERNAL_SURFACE_CAPABILITY_TABLE,
  findUnclassifiedRuntimeHttpRoutes,
  isDeviceAccessManagementLeaf,
  isLeafScopeDeclared,
  matchPairingScopeRule,
  PAIRING_SCOPE_CATCH_ALL_MOUNT_EXCEPTIONS,
  PAIRING_SCOPE_FAMILY_INHERITED_LEAVES,
  PAIRING_WS_SCOPES,
  pairingScopeSatisfiesHttpRoute,
  requiredExternalSurfaceCapability,
  requiredPairingScope,
} from '../pairing-route-scopes.js';
import {
  type DiscoveredLeafRoute,
  scanRegisteredLeafRoutes,
} from './pairing-route-leaf-scan.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

test.each([
  ['/api/pairing/devices/phone/owner', true],
  ['/api/pairing/logins/owner', true],
  ['/api/pairing/logins/remove', true],
  ['/api/pairing/people/human%3Alocal%3Aoperator/tokens/one/keep', false],
] as const)('owner answer admission for POST %s', (path, deviceAnswer) => {
  const route = { method: 'POST', path };
  expect(requiredPairingScope(route.method, path)).toBe('access:manage');
  expect(isOperatorSessionLeaf(route.method, path)).toBe(true);
  expect(isDeviceAccessManagementLeaf(route)).toBe(deviceAnswer);
  expect(
    pairingScopeSatisfiesHttpRoute('access:devices', 'access:manage', route),
  ).toBe(deviceAnswer);
  // With no granted scope, only the verified-home owner-answer exception can match.
  expect(
    pairingScopeSatisfiesHttpRoute('', 'access:manage', route, false, true),
  ).toBe(deviceAnswer);
  expect(isOperatorSessionLeaf('GET', path)).toBe(false);
  expect(isOperatorSessionLeaf('POST', `${path}/extra`)).toBe(false);
});

test.each([
  ['POST', 'archive-preparations'],
  ['POST', 'installations'],
  ['POST', 'installations/01234567-89ab-4cde-8fab-0123456789ab/actions'],
  ['POST', 'product-incidents/group/links'],
  ['DELETE', 'product-incidents/group/links/link'],
])(
  'companion %s %s requires promoted management authority rather than continuity or ordinary operation',
  (method, operation) => {
    const route = {
      method,
      path: `/api/operator/telemetry-companion/${operation}`,
    };
    expect(requiredPairingScope(route.method, route.path)).toBe(
      'telemetry:manage',
    );
    for (const scope of [
      DEFAULT_GRANT_PAIRING_SCOPE,
      'orchestration:read orchestration:operate home:control',
    ])
      expect(
        pairingScopeSatisfiesHttpRoute(scope, 'telemetry:manage', route),
      ).toBe(false);
    expect(
      pairingScopeSatisfiesHttpRoute(
        'orchestration:read telemetry:manage',
        'telemetry:manage',
        route,
      ),
    ).toBe(true);
    expect(
      pairingScopeSatisfiesHttpRoute(
        DEFAULT_GRANT_PAIRING_SCOPE,
        'telemetry:manage',
        route,
        true,
      ),
    ).toBe(true);
    expect(
      pairingScopeSatisfiesHttpRoute(
        DEFAULT_GRANT_PAIRING_SCOPE,
        'telemetry:manage',
        route,
        false,
        true,
      ),
    ).toBe(true);
    expect(
      pairingScopeSatisfiesHttpRoute(
        DEFAULT_GRANT_PAIRING_SCOPE,
        'telemetry:manage',
        { ...route, path: '/api/unrelated' },
        true,
        true,
      ),
    ).toBe(false);
  },
);
test.each([
  ['POST', '/acp/connections/cursor/sign-in/start', true],
  ['GET', '/acp/connections/cursor/sign-in/attempt', true],
  ['PUT', '/acp/connections/cursor/credentials/CURSOR_API_KEY', true],
  ['GET', '/api/connections/agent/claude/device-code-profiles', false],
  ['POST', '/api/connections/agent/claude/enrolment/work/device-code', false],
  // The default account's sign-in sheet (Home and Customize): the person at the
  // host is admitted on exactly these leaves.
  ['GET', '/api/connections/agent/claude/account-login', true],
  ['POST', '/api/connections/agent/claude/account-login', true],
  ['DELETE', '/api/connections/agent/codex/account-login', true],
  ['PUT', '/api/connections/agent/claude/account-login', false],
] as const)(
  'a home-possession operator passes engine:login on %s %s only where the sign-in handler admits it (%s)',
  (method, path, admitted) => {
    const route = { method, path };
    expect(requiredPairingScope(method, path)).toBe('engine:login');
    expect(
      pairingScopeSatisfiesHttpRoute(
        DEFAULT_GRANT_PAIRING_SCOPE,
        'engine:login',
        route,
        false,
        true,
      ),
    ).toBe(admitted);
    expect(
      pairingScopeSatisfiesHttpRoute(
        DEFAULT_GRANT_PAIRING_SCOPE,
        'engine:login',
        route,
      ),
    ).toBe(false);
  },
);
test('the host person reads the accounts index for the sign-in sheet, a read-only grant does not', () => {
  const route = {
    method: 'GET',
    path: '/api/connections/agent/claude/accounts',
  };
  expect(requiredPairingScope(route.method, route.path)).toBe('engine:login');
  // The launcher's signed-in session holds no engine:login grant of its own.
  expect(
    pairingScopeSatisfiesHttpRoute('orchestration:read', 'engine:login', route),
  ).toBe(false);
  expect(
    pairingScopeSatisfiesHttpRoute(
      'orchestration:read',
      'engine:login',
      route,
      false,
      true,
    ),
  ).toBe(true);
  // Reading accounts is not managing profiles.
  expect(
    pairingScopeSatisfiesHttpRoute(
      'orchestration:read',
      'engine:login',
      {
        method: 'GET',
        path: '/api/connections/agent/claude/device-code-profiles',
      },
      false,
      true,
    ),
  ).toBe(false);
});
const RUNTIME_ROUTES_PATH = join(
  __dirname,
  '../../runtime/routes/runtime-routes.ts',
);
const FIXTURE_RUNTIME_ROUTES_PATH = join(
  __dirname,
  'fixtures/leaf-scan/runtime-routes-fixture.ts',
);
const FIXTURE_COMPOSED_RUNTIME_ROUTES_PATH = join(
  __dirname,
  'fixtures/leaf-scan/runtime-routes-fixture-composed.ts',
);
const FIXTURE_COMMENTED_RUNTIME_ROUTES_PATH = join(
  __dirname,
  'fixtures/leaf-scan/runtime-routes-fixture-commented.ts',
);
const FIXTURE_UNPARSED_RUNTIME_ROUTES_PATH = join(
  __dirname,
  'fixtures/leaf-scan/runtime-routes-fixture-unparsed.ts',
);
const FIXTURE_DYNAMIC_BASE_RUNTIME_ROUTES_PATH = join(
  __dirname,
  'fixtures/leaf-scan/runtime-routes-fixture-dynamic-base.ts',
);
const FIXTURE_BRACES_RUNTIME_ROUTES_PATH = join(
  __dirname,
  'fixtures/leaf-scan/runtime-routes-fixture-braces.ts',
);

/**
 * Every literal base path `configureRuntimeRoutes` mounts a sub-router at,
 * via `context.app.route('<base>', ...)`. This is a live scan of the real
 * source file, not a hand-copied list — so a new mount added to
 * `runtime-routes.ts` without a matching table entry makes
 * `'covers every context.app.route(...) mount in runtime-routes.ts'` below
 * fail red, exactly what archive#1098 R2's "test enumerating the route
 * surface" requires.
 *
 * Scoped honestly: the regex only matches a string-literal first argument
 * (`context.app.route('/x', ...)`). A future mount registered through a
 * computed or variable base path (`context.app.route(someBase, ...)`) would
 * not be found by this scan and would silently evade this coverage
 * assertion — it would need its own explicit test. Every mount in
 * `runtime-routes.ts` today is a string literal.
 */
function scanMountedRouteBases(): string[] {
  const source = readFileSync(RUNTIME_ROUTES_PATH, 'utf8');
  const bases: string[] = [];
  const pattern = /context\.app\.route\(\s*(['"`])((?:(?!\1).)*)\1/g;
  for (const match of source.matchAll(pattern)) {
    bases.push(match[2]);
  }
  return bases;
}

test.each([
  ['GET', '/acp/setup', 'orchestration:read'],
  ['GET', '/acp/registry/antigravity/install-terminal', 'orchestration:read'],
  ['GET', '/acp/installation', 'orchestration:read'],
  ['POST', '/acp/installation', 'orchestration:operate'],
  ['DELETE', '/acp/installation', 'orchestration:operate'],
  ['POST', '/acp/installation/check', 'orchestration:operate'],
  ['POST', '/acp/installation/clear', 'orchestration:operate'],
  ['GET', '/api/github-tool', 'orchestration:read'],
  ['POST', '/api/github-tool', 'orchestration:operate'],
  ['DELETE', '/api/github-tool', 'orchestration:operate'],
  ['GET', '/acp/connections/antigravity/station-tools', 'orchestration:read'],
  [
    'POST',
    '/acp/connections/antigravity/station-tools',
    'orchestration:operate',
  ],
  [
    'POST',
    '/acp/connections/antigravity/recommended-setup',
    'orchestration:operate',
  ],
] as const)(
  'engine setup %s %s requires its declared scope %s',
  (method, path, scope) => {
    expect(matchPairingScopeRule(method, path)).toMatchObject({
      scope,
      origin: 'explicit',
      exact: true,
    });
    expect(pairingScopeSatisfiesHttpRoute('', scope, { method, path })).toBe(
      false,
    );
    expect(pairingScopeSatisfiesHttpRoute(scope, scope, { method, path })).toBe(
      true,
    );
    if (scope === 'orchestration:operate') {
      expect(
        pairingScopeSatisfiesHttpRoute(
          'orchestration:read terminal:operate coding:exec',
          scope,
          { method, path },
        ),
      ).toBe(false);
    }
  },
);

test('terminal socket HTTP classification refuses personal tokens explicitly', () => {
  expect(matchPairingScopeRule('GET', '/api/terminal/socket')).toMatchObject({
    scope: 'terminal:operate',
    personalTokens: 'refused',
  });
});

test('terminal ticket mint requires at least terminal observe and refuses personal tokens', () => {
  expect(matchPairingScopeRule('POST', '/api/terminal/tickets')).toMatchObject({
    scope: 'terminal:observe',
    personalTokens: 'refused',
  });
  expect(requiredPairingScope('POST', '/api/terminal/tickets')).toBe(
    'terminal:observe',
  );
});

describe('pairing-route-scopes: source-derived coverage (station#1098 R2)', () => {
  test('keeps only the operator setup leaves outside the paired replica protocol', () => {
    const path = '/api/home-authority/project-rooms/setup/studio/project';
    for (const method of ['GET', 'POST']) {
      expect(matchPairingScopeRule(method, path)).toMatchObject({
        scope: 'access:manage',
        personalTokens: 'refused',
      });
      expect(requiredPairingScope(method, `${path}/child`)).toBe(
        'home:transfer',
      );
    }
    expect(requiredPairingScope('DELETE', path)).toBe('home:transfer');
    expect(
      requiredPairingScope('POST', '/api/home-authority/project-rooms/standby'),
    ).toBe('home:transfer');
  });

  test('separates replica approval from paired participation', () => {
    expect(
      requiredPairingScope(
        'POST',
        '/api/home-authority/rooms/task/replica-approval',
      ),
    ).toBe('access:manage');
    for (const path of [
      'rooms/task/replica-import',
      'rooms/task/replica-activate',
      'transfers/operation/activate',
    ]) {
      expect(requiredPairingScope('POST', `/api/home-authority/${path}`)).toBe(
        'home:transfer',
      );
    }
  });

  test('reserves the entire home-authority family for explicit home-transfer grants', () => {
    const transferScope = pairingScopePresetString('home-transfer');

    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const path = '/api/home-authority/identity';
      expect(matchPairingScopeRule(method, path)).toMatchObject({
        method: '*',
        prefix: '/api/home-authority',
        scope: 'home:transfer',
        origin: 'explicit',
      });
      expect(requiredPairingScope(method, path)).toBe('home:transfer');
      expect(pairingScopeIncludes(transferScope, 'home:transfer')).toBe(true);
      expect(
        pairingScopeIncludes(DEFAULT_GRANT_PAIRING_SCOPE, 'home:transfer'),
      ).toBe(false);
    }

    expect(requiredPairingScope('GET', '/api/home-authority')).toBe(
      'home:transfer',
    );
    expect(requiredPairingScope('GET', '/api/home-authority-other')).toBe(
      undefined,
    );
  });

  test('keeps control-session participation and operator administration on exact rules', () => {
    expect(
      requiredPairingScope('POST', '/api/home-authority/control-sessions/open'),
    ).toBe('home:control');
    for (const leaf of ['inspect', 'retire']) {
      expect(
        requiredPairingScope(
          'POST',
          `/api/home-authority/control-sessions/device-a/${leaf}`,
        ),
      ).toBe('access:manage');
    }
    expect(
      requiredPairingScope('GET', '/api/home-authority/control-sessions/open'),
    ).toBe('home:transfer');
    expect(
      requiredPairingScope(
        'POST',
        '/api/home-authority/control-sessions/device-a/unknown',
      ),
    ).toBe('home:transfer');
  });

  test.each([
    ['GET', '/api/orchestration/session-groups', 'orchestration:read'],
    ['POST', '/api/orchestration/session-groups', 'orchestration:operate'],
    [
      'GET',
      '/api/orchestration/session-groups/group-one',
      'orchestration:read',
    ],
    [
      'POST',
      '/api/orchestration/session-groups/group-one/run',
      'orchestration:operate',
    ],
    [
      'POST',
      '/api/orchestration/session-groups/group-one/cancel',
      'orchestration:operate',
    ],
    [
      'POST',
      '/api/orchestration/session-groups/group-one/sync',
      'orchestration:operate',
    ],
  ] as const)('Session groups %s %s requires %s', (method, path, scope) => {
    expect(requiredPairingScope(method, path)).toBe(scope);
    expect(pairingScopeSatisfiesHttpRoute('', scope, { method, path })).toBe(
      false,
    );
    expect(pairingScopeSatisfiesHttpRoute(scope, scope, { method, path })).toBe(
      true,
    );
    if (scope === 'orchestration:operate')
      expect(
        pairingScopeSatisfiesHttpRoute('orchestration:read', scope, {
          method,
          path,
        }),
      ).toBe(false);
  });

  // Retry check re-probes and registers an engine: the same operate tier as
  // reconnecting it, and its unregistered list reads like the installed one.
  test('the engine re-check needs operate and its unregistered list needs read', () => {
    expect(requiredPairingScope('POST', '/acp/connections/stub/check')).toBe(
      'orchestration:operate',
    );
    expect(requiredPairingScope('GET', '/acp/connections/unregistered')).toBe(
      'orchestration:read',
    );
  });

  test('global Knowledge status is readable and searching requires operate', () => {
    expect(requiredPairingScope('GET', '/api/knowledge/status')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('POST', '/api/knowledge/search')).toBe(
      'orchestration:operate',
    );
  });

  test('private chat memory requires the same grants as reading and sending the chat', () => {
    for (const path of [
      '/api/knowledge/memory/chat-modes',
      '/api/knowledge/memory/chats/abc',
    ])
      expect(requiredPairingScope('GET', path)).toBe('orchestration:read');
    expect(requiredPairingScope('PUT', '/api/knowledge/memory/chats/abc')).toBe(
      'orchestration:operate',
    );
    expect(
      requiredPairingScope(
        'POST',
        '/api/orchestration/chat/with-private-memory',
      ),
    ).toBe('orchestration:operate');
  });

  test('a standard paired chat tier admits every attachment staging control leaf', () => {
    const standard = pairingScopePresetString('standard');
    const chatScope = requiredPairingScope('POST', '/api/orchestration/chat');
    expect(chatScope).toBe('orchestration:operate');

    for (const [method, path] of [
      ['POST', '/api/orchestration/attachment-staging/prepare'],
      ['POST', '/api/orchestration/attachment-staging/reconcile'],
      ['DELETE', '/api/orchestration/attachment-staging/:stageId'],
    ] as const) {
      const attachmentScope = requiredPairingScope(method, path);
      expect(attachmentScope).toBe(chatScope);
      expect(pairingScopeIncludes(standard, attachmentScope!)).toBe(true);
    }

    expect(
      requiredExternalSurfaceCapability(
        'http',
        'PUT',
        '/api/orchestration/attachment-staging/:stageId',
      ),
    ).toMatchObject({ capability: 'stage-grant' });
  });

  test('declares each inherited leaf exactly once', () => {
    const identities = PAIRING_SCOPE_FAMILY_INHERITED_LEAVES.map(
      ({ method, path }) => `${method} ${path}`,
    );
    expect(identities).toEqual([...new Set(identities)]);
  });

  test('classifies only the person notification leaves at their read and mutate tiers', () => {
    for (const [method, path, scope] of [
      ['GET', '/api/me/notifications', 'orchestration:read'],
      ['POST', '/api/me/notifications/:id/read', 'orchestration:operate'],
      ['DELETE', '/api/me/notifications/:id', 'orchestration:operate'],
    ] as const) {
      expect(isLeafScopeDeclared(method, path)).toBe(true);
      expect(requiredPairingScope(method, path)).toBe(scope);
      expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).toContainEqual({
        method,
        path,
      });
    }
    expect(isLeafScopeDeclared('POST', '/api/me/notifications')).toBe(false);
    expect(
      isLeafScopeDeclared('DELETE', '/api/me/notifications/:id/read'),
    ).toBe(false);
  });

  test('inherits read scope for the local operating-state availability leaf', () => {
    const path = '/api/projects/:slug/operating-state/availability';
    expect(isLeafScopeDeclared('GET', path)).toBe(true);
    expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).toContainEqual({
      method: 'GET',
      path,
    });
    expect(matchPairingScopeRule('GET', path)).toMatchObject({
      origin: 'family',
      prefix: '/api/projects',
      scope: 'orchestration:read',
    });
    expect(requiredPairingScope('GET', path)).toBe('orchestration:read');
  });

  test('focus reports sit at the read tier while the rest of /api/presence keeps the family default', () => {
    expect(requiredPairingScope('POST', '/api/presence/focus')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('GET', '/api/presence')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('GET', '/api/presence/focus')).toBe(
      'orchestration:read',
    );
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      expect(requiredPairingScope(method, '/api/presence/focus')).toBe(
        'orchestration:operate',
      );
    }
    // The read-tier rule is exact: a sibling or nested leaf does not inherit it.
    expect(requiredPairingScope('POST', '/api/presence/other')).toBe(
      'orchestration:operate',
    );
    expect(requiredPairingScope('POST', '/api/presence/focus/x')).toBe(
      'orchestration:operate',
    );
  });

  test('read markers sit at the read tier as two exact leaves; nothing else under the prefix is mapped', () => {
    expect(requiredPairingScope('POST', '/api/read-markers/summary')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('POST', '/api/read-markers/mark')).toBe(
      'orchestration:read',
    );
    // Not a family: a sibling, nested leaf or other method is refused.
    expect(
      requiredPairingScope('POST', '/api/read-markers/other'),
    ).toBeUndefined();
    expect(
      requiredPairingScope('POST', '/api/read-markers/mark/x'),
    ).toBeUndefined();
    expect(
      requiredPairingScope('DELETE', '/api/read-markers/mark'),
    ).toBeUndefined();
  });

  test('declares the protected Task tool-result projection leaf at the read tier', () => {
    const path = '/api/tasks/:taskId/tool-result-references';
    expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).toContainEqual({
      method: 'GET',
      path,
    });
    expect(requiredPairingScope('GET', path)).toBe('orchestration:read');
  });

  test('pins every newly audited Task, Session, and Flow leaf to its exact scope decision', () => {
    for (const [method, path, scope, origin, prefix, inherited] of [
      [
        'POST',
        '/api/tasks/:taskId/declared-outputs/:sessionId/:eventId/keep',
        'orchestration:operate',
        'family',
        '/api/tasks',
        true,
      ],
      [
        'GET',
        '/api/tasks/:taskId/gate-evaluation-references',
        'orchestration:read',
        'family',
        '/api/tasks',
        true,
      ],
      [
        'GET',
        '/api/orchestration/sessions/:threadId/outputs',
        'orchestration:read',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/outputs/:eventId/inspect',
        'orchestration:read',
        'explicit',
        '/api/orchestration/sessions/:threadId/outputs/:eventId/inspect',
        false,
      ],
      [
        'GET',
        '/api/orchestration/sessions/:threadId/turns/:turnId/narrative/target',
        'orchestration:read',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'PUT',
        '/api/orchestration/sessions/:threadId/turns/:turnId/narrative',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'DELETE',
        '/api/orchestration/sessions/:threadId/turns/:turnId/narrative',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'PUT',
        '/api/orchestration/sessions/:threadId/turns/:turnId/assessment',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'DELETE',
        '/api/orchestration/sessions/:threadId/turns/:turnId/assessment',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'GET',
        '/api/orchestration/sessions/:threadId/turns/:turnId/assessment/target',
        'orchestration:read',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'GET',
        '/api/projects/:slug/flow/runs/:runId/gates/:gateId/evaluations/:evaluationId',
        'orchestration:read',
        'family',
        '/api/projects',
        true,
      ],
      // #3157: the usage-limit banner's read, and its two person-owned actions.
      [
        'GET',
        '/api/orchestration/sessions/:threadId/usage-limit',
        'orchestration:read',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/usage-limit/resume',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/usage-limit/cancel',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/usage-limit/resume-at-reset',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/usage-limit/hold',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      // The person's restart or sign-in of one engine-run MCP server.
      [
        'POST',
        '/api/orchestration/sessions/:threadId/mcp-servers/:serverName/reconnect',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      // A Session's live continuity, and the person's in-place rewind of its
      // engine context.
      [
        'GET',
        '/api/orchestration/sessions/:threadId/continuity',
        'orchestration:read',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/rewind',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      // An agent's wake-up and proposal leaves, and the person's own.
      [
        'POST',
        '/api/orchestration/station-control/wake-ups',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'GET',
        '/api/orchestration/agent-schedule/:conversationId',
        'orchestration:read',
        'family',
        '/api/orchestration',
        true,
      ],
      [
        'POST',
        '/api/orchestration/agent-schedule/:conversationId/job-proposals/:proposalId/decline',
        'orchestration:operate',
        'family',
        '/api/orchestration',
        true,
      ],
    ] as const) {
      expect(requiredPairingScope(method, path)).toBe(scope);
      expect(matchPairingScopeRule(method, path)).toMatchObject({
        origin,
        prefix,
        scope,
      });
      expect(isLeafScopeDeclared(method, path)).toBe(true);
      expect(
        PAIRING_SCOPE_FAMILY_INHERITED_LEAVES.some(
          (leaf) => leaf.method === method && leaf.path === path,
        ),
      ).toBe(inherited);
    }
  });

  test('keeps output inspection read-only only at its exact declared leaf', () => {
    const inspection =
      '/api/orchestration/sessions/thread-1/outputs/event-1/inspect';
    expect(matchPairingScopeRule('POST', inspection)).toMatchObject({
      exact: true,
      origin: 'explicit',
      prefix: '/api/orchestration/sessions/:threadId/outputs/:eventId/inspect',
      scope: 'orchestration:read',
    });
    expect(
      requiredExternalSurfaceCapability('http', 'POST', inspection),
    ).toMatchObject({
      capability: 'pairing-scope',
      match: 'exact',
      scope: 'orchestration:read',
    });
    expect(requiredPairingScope('POST', inspection)).toBe('orchestration:read');
    expect(isLeafScopeDeclared('POST', inspection)).toBe(true);

    const nested = `${inspection}/commit`;
    expect(matchPairingScopeRule('POST', nested)).toMatchObject({
      origin: 'family',
      prefix: '/api/orchestration',
      scope: 'orchestration:operate',
    });
    expect(requiredPairingScope('POST', nested)).toBe('orchestration:operate');
    expect(isLeafScopeDeclared('POST', nested)).toBe(false);
    expect(
      requiredExternalSurfaceCapability('http', 'POST', nested),
    ).toMatchObject({
      capability: 'pairing-scope',
      match: 'prefix',
      scope: 'orchestration:operate',
    });
  });

  test('keeps protected MCP App leaves at their existing family operate tier', () => {
    for (const [method, path, prefix] of [
      [
        'POST',
        '/integrations/:serverId/ui/:toolName/initial-result',
        '/integrations',
      ],
      ['POST', '/api/tasks/:taskId/basis/app-read', '/api/tasks'],
      ['DELETE', '/api/tasks/:taskId/basis/app-read', '/api/tasks'],
      [
        'POST',
        '/api/orchestration/sessions/:threadId/inventory/app-read',
        '/api/orchestration',
      ],
      [
        'DELETE',
        '/api/orchestration/sessions/:threadId/inventory/app-read',
        '/api/orchestration',
      ],
      [
        'POST',
        '/api/tasks/:taskId/sessions/:sessionId/inventory/app-read',
        '/api/tasks',
      ],
      [
        'DELETE',
        '/api/tasks/:taskId/sessions/:sessionId/inventory/app-read',
        '/api/tasks',
      ],
    ] as const) {
      expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).toContainEqual({
        method,
        path,
      });
      expect(matchPairingScopeRule(method, path)).toMatchObject({
        origin: 'family',
        prefix,
        scope: 'orchestration:operate',
      });
      expect(requiredPairingScope(method, path)).toBe('orchestration:operate');
    }
  });
  test('covers every declared router through its root or every discovered method leaf', () => {
    const bases = scanMountedRouteBases();
    expect(bases.length).toBeGreaterThan(20); // sanity: the scan itself found routes

    const leaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH);
    const uncovered: string[] = [];
    for (const base of new Set(bases)) {
      if (PAIRING_SCOPE_CATCH_ALL_MOUNT_EXCEPTIONS.includes(base)) continue;
      if (requiredExternalSurfaceCapability('http', 'GET', base) !== undefined)
        continue;
      // A mount need not expose GET at its root. Exact-leaf families must
      // still have discoverable routes, and every actual method must classify.
      const actual = leaves.filter(
        (leaf) => leaf.path === base || leaf.path.startsWith(`${base}/`),
      );
      if (
        !actual.length ||
        actual.some(
          (leaf) =>
            requiredExternalSurfaceCapability(
              'http',
              leaf.method,
              leaf.path,
            ) === undefined,
        )
      )
        uncovered.push(base);
    }
    expect(uncovered).toEqual([]);
  });

  test('account login has its own method-limited boundary and cannot expose the Project catalog', () => {
    for (const method of ['GET', 'POST']) {
      expect(
        requiredExternalSurfaceCapability('http', method, '/api/account-auth'),
      ).toMatchObject({ capability: 'public' });
      expect(
        requiredExternalSurfaceCapability(
          'http',
          method,
          '/api/account-auth/login',
        ),
      ).toMatchObject({ capability: 'public' });
    }
    expect(
      requiredExternalSurfaceCapability(
        'http',
        'PUT',
        '/api/account-auth/login',
      ),
    ).toBeUndefined();
    expect(
      requiredExternalSurfaceCapability(
        'http',
        'GET',
        '/api/account-authentication',
      ),
    ).toBeUndefined();
    expect(
      requiredExternalSurfaceCapability('http', 'GET', '/api/projects'),
    ).toMatchObject({ capability: 'pairing-scope' });
  });

  test('continuation middleware classification does not admit arbitrary methods', () => {
    expect(
      requiredExternalSurfaceCapability(
        'http',
        '*',
        '/api/account-auth/continuations/*',
      ),
    ).toMatchObject({ capability: 'middleware' });
    expect(
      requiredExternalSurfaceCapability(
        'http',
        'DELETE',
        '/api/account-auth/continuations/login',
      ),
    ).toBeUndefined();
  });

  test('the catch-all mount exceptions are exactly the two known absolute-leaf-path bases', () => {
    // '' (createOtlpReceiverRoutes -> /v1/*) and '/' (createInvokeRoutes ->
    // /invoke, /agents/:slug/invoke, ...) are the only bases whose sub-router
    // registers absolute leaf paths rather than paths nested under the base
    // itself. Both leaf paths are independently covered by the table (see
    // the next test) — this just pins the exception list from silently
    // growing to swallow a real, uncovered future mount.
    expect(PAIRING_SCOPE_CATCH_ALL_MOUNT_EXCEPTIONS).toEqual(['', '/']);
  });

  test('the two catch-all mounts still resolve scope through their real absolute leaf paths', () => {
    expect(requiredPairingScope('POST', '/invoke')).toBe(
      'orchestration:operate',
    );
    expect(requiredPairingScope('POST', '/v1/traces')).toBe(
      'orchestration:operate',
    );
  });
});

describe('external surface capability table (station#2000)', () => {
  test('makes public, MCP-token, SSE/RPC, and dedicated WebSocket contracts explicit', () => {
    expect(
      requiredExternalSurfaceCapability(
        'http',
        'POST',
        '/.well-known/station/v1/pairing/request',
      ),
    ).toMatchObject({ capability: 'public' });
    expect(
      requiredExternalSurfaceCapability('http', 'POST', '/mcp/station-control'),
    ).toMatchObject({ capability: 'mcp-token' });
    expect(
      requiredExternalSurfaceCapability('http', 'GET', '/events'),
    ).toMatchObject({
      capability: 'pairing-scope',
      scope: 'orchestration:read',
    });
    expect(requiredExternalSurfaceCapability('http', 'GET', '/')).toMatchObject(
      { capability: 'pairing-scope', scope: 'orchestration:read' },
    );
    // #6654: the agent framework's removed route groups are unmapped, so the
    // classification gate refuses them like any unknown path.
    for (const [method, path] of [
      ['GET', '/api/memory/conversations'],
      ['POST', '/setup-observability'],
      ['GET', '/observability/status'],
      ['GET', '/tools'],
      ['POST', '/workflows/example/execute'],
      ['GET', '/api/logs'],
      ['GET', '/updates'],
      ['POST', '/triggers/example'],
      ['GET', '/mcp/servers'],
      ['GET', '/a2a/example'],
    ] as const) {
      expect(
        requiredExternalSurfaceCapability('http', method, path),
        `${method} ${path}`,
      ).toBeUndefined();
    }
    expect(
      requiredExternalSurfaceCapability('voice-ws', 'CONNECT', '/'),
    ).toMatchObject({
      capability: 'pairing-scope',
      scope: 'orchestration:operate',
    });
    expect(EXTERNAL_SURFACE_CAPABILITY_TABLE).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          capability: 'public',
          reason: expect.any(String),
        }),
        expect.objectContaining({
          capability: 'mcp-token',
          reason: expect.any(String),
        }),
      ]),
    );
  });

  test('startup coverage agrees with live classification across HTTP rule families', () => {
    const routes = EXTERNAL_SURFACE_CAPABILITY_TABLE.filter(
      (rule) => rule.transport === 'http',
    ).flatMap(({ method, prefix }) => {
      const concrete = prefix.replace(/:[^/]+/g, 'example');
      return [
        prefix,
        concrete,
        `${concrete}/extra`,
        concrete.replace('/api/', '/api//'),
      ].map((path) => ({ method: method === '*' ? 'GET' : method, path }));
    });
    const expected = new Set<string>();
    for (const { method, path } of routes) {
      if (!requiredExternalSurfaceCapability('http', method, path)) {
        expected.add(`${method} ${path}`);
      }
    }
    expect(findUnclassifiedRuntimeHttpRoutes(routes)).toEqual(
      [...expected].sort(),
    );
  });

  test('checks every ALL method and keeps consent-only routes out of HTTP coverage', () => {
    expect(
      findUnclassifiedRuntimeHttpRoutes([
        { method: 'all', path: '/.well-known/station/v1/pairing/request' },
        { method: 'POST', path: '/consent/:id/decide' },
      ]),
    ).toEqual([
      'DELETE /.well-known/station/v1/pairing/request',
      'GET /.well-known/station/v1/pairing/request',
      'HEAD /.well-known/station/v1/pairing/request',
      'PATCH /.well-known/station/v1/pairing/request',
      'POST /consent/:id/decide',
      'PUT /.well-known/station/v1/pairing/request',
    ]);
  });

  test('fails closed for an unclassified registered method/path', () => {
    const app = new Hono();
    app.get('/api/system/liveness', () => new Response());
    app.post('/not-in-the-capability-table', () => new Response());

    expect(findUnclassifiedRuntimeHttpRoutes(app.routes)).toEqual([
      'POST /not-in-the-capability-table',
    ]);
    expect(() => assertRuntimeHttpRouteCoverage(app.routes)).toThrow(
      'Unclassified externally reachable HTTP route(s): POST /not-in-the-capability-table',
    );
  });
});

/**
 * archive#1131: `scanMountedRouteBases()` above proves every mount BASE
 * resolves to a scope, but is blind to a new LEAF registered under a base
 * that's already covered — exactly the gap PR archive#1128 hit with
 * `GET /api/environments/ssh/sessions` (see `pairing-route-scopes.ts`'s
 * module docblock and `pairing-route-leaf-scan.ts`'s own docblock for the
 * full mechanics). This block proves the extended, leaf-level scan (AC1),
 * that it stays green against the real, current route surface with the
 * seeded declarations (AC2), and that this file's synthetic-leaf fixture
 * makes the guard fail red the way a real un-declared leaf would.
 */
/**
 * Scope-coverage invariant for the leaf scan (archive#1634, epic archive#1555).
 *
 * The rejection half of this guardrail is already proven below: a synthetic
 * leaf under an existing mount is discovered and flagged. The structural
 * checks here additionally prove that comments cannot hide a mount and that an
 * unsupported mount expression fails closed instead of silently dropping its
 * leaves from the pairing-scope guard.
 */
describe('pairing-route-scopes: the leaf scan can see every declared mount (station#1634)', () => {
  test('every mount base declared in runtime-routes.ts yields at least one discovered leaf', () => {
    const leaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH);
    const bases = new Set(scanMountedRouteBases());
    expect(bases.size).toBeGreaterThan(20);

    const unreached = [...bases].filter((base) => {
      // The two catch-all mounts register absolute leaf paths that do not nest
      // under their own base; they are covered by their own assertions above.
      if (PAIRING_SCOPE_CATCH_ALL_MOUNT_EXCEPTIONS.includes(base)) return false;
      const prefix = base.endsWith('/') ? base : `${base}/`;
      return !leaves.some(
        (leaf) => leaf.path === base || leaf.path.startsWith(prefix),
      );
    });

    expect(
      unreached,
      `${unreached.join(', ')} — a mount the source declares but the leaf scan ` +
        'produced no leaf for. Every authenticated route beneath it is outside ' +
        'the pairing-scope security scan and the scan will report clean anyway. ' +
        'The scanner must parse the mount or fail closed before this assertion.',
    ).toEqual([]);
  });

  test('discovers a comment-preceded mount after a regex literal and ignores prose', () => {
    const leaves = scanRegisteredLeafRoutes(
      FIXTURE_COMMENTED_RUNTIME_ROUTES_PATH,
    );
    expect(leaves).toContainEqual({
      method: 'GET',
      path: '/api/system/status',
      file: expect.stringContaining('fixture-leaf-routes.ts'),
    });
    expect(leaves).toContainEqual({
      method: 'GET',
      path: '/api/system/commented-direct-leaf',
      file: expect.stringContaining('runtime-routes-fixture-commented.ts'),
    });
  });

  test('fails closed with the source file and counts when a mount expression is unsupported', () => {
    expect(() =>
      scanRegisteredLeafRoutes(FIXTURE_UNPARSED_RUNTIME_ROUTES_PATH),
    ).toThrow(
      /parsed 0 of 1 route\(\.\.\.\) mounts .*runtime-routes-fixture-unparsed\.ts/,
    );
  });

  test('fails closed when an executable mount uses a nonliteral base', () => {
    expect(() =>
      scanRegisteredLeafRoutes(FIXTURE_DYNAMIC_BASE_RUNTIME_ROUTES_PATH),
    ).toThrow(
      /parsed 0 of 1 route\(\.\.\.\) mounts .*runtime-routes-fixture-dynamic-base\.ts/,
    );
  });

  test.each([
    'configureRegexRoutes',
    'configureStringRoutes',
    'configureCommentRoutes',
  ])('uses AST body locations when %s contains a closing brace', (entry) => {
    const leaves = scanRegisteredLeafRoutes(
      FIXTURE_BRACES_RUNTIME_ROUTES_PATH,
      entry,
    );
    expect(leaves).toContainEqual({
      method: 'GET',
      path: '/api/system/status',
      file: expect.stringContaining('fixture-leaf-routes.ts'),
    });
  });
});

describe('pairing-route-scopes: leaf-level coverage (station#1131)', () => {
  function describeUndeclaredLeaf(leaf: DiscoveredLeafRoute): string {
    return (
      `${leaf.method} ${leaf.path} (registered in ${leaf.file}) resolves through ` +
      'the generic family split but has no PAIRING_SCOPE_FAMILY_INHERITED_LEAVES ' +
      'entry in pairing-route-scopes.ts. Add one ONLY after confirming this leaf ' +
      'is no more sensitive than the rest of its family (does it return another ' +
      "environment's or another Station's data? does it mutate?) — otherwise add " +
      'an explicit PairingScopeRouteRule override instead, the way ' +
      '`/api/environments/ssh/sessions` does above.'
    );
  }

  test('AC2: every leaf discovered on the real runtime-routes.ts surface is explicitly declared', () => {
    const leaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH);
    // Sanity: the recursive scan itself found a realistic number of leaves —
    // guards against a silently-broken scan (e.g. a regex stops matching)
    // passing this test by discovering nothing.
    expect(leaves.length).toBeGreaterThan(300);

    const undeclared = leaves.filter(
      (leaf) => !isLeafScopeDeclared(leaf.method, leaf.path),
    );
    expect(undeclared.map(describeUndeclaredLeaf)).toEqual([]);
  });

  test('deleting a chat needs the right that writing in one does, so a device that may only look never can', () => {
    const writing = requiredPairingScope('POST', '/api/orchestration/chat');
    expect(writing).toBe('orchestration:operate');
    for (const [method, path] of [
      // One chat, and all copied ones.
      ['POST', '/api/orchestration/commands'],
      ['DELETE', '/api/orchestration/copied-chats'],
    ] as const) {
      const needed = requiredPairingScope(method, path);
      expect(needed, `${method} ${path}`).toBe(writing);
      expect(
        pairingScopeSatisfiesHttpRoute('orchestration:read', needed!, {
          method,
          path,
        }),
      ).toBe(false);
    }
    // What a delete would do, which writes nothing.
    for (const path of [
      '/api/orchestration/copied-chats',
      '/api/orchestration/conversations/chat-1/deletion',
    ])
      expect(requiredPairingScope('GET', path)).toBe('orchestration:read');
  });

  test('AC2: the seeded allowlist has no stale entry the live scan no longer discovers', () => {
    // The inverse direction: every declared leaf should still be a real,
    // currently-registered route — otherwise the allowlist silently grows
    // without anyone ever pruning it, and a genuinely new (and different)
    // leaf could coincidentally collide with a stale path/method pair.
    const leaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH);
    const live = new Set(leaves.map((leaf) => `${leaf.method} ${leaf.path}`));
    const stale = PAIRING_SCOPE_FAMILY_INHERITED_LEAVES.filter(
      (leaf) => !live.has(`${leaf.method} ${leaf.path}`),
    );
    expect(stale).toEqual([]);
  });

  test('#6019: walks configureLocalHostAuthorityRoutes(context.app, ...) and resolves its shared nonce path', () => {
    // The helper is handed `context.app` at the top level, and its nonce path
    // is a constant imported from `@kontourai/station-shared/host-device-proof`.
    // Without both, the scan sees none of these leaves and AC2's stale check
    // flags the nonce's allowlist entry.
    const localHostLeaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH)
      .filter((leaf) =>
        /[\\/]runtime[\\/]routes[\\/]local-host-authority-routes\.ts$/.test(
          leaf.file,
        ),
      )
      .map((leaf) => `${leaf.method} ${leaf.path}`)
      .sort();
    expect(localHostLeaves).toEqual([
      'GET /api/pairing/local-host/cutover',
      'POST /api/auth/device-proof/nonce',
      'POST /api/pairing/devices/self/rotate',
      'POST /api/pairing/local-host/cutover',
    ]);
  });

  test('declares every metadata-only Session inventory leaf at its protected read scope', () => {
    const inventoryLeaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH)
      .filter((leaf) => leaf.path.includes('/inventory'))
      .filter((leaf) => leaf.method === 'GET');
    expect(
      inventoryLeaves.map((leaf) => `${leaf.method} ${leaf.path}`),
    ).toEqual(
      expect.arrayContaining([
        'GET /api/orchestration/sessions/:threadId/inventory',
        'GET /api/orchestration/sessions/:threadId/inventory/groups/:groupId',
        'GET /api/tasks/:taskId/sessions/:sessionId/inventory',
        'GET /api/tasks/:taskId/sessions/:sessionId/inventory/groups/:groupId',
      ]),
    );
    expect(
      inventoryLeaves.every((leaf) =>
        isLeafScopeDeclared(leaf.method, leaf.path),
      ),
    ).toBe(true);
  });

  test('AC1: a synthetic leaf added under an existing mount base is discovered and flagged undeclared', () => {
    const leaves = scanRegisteredLeafRoutes(FIXTURE_RUNTIME_ROUTES_PATH);

    // The fixture's ordinary leaf resolves via the real /api/system family
    // rule and IS declared (proves the fixture's mount base is genuinely
    // covered, not itself hitting the fail-closed default).
    const ordinary = leaves.find((leaf) => leaf.path === '/api/system/status');
    expect(ordinary).toBeDefined();
    expect(isLeafScopeDeclared(ordinary!.method, ordinary!.path)).toBe(true);

    // The synthetic leaf is discovered by the scan...
    const synthetic = leaves.find(
      (leaf) => leaf.path === '/api/system/__leaf_guard_fixture_unmapped__',
    );
    expect(synthetic).toBeDefined();
    expect(synthetic).toMatchObject({ method: 'GET' });

    // ...and the guard correctly refuses to treat it as covered just
    // because its family prefix resolves a scope — this is the red the
    // issue asked for: a real PR adding this leaf without a declaration
    // would fail exactly this assertion.
    expect(isLeafScopeDeclared(synthetic!.method, synthetic!.path)).toBe(false);
  });

  test('AC1 follow-up (review round 1, HIGH item 2): a leaf added behind a register*Routes(app, deps) composition helper is also discovered and flagged undeclared', () => {
    // The fixture above only exercises the direct-call-factory shape
    // (`context.app.route('<base>', createFoo())`). This fixture instead
    // mirrors `plugins.ts`'s real composition shape — a local
    // `const app = new Hono()` handed to a sibling `register*Routes(app,
    // deps)` call — which the scan was blind to before this fixture (the
    // `/api/plugins/**` subtree resolved zero leaves).
    const leaves = scanRegisteredLeafRoutes(
      FIXTURE_COMPOSED_RUNTIME_ROUTES_PATH,
    );

    const ordinary = leaves.find((leaf) => leaf.path === '/api/system/status');
    expect(ordinary).toBeDefined();
    expect(isLeafScopeDeclared(ordinary!.method, ordinary!.path)).toBe(true);

    const synthetic = leaves.find(
      (leaf) =>
        leaf.path === '/api/system/__leaf_guard_fixture_composed_unmapped__',
    );
    expect(synthetic).toBeDefined();
    expect(synthetic).toMatchObject({ method: 'GET' });
    expect(isLeafScopeDeclared(synthetic!.method, synthetic!.path)).toBe(false);
  });
});

describe('pairing-route-scopes: table-driven lookups', () => {
  test.each([
    [
      'GET',
      '/api/tasks/t/room/agent-results/s/u/review',
      'orchestration:operate',
    ],
    [
      'HEAD',
      '/api/tasks/t/room/agent-results/s/u/review',
      'orchestration:operate',
    ],
    [
      'POST',
      '/api/tasks/t/room/agent-results/s/u/review',
      'orchestration:operate',
    ],
    [
      'POST',
      '/api/tasks/t/room/agent-results/s/u/review/thread',
      'orchestration:operate',
    ],
    [
      'GET',
      '/api/projects/demo/shared-work/task/presence',
      'orchestration:read',
    ],
    [
      'POST',
      '/api/projects/demo/shared-work/task/presence',
      'orchestration:operate',
    ],
    ['GET', '/api/projects', 'orchestration:read'],
    ['GET', '/api/skills/experiences', 'orchestration:read'],
    ['GET', '/api/tasks/task-1/user-input-references', 'orchestration:read'],
    ['POST', '/api/tasks/task-1/references', 'orchestration:operate'],
    ['GET', '/api/tasks/task-1/room', 'orchestration:read'],
    ['GET', '/api/tasks/task-1/room/history', 'orchestration:read'],
    ['GET', '/api/tasks/task-1/room/document', 'orchestration:read'],
    ['GET', '/api/tasks/task-1/room/events', 'orchestration:read'],
    ['GET', '/api/tasks/task-1/room/agent-requests', 'orchestration:read'],
    [
      'HEAD',
      '/api/tasks/task-1/room/agent-results/sessionId/turnId',
      'orchestration:operate',
    ],
    [
      'GET',
      '/api/tasks/task-1/room/agent-requests/shared-capabilities',
      'orchestration:operate',
    ],
    [
      'GET',
      '/api/tasks/task-1/room/agent-requests/shared',
      'orchestration:operate',
    ],
    [
      'GET',
      '/api/tasks/task-1/room/agent-results/shared',
      'orchestration:operate',
    ],
    [
      'GET',
      '/api/tasks/task-1/room/agent-results/sessionId/turnId',
      'orchestration:operate',
    ],
    [
      'POST',
      '/api/tasks/task-1/room/agent-requests/shared',
      'orchestration:operate',
    ],
    [
      'DELETE',
      '/api/tasks/task-1/room/agent-requests/shared/operationId',
      'orchestration:operate',
    ],
    [
      'GET',
      '/api/tasks/task-1/room/agent-decisions/shared',
      'orchestration:operate',
    ],
    [
      'POST',
      '/api/tasks/task-1/room/agent-decisions/shared',
      'orchestration:operate',
    ],
    ['POST', '/api/tasks/task-1/room/messages', 'orchestration:operate'],
    ['POST', '/api/tasks/task-1/room/live', 'orchestration:operate'],
    ['POST', '/api/tasks/task-1/room/edit-plan', 'orchestration:operate'],
    ['POST', '/api/tasks/task-1/room/output-feedback', 'orchestration:operate'],
    ['GET', '/api/projects/my-proj/knowledge/status', 'orchestration:read'],
    ['POST', '/api/projects', 'orchestration:operate'],
    [
      'PUT',
      '/api/projects/my-proj/identity/execution-root',
      'orchestration:operate',
    ],
    ['GET', '/api/usage-telemetry/disclosure', 'orchestration:read'],
    ['GET', '/api/usage-telemetry/delivery-status', 'orchestration:read'],
    ['POST', '/api/telemetry/panes', 'access:manage'],
    ['POST', '/api/usage-telemetry/connection-checks/product', 'access:manage'],
    ['POST', '/api/usage-telemetry/connection-checks/otel', 'access:manage'],
    [
      'POST',
      '/api/usage-telemetry/disclosure/acknowledgements',
      'access:manage',
    ],
    ['POST', '/api/projects/my-proj/file-preview', 'orchestration:read'],
    [
      'POST',
      '/api/projects/my-proj/file-preview/download',
      'orchestration:read',
    ],
    ['POST', '/api/projects/my-proj/file-preview/exists', 'orchestration:read'],
    [
      'DELETE',
      '/api/projects/my-proj/terminals/terminal-1',
      'terminal:operate',
    ],
    ['PATCH', '/agents/example/chat', 'orchestration:operate'],
    [
      'POST',
      '/agents/example/conversations/conversation-1/regenerate-title',
      'orchestration:operate',
    ],
    ['GET', '/api/orchestration/runs', 'orchestration:read'],
    [
      'GET',
      '/api/orchestration/sessions/thread-1/skill-experience',
      'orchestration:read',
    ],
    [
      'GET',
      '/api/starter-work/inspect-approval/candidate',
      'orchestration:read',
    ],
    ['POST', '/api/starter-work/launch', 'orchestration:operate'],
    [
      'GET',
      '/agents/example/conversations/conversation-1/export',
      'orchestration:read',
    ],
    ['DELETE', '/api/connections/example', 'orchestration:operate'],
    [
      'POST',
      '/api/conversations/some-id/acknowledgement',
      'orchestration:operate',
    ],
    ['GET', '/api/environments/ssh', 'orchestration:read'],
    ['GET', '/api/environments/ssh/some-id', 'orchestration:read'],
    ['POST', '/api/environments/ssh/some-id/connect', 'orchestration:operate'],
    // archive#1131 audit finding: this had NO table entry at all before
    // this PR (a straight coverage gap in the catch-all-mount exception
    // list, not a family-inheritance near-miss) — every remote-paired
    // credential got a fail-closed 403, invisible locally because loopback
    // callers bypass scope checks entirely.
    ['POST', '/tool-approval/some-approval-id', 'orchestration:operate'],
    // archive#1097: the cross-station-read leaf
    // override — see `pairing-route-scopes.ts`'s "Family-granularity
    // inheritance" docblock note and `docs/security/
    // remote-access-threat-model.md`'s "Cross-station reads" section.
    ['GET', '/api/environments/ssh/sessions', 'orchestration:operate'],
    ['HEAD', '/api/environments/ssh/sessions', 'orchestration:operate'],
    // A remote session's relayed history: full transcripts of another
    // Station, under the same leaf on purpose.
    [
      'GET',
      '/api/environments/ssh/sessions/env-id/external:claude:thread/history',
      'orchestration:operate',
    ],
    ['GET', '/api/pairing/devices', 'access:manage'],
    ['GET', '/api/pairing/native-relay-surfaces', 'access:manage'],
    ['POST', '/api/pairing/native-relay-surfaces', 'access:manage'],
    [
      'GET',
      '/api/pairing/native-device-bindings/11111111-1111-4111-8111-111111111111',
      'access:manage',
    ],
    [
      'POST',
      '/api/pairing/native-device-bindings/11111111-1111-4111-8111-111111111111/approve',
      'access:manage',
    ],
    ['GET', '/api/secret-bindings', 'access:manage'],
    ['GET', '/api/secret-bindings/integrations/github', 'access:manage'],
    ['GET', '/api/secret-bindings/github', 'access:manage'],
    ['POST', '/api/secret-bindings', 'access:manage'],
    ['PUT', '/api/secret-bindings/github', 'access:manage'],
    ['POST', '/api/secret-bindings/github/revoke', 'access:manage'],
    ['POST', '/api/secret-bindings/github/bind', 'access:manage'],
    ['POST', '/api/secret-bindings/github/unbind', 'access:manage'],
    [
      'POST',
      '/api/secret-bindings/integrations/github/migrate-stored-env',
      'access:manage',
    ],
    ['POST', '/api/secret-bindings/github/migrate-stored-env', 'access:manage'],
    ['GET', '/api/client-presence/summary', 'orchestration:read'],
    ['POST', '/api/pairing/offers', 'access:manage'],
    ['DELETE', '/api/pairing/devices/some-id', 'access:manage'],
    ['GET', '/api/pairing/requests', 'access:manage'],
    // archive#1398: the fleet inference family, one tier for every
    // method — the read (which models does this Station contribute) and the
    // write (generate tokens on one) are the same disclosure decision.
    ['GET', '/api/inference/manifest', 'inference:invoke'],
    ['POST', '/api/inference/completions', 'inference:invoke'],
    ['DELETE', '/api/inference/anything-added-later', 'inference:invoke'],
    // archive#1398 §10 OQ-2: the model-inventory leaf override.
    ['GET', '/api/connections/model-inventory', 'inference:invoke'],
    ['HEAD', '/api/connections/model-inventory', 'inference:invoke'],
    // Quota starts the engine and reads the same account limits as account-usage.
    ['GET', '/api/connections/codex/quota', 'access:manage'],
    // archive#1398: the fleet receipt leaves
    // name OTHER Stations — peer ids, operator-facing labels, contributed
    // model ids, and the fingerprints of peers that called in. Their source,
    // the outbound peer registry, is gated at `access:manage`, so anything
    // lower here would make the higher gate decorative. The rest of
    // `/monitoring` deliberately stays at the family read tier.
    ['GET', '/monitoring/fleet-routing-receipts', 'access:manage'],
    ['HEAD', '/monitoring/fleet-routing-receipts', 'access:manage'],
    ['GET', '/monitoring/fleet-serve-receipts', 'access:manage'],
    ['HEAD', '/monitoring/fleet-serve-receipts', 'access:manage'],
    ['GET', '/monitoring/stats', 'orchestration:read'],
    ['GET', '/monitoring/metrics', 'orchestration:read'],
    ['GET', '/api/registry/sources', 'access:manage'],
    ['POST', '/api/registry/sources', 'access:manage'],
    ['PATCH', '/api/registry/sources/source-1', 'access:manage'],
    ['POST', '/api/registry/sources/source-1/refresh', 'access:manage'],
    ['DELETE', '/api/registry/sources/source-1', 'access:manage'],
    ['GET', '/api/registry/kits', 'orchestration:read'],
    ['GET', '/api/registry/kits/example/layout', 'orchestration:read'],
    ['POST', '/api/registry/kits/example/disable', 'orchestration:operate'],
    ['POST', '/api/registry/kits/example/enable', 'orchestration:operate'],
    ['POST', '/api/registry/kits/example/actions', 'orchestration:operate'],
  ] as const)('%s %s requires %s', (method, path, expected) => {
    expect(requiredPairingScope(method, path)).toBe(expected);
  });

  test('gives the project-bound file-preview POST leaf an explicit read override', () => {
    expect(
      matchPairingScopeRule('POST', '/api/projects/:slug/file-preview'),
    ).toMatchObject({
      origin: 'explicit',
      prefix: '/api/projects/:slug/file-preview',
      scope: 'orchestration:read',
    });
    expect(
      isLeafScopeDeclared('POST', '/api/projects/:slug/file-preview'),
    ).toBe(true);
    expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).not.toContainEqual({
      method: 'POST',
      path: '/api/projects/:slug/file-preview',
    });
  });

  test.each(['set', 'disable'])(
    'gives ACP provider %s the explicit credential-management scope',
    (action) => {
      const path = `/acp/connections/:id/providers/${action}`;
      expect(matchPairingScopeRule('POST', path)).toMatchObject({
        origin: 'explicit',
        prefix: path,
        exact: true,
        scope: 'access:manage',
      });
      expect(isLeafScopeDeclared('POST', path)).toBe(true);
      expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).not.toContainEqual({
        method: 'POST',
        path,
      });
    },
  );

  /**
   * #2062. Promote is the one `/api/me` leaf whose write lands outside the
   * caller's own records, so the question "should it be a raised tier" has to
   * be answered by derivation rather than by the family comment. It is
   * answered NO, and this is the derivation: promote publishes through the
   * same project transaction `POST /api/projects/:slug/layouts` uses, so a
   * credential that can post a layout to a project directly can already
   * produce the identical record. A tier above that would refuse a caller for
   * taking the shorter route to a write it may already perform.
   *
   * If either side ever moves, this fails — which is the point. The equality
   * is asserted between the two resolved scopes, not against a literal, so
   * raising `/api/projects`'s tier alone is what reds it.
   */
  test('scopes promote exactly as writing the same layout to the project directly', () => {
    const promote = matchPairingScopeRule(
      'POST',
      '/api/me/layouts/:layoutSlug/promote',
    );
    const projectLayoutWrite = matchPairingScopeRule(
      'POST',
      '/api/projects/:slug/layouts',
    );
    expect(promote?.scope).toBeDefined();
    expect(promote?.scope).toBe(projectLayoutWrite?.scope);
    expect(
      isLeafScopeDeclared('POST', '/api/me/layouts/:layoutSlug/promote'),
    ).toBe(true);
  });

  // The saved-provider format check sends the provider's saved key to its saved
  // address. It has an explicit row of its own, not the connections family's
  // tier, so a read-only device is refused by the table and a device that only
  // holds the operate tier is refused by the handler (the operator in person).
  test('gives the saved-provider format check an explicit row that a read-only device does not satisfy', () => {
    expect(
      matchPairingScopeRule('POST', '/api/connections/proxy-1/formats'),
    ).toMatchObject({
      id: '/api/connections/:id/formats:operator-probe',
      origin: 'explicit',
      exact: true,
      scope: 'orchestration:operate',
    });
    expect(
      isLeafScopeDeclared('POST', '/api/connections/proxy-1/formats'),
    ).toBe(true);
    const request = {
      method: 'POST',
      path: '/api/connections/proxy-1/formats',
    };
    expect(
      pairingScopeSatisfiesHttpRoute(
        pairingScopePresetString('read-only'),
        'orchestration:operate',
        request,
      ),
    ).toBe(false);
    // The draft check beside it is held to the same floor.
    expect(requiredPairingScope('POST', '/api/connections/check')).toBe(
      'orchestration:operate',
    );
  });

  // Re-detection runs the host user's login shell, so it is a POST at the
  // operate tier; the catalogue read beside it stays a side-effect-free GET.
  test('gives the engine catalogue re-check the operate tier and keeps the catalogue read at read', () => {
    expect(
      matchPairingScopeRule('POST', '/acp/registry/recheck'),
    ).toMatchObject({
      origin: 'explicit',
      prefix: '/acp/registry/recheck',
      exact: true,
      scope: 'orchestration:operate',
    });
    expect(isLeafScopeDeclared('POST', '/acp/registry/recheck')).toBe(true);
    expect(requiredPairingScope('GET', '/acp/registry')).toBe(
      'orchestration:read',
    );
  });

  // Downloading the public agent registry reaches out to the network on
  // request; reading its status is a plain catalogue read.
  test('gives the public registry refresh the operate tier and its status the read tier', () => {
    expect(
      matchPairingScopeRule('POST', '/acp/registry/source/refresh'),
    ).toMatchObject({
      origin: 'explicit',
      prefix: '/acp/registry/source/refresh',
      exact: true,
      scope: 'orchestration:operate',
    });
    expect(isLeafScopeDeclared('POST', '/acp/registry/source/refresh')).toBe(
      true,
    );
    expect(requiredPairingScope('GET', '/acp/registry/source')).toBe(
      'orchestration:read',
    );
    expect(isLeafScopeDeclared('GET', '/acp/registry/source')).toBe(true);
  });

  test('does not let an exact ACP provider override classify a trailing descendant', () => {
    const path = '/acp/connections/:id/providers/set/future';
    expect(matchPairingScopeRule('POST', path)).toMatchObject({
      origin: 'family',
      prefix: '/acp',
      scope: 'orchestration:operate',
    });
    expect(isLeafScopeDeclared('POST', path)).toBe(false);
  });

  test('declares title regeneration as the local conversation mutation it is', () => {
    const path = '/agents/:slug/conversations/:conversationId/regenerate-title';
    expect(isLeafScopeDeclared('POST', path)).toBe(true);
    expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).toContainEqual({
      method: 'POST',
      path,
    });
    expect(requiredPairingScope('POST', path)).toBe('orchestration:operate');
  });

  test('classifies local conversation handoff mutation and read leaves at the orchestration family split', () => {
    const handoff = '/api/orchestration/conversations/:conversationId/handoff';
    const stagedHandoff =
      '/api/orchestration/conversations/:conversationId/staged-handoff';
    const handoffReceipt =
      '/api/orchestration/conversations/:conversationId/handoffs/:idempotencyKey';
    const eventWindow =
      '/api/orchestration/conversations/:conversationId/event-window';

    for (const [method, path, scope] of [
      ['POST', handoff, 'orchestration:operate'],
      ['POST', stagedHandoff, 'orchestration:operate'],
      ['GET', handoffReceipt, 'orchestration:read'],
      ['DELETE', handoffReceipt, 'orchestration:operate'],
      ['GET', eventWindow, 'orchestration:read'],
    ] as const) {
      expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).toContainEqual({
        method,
        path,
      });
      expect(isLeafScopeDeclared(method, path)).toBe(true);
      expect(matchPairingScopeRule(method, path)).toMatchObject({
        origin: 'family',
        prefix: '/api/orchestration',
        scope,
      });
      expect(requiredPairingScope(method, path)).toBe(scope);
    }
  });

  test('the runtime Work map requires separate read and write scopes', () => {
    const routes = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH)
      .filter(({ path }) => path === '/api/pull-request-feedback/work-map')
      .sort((a, b) => a.method.localeCompare(b.method))
      .map(({ method, path }) => [method, requiredPairingScope(method, path)]);
    expect(routes).toEqual([
      ['GET', 'orchestration:read'],
      ['POST', 'access:manage'],
    ]);
  });

  test('full runtime leaf completeness includes every conversation handoff route', () => {
    const leaves = scanRegisteredLeafRoutes(RUNTIME_ROUTES_PATH);
    const handoffLeaves = leaves.filter((leaf) =>
      [
        'POST /api/orchestration/conversations/:conversationId/handoff',
        'POST /api/orchestration/conversations/:conversationId/staged-handoff',
        'GET /api/orchestration/conversations/:conversationId/handoffs/:idempotencyKey',
        'DELETE /api/orchestration/conversations/:conversationId/handoffs/:idempotencyKey',
        'GET /api/orchestration/conversations/:conversationId/event-window',
      ].includes(`${leaf.method} ${leaf.path}`),
    );
    expect(handoffLeaves).toHaveLength(5);
    expect(
      handoffLeaves.filter(
        (leaf) => !isLeafScopeDeclared(leaf.method, leaf.path),
      ),
    ).toEqual([]);
  });

  test('declares the attachment handoff as its own exact project read leaf', () => {
    expect(
      matchPairingScopeRule(
        'POST',
        '/api/projects/:slug/file-preview/download',
      ),
    ).toMatchObject({
      origin: 'explicit',
      prefix: '/api/projects/:slug/file-preview/download',
      scope: 'orchestration:read',
    });
    expect(
      isLeafScopeDeclared('POST', '/api/projects/:slug/file-preview/download'),
    ).toBe(true);
    expect(PAIRING_SCOPE_FAMILY_INHERITED_LEAVES).not.toContainEqual({
      method: 'POST',
      path: '/api/projects/:slug/file-preview/download',
    });
  });

  test('declares the path-existence check as its own exact project read leaf', () => {
    expect(
      matchPairingScopeRule('POST', '/api/projects/:slug/file-preview/exists'),
    ).toMatchObject({
      origin: 'explicit',
      prefix: '/api/projects/:slug/file-preview/exists',
      scope: 'orchestration:read',
    });
    expect(
      isLeafScopeDeclared('POST', '/api/projects/:slug/file-preview/exists'),
    ).toBe(true);
  });

  test('keeps Project preview and its attachment handoff at read authority', () => {
    expect(
      requiredPairingScope('POST', '/api/projects/my-proj/file-preview'),
    ).toBe('orchestration:read');
    expect(
      requiredPairingScope(
        'POST',
        '/api/projects/my-proj/file-preview/download',
      ),
    ).toBe('orchestration:read');
  });

  test('terminal session ingress requires observe for reads and operate for writes without generic Project grants', () => {
    const base = '/api/projects/alpha/terminal-sessions';
    for (const [method, path, expected] of [
      ['GET', base, 'terminal:observe'],
      ['HEAD', base, 'terminal:observe'],
      ['GET', `${base}/terminal-id`, 'terminal:observe'],
      ['HEAD', `${base}/terminal-id`, 'terminal:observe'],
      ['POST', base, 'terminal:operate'],
      ['POST', `${base}/terminal-id/input`, 'terminal:operate'],
      ['POST', `${base}/terminal-id/resize`, 'terminal:operate'],
      ['POST', `${base}/terminal-id/restart`, 'terminal:operate'],
      ['DELETE', `${base}/terminal-id`, 'terminal:operate'],
    ] as const) {
      const scope = requiredPairingScope(method, path);
      expect(scope).toBe(expected);
      expect(matchPairingScopeRule(method, path)?.origin).toBe('explicit');
      for (const grant of ['orchestration:read', 'orchestration:operate'])
        expect(
          pairingScopeSatisfiesHttpRoute(grant, scope!, { method, path }),
        ).toBe(false);
      expect(
        pairingScopeSatisfiesHttpRoute('terminal:observe', scope!, {
          method,
          path,
        }),
      ).toBe(expected === 'terminal:observe');
      expect(
        pairingScopeSatisfiesHttpRoute('terminal:operate', scope!, {
          method,
          path,
        }),
      ).toBe(true);
    }
  });

  test('gives project terminal termination the explicit terminal-operate scope', () => {
    expect(
      matchPairingScopeRule(
        'DELETE',
        '/api/projects/:slug/terminals/:terminalId',
      ),
    ).toMatchObject({
      origin: 'explicit',
      prefix: '/api/projects/:slug/terminals/:terminalId',
      scope: 'terminal:operate',
    });
    expect(
      isLeafScopeDeclared(
        'DELETE',
        '/api/projects/:slug/terminals/:terminalId',
      ),
    ).toBe(true);
  });

  test('allows read-only paired devices to discover transcript UI tools but not integration configuration', async () => {
    const resolver = {
      verifyCredential: async () => true,
      identifyDevice: () => null,
      resolveGrantedScope: async () => pairingScopePresetString('read-only'),
    };
    const scope = requiredPairingScope(
      'GET',
      '/integrations/station-control/ui-tools',
    );
    expect(scope).toBe('orchestration:read');
    await expect(
      credentialAuthorizedForScope(resolver, scope!, 'paired-reader'),
    ).resolves.toBe(true);
    await expect(
      credentialAuthorizedForScope(
        resolver,
        requiredPairingScope('GET', '/integrations/station-control')!,
        'paired-reader',
      ),
    ).resolves.toBe(false);
  });

  test('makes integration detail and embedded tool execution explicit operate decisions', () => {
    expect(matchPairingScopeRule('GET', '/integrations/mcp-1')).toMatchObject({
      origin: 'explicit',
      scope: 'orchestration:operate',
      prefix: '/integrations/:id',
    });
    expect(
      matchPairingScopeRule('GET', '/integrations/mcp-1/ui/render/embedded'),
    ).toMatchObject({
      origin: 'explicit',
      scope: 'orchestration:operate',
      prefix: '/integrations/:serverId/ui/:toolName/embedded',
    });
    expect(
      matchPairingScopeRule('HEAD', '/integrations/mcp-1/ui/render/embedded'),
    ).toMatchObject({
      origin: 'explicit',
      scope: 'orchestration:operate',
      prefix: '/integrations/:serverId/ui/:toolName/embedded',
    });
    expect(
      isLeafScopeDeclared(
        'HEAD',
        '/integrations/:serverId/ui/:toolName/embedded',
      ),
    ).toBe(true);
    expect(
      requiredPairingScope('GET', '/integrations/mcp-1/ui/render/resource'),
    ).toBe('orchestration:read');
    expect(requiredPairingScope('GET', '/integrations')).toBe(
      'orchestration:read',
    );
  });

  test('fails closed (undefined) for a route with no table entry', () => {
    expect(
      requiredPairingScope('GET', '/api/totally-unmapped-surface'),
    ).toBeUndefined();
    expect(requiredPairingScope('GET', '/')).toBe('orchestration:read');
    expect(requiredPairingScope('POST', '')).toBeUndefined();
  });

  test('a route method not covered by any rule at a known prefix also fails closed', () => {
    // The table only defines read + mutate methods; an exotic method at an
    // otherwise-covered prefix still has to fail closed rather than
    // silently falling through to some default.
    expect(requiredPairingScope('TRACE', '/api/projects')).toBeUndefined();
  });

  test('pairing/device management is a single tier regardless of method', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(requiredPairingScope(method, '/api/pairing/offers')).toBe(
        'access:manage',
      );
    }
  });

  test('station#1131 review round 1 (HIGH): plugin host-approvals require access:manage, not the family default', () => {
    // Before this entry, approving a plugin's 'trusted' permission grant
    // resolved through the ordinary /api/plugins mutate tier
    // (orchestration:operate) — a tier the DEFAULT pairing preset
    // ('standard') already grants every paired device, defeating the
    // "isolated host approval channel" /grant's own error message
    // promises. access:manage is the one scope no paired-device preset
    // ever grants (see environment-security.ts's PAIRING_SCOPE_PRESETS
    // doc comment).
    for (const [method, path] of [
      ['POST', '/api/plugins/host-approvals'],
      ['GET', '/api/plugins/host-approvals/some-id'],
      ['GET', '/api/plugins/host-approvals/some-id/review'],
      ['POST', '/api/plugins/host-approvals/some-id/approve'],
      ['POST', '/api/plugins/host-approvals/some-id/deny'],
    ] as const) {
      expect(requiredPairingScope(method, path)).toBe('access:manage');
    }
    // Sanity: the rest of the /api/plugins family is unaffected — still
    // the ordinary family split, not swept up by the host-approvals
    // override.
    expect(requiredPairingScope('GET', '/api/plugins')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('POST', '/api/plugins/install')).toBe(
      'orchestration:operate',
    );
  });

  test('#2323 S5: plugin proposals read on the read tier and are created or dismissed on the operate tier', () => {
    expect(requiredPairingScope('GET', '/api/plugin-proposals')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('GET', '/api/plugin-proposals/p1')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('POST', '/api/plugin-proposals')).toBe(
      'orchestration:operate',
    );
    expect(
      requiredPairingScope('POST', '/api/plugin-proposals/p1/dismiss'),
    ).toBe('orchestration:operate');
  });

  test('#2323 S4: local plugin source status is a read-tier leaf of its own family', () => {
    expect(requiredPairingScope('GET', '/api/plugin-sources')).toBe(
      'orchestration:read',
    );
    // The reinstall it offers stays on the operate tier.
    expect(requiredPairingScope('POST', '/api/plugins/install')).toBe(
      'orchestration:operate',
    );
  });

  test('#2323 S1: plugin validation is not a read-tier route, because its body names a host path', () => {
    // Validation installs nothing, which reads like a case for the read
    // tier. It is not one: the caller supplies an arbitrary host path whose
    // manifest is read back. Same tier as `/preview`, which reads the same.
    expect(requiredPairingScope('POST', '/api/plugins/validate')).toBe(
      'orchestration:operate',
    );
    expect(requiredPairingScope('POST', '/api/plugins/validate')).toBe(
      requiredPairingScope('POST', '/api/plugins/preview'),
    );
  });

  test('station#3677 PR 2 review (BLOCKING): Home role requests require access:manage, not the family default', () => {
    // Request creation RETURNS the transaction-bound decision-session cookie,
    // and fetch-metadata headers only constrain browsers — so on the family
    // default (orchestration:operate, in the standard pairing preset) a
    // merely-paired raw HTTP client could mint the cookie, forge the
    // navigation headers against the consent listener, and grant ITSELF the
    // Home role with zero operator involvement. Same shape, same fix, same
    // reasoning as the host-approvals override above.
    for (const [method, path] of [
      ['POST', '/api/plugins/home-role/requests'],
      ['GET', '/api/plugins/home-role/requests/some-id'],
    ] as const) {
      expect(requiredPairingScope(method, path)).toBe('access:manage');
    }
    // The read/revoke/candidates leaves stay on the family tiers: none of
    // them mints authority, and revoke's floor direction is the disclosed
    // archive#3673 trade.
    expect(requiredPairingScope('GET', '/api/plugins/home-role')).toBe(
      'orchestration:read',
    );
    expect(
      requiredPairingScope('GET', '/api/plugins/home-role/candidates'),
    ).toBe('orchestration:read');
    expect(requiredPairingScope('DELETE', '/api/plugins/home-role')).toBe(
      'orchestration:operate',
    );
  });

  test('credential-profile management requires access:manage for every declared leaf', async () => {
    const leaves = [
      ['GET', '/api/connections/agent/codex/credential-recovery'],
      ['POST', '/api/connections/agent/codex/credential-recovery/profiles'],
      [
        'DELETE',
        '/api/connections/agent/codex/credential-recovery/profiles/profile-a',
      ],
      [
        'PUT',
        '/api/connections/agent/codex/credential-recovery/profiles/profile-a/enrollment',
      ],
      [
        'PUT',
        '/api/connections/agent/codex/credential-recovery/profiles/profile-a/env',
      ],
      ['PUT', '/api/connections/agent/codex/credential-recovery/policy'],
      [
        'POST',
        '/api/connections/agent/codex/credential-recovery/profiles/profile-a/import',
      ],
      [
        'POST',
        '/api/connections/agent/codex/credential-recovery/profiles/profile-a/apply',
      ],
      // "Continue on <label>" lists and switches the same accounts from a
      // usage-limit stop, so it is not the Session family's operate tier.
      ['GET', '/api/orchestration/sessions/thread-1/usage-limit/continue-on'],
      ['POST', '/api/orchestration/sessions/thread-1/usage-limit/continue-on'],
    ] as const;
    const standardResolver = {
      verifyCredential: vi.fn(async () => true),
      identifyDevice: () => null,
      resolveGrantedScope: vi.fn(async () =>
        pairingScopePresetString('standard'),
      ),
    };
    const operatorResolver = {
      verifyCredential: vi.fn(async () => true),
      identifyDevice: () => null,
      resolveGrantedScope: vi.fn(async () => DEFAULT_GRANT_PAIRING_SCOPE),
    };

    for (const [method, path] of leaves) {
      expect(requiredPairingScope(method, path)).toBe('access:manage');
      await expect(
        credentialAuthorizedForScope(
          standardResolver,
          requiredPairingScope(method, path)!,
          'remote-standard-credential',
        ),
      ).resolves.toBe(false);
      await expect(
        credentialAuthorizedForScope(
          operatorResolver,
          requiredPairingScope(method, path)!,
          'operator-credential',
        ),
      ).resolves.toBe(true);
    }
  });

  test('standard paired credentials cannot manage host marketplace sources', async () => {
    const standardResolver = {
      verifyCredential: vi.fn(async () => true),
      identifyDevice: () => null,
      resolveGrantedScope: vi.fn(async () =>
        pairingScopePresetString('standard'),
      ),
    };
    const operatorResolver = {
      verifyCredential: vi.fn(async () => true),
      identifyDevice: () => null,
      resolveGrantedScope: vi.fn(async () => DEFAULT_GRANT_PAIRING_SCOPE),
    };
    for (const [method, path] of [
      ['GET', '/api/registry/sources'],
      ['POST', '/api/registry/sources'],
      ['PATCH', '/api/registry/sources/source-1'],
      ['POST', '/api/registry/sources/source-1/refresh'],
      ['DELETE', '/api/registry/sources/source-1'],
    ] as const) {
      const requiredScope = requiredPairingScope(method, path)!;
      await expect(
        credentialAuthorizedForScope(
          standardResolver,
          requiredScope,
          'remote-standard-credential',
        ),
      ).resolves.toBe(false);
      await expect(
        credentialAuthorizedForScope(
          operatorResolver,
          requiredScope,
          'operator-credential',
        ),
      ).resolves.toBe(true);
    }
    await expect(
      credentialAuthorizedForScope(
        standardResolver,
        requiredPairingScope('GET', '/api/registry/skills')!,
        'remote-standard-credential',
      ),
    ).resolves.toBe(true);
  });

  test('a bare prefix segment collision does not falsely match (path boundary correctness)', () => {
    // '/api/agentsomething' must not be treated as being under '/api/agents'.
    expect(requiredPairingScope('GET', '/api/agentsomething')).toBeUndefined();
  });
});

describe('pairing-route-scopes: leaf override precedence (station#1097 review round 2, HIGH)', () => {
  test('the longer, more specific /sessions leaf entry wins over the /api/environments/ssh family entry', () => {
    // Sanity: the family prefix alone still resolves to its own (lower)
    // read tier for every OTHER path under it.
    expect(requiredPairingScope('GET', '/api/environments/ssh')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('GET', '/api/environments/ssh/some-id')).toBe(
      'orchestration:read',
    );

    // The leaf itself, and anything nested under it, resolves to the
    // stricter tier instead — proving the longest-prefix matcher picks the
    // more specific rule over the family rule it is nested inside.
    expect(requiredPairingScope('GET', '/api/environments/ssh/sessions')).toBe(
      'orchestration:operate',
    );
    expect(requiredPairingScope('HEAD', '/api/environments/ssh/sessions')).toBe(
      'orchestration:operate',
    );
  });

  test('the leaf override only adds GET/HEAD rules — an unanticipated mutating method on that path still fails closed to a real scope via the family rule, never undefined', () => {
    // No route actually registers a mutating method on this leaf today, but
    // the table's fail-closed contract means it must still resolve
    // deterministically. The leaf override above only added GET/HEAD rules,
    // so a POST here falls through to the family's own mutate-tier rule
    // (`/api/environments/ssh`, already `orchestration:operate` for every
    // mutating method) rather than resolving to `undefined`.
    expect(requiredPairingScope('POST', '/api/environments/ssh/sessions')).toBe(
      'orchestration:operate',
    );
  });
});

describe('station#1398 slice 4: the fleet receipt leaves (security review, M-4)', () => {
  test('NO paired-device preset reads the fleet receipts — including the default one', () => {
    // The finding this test exists for. At the first cut's
    // `orchestration:operate`, `standard` (the DEFAULT pairing preset) and
    // `delegation` both passed, so an ordinary paired laptop could enumerate
    // which machines the owner has paired, what they contribute, and which
    // peers have been calling in — while being refused that same information
    // at its source, `/api/environments/peers` (`access:manage`). A leaf that
    // discloses what a higher gate protects makes the higher gate decorative.
    for (const path of [
      '/monitoring/fleet-routing-receipts',
      '/monitoring/fleet-serve-receipts',
    ]) {
      const required = requiredPairingScope('GET', path);
      expect(required).toBe('access:manage');
      for (const preset of [
        'read-only',
        'standard',
        'delegation',
        'inference',
      ] as const) {
        expect(
          pairingScopeIncludes(pairingScopePresetString(preset), required!),
        ).toBe(false);
      }
      // The default grant DOES reach it, and that is the correct answer
      // rather than an oversight: `DEFAULT_GRANT_PAIRING_SCOPE` carries
      // `access:manage` and covers unscoped offers, migrated pre-scoping
      // credentials, and the OPERATOR BOOTSTRAP credential — the owner's own
      // authority over their own machine. The tier's job is to keep fleet
      // topology away from delegated devices, not from the operator. Pinned
      // explicitly so the distinction is a decision on the record.
      expect(pairingScopeIncludes(DEFAULT_GRANT_PAIRING_SCOPE, required!)).toBe(
        true,
      );
    }
  });

  test('the receipt leaves sit ABOVE their family, and the family is unmoved', () => {
    // The override must be a leaf, not a family raise: everything else under
    // /monitoring is this Station talking about itself and stays readable at
    // the ordinary tier.
    expect(requiredPairingScope('GET', '/monitoring/stats')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('GET', '/monitoring/events')).toBe(
      'orchestration:read',
    );
    expect(
      requiredPairingScope('GET', '/monitoring/fleet-routing-receipts'),
    ).toBe('access:manage');
  });

  test('an inference-preset PEER cannot read the receipts about itself', () => {
    // The peers these records name are exactly the population that must not
    // read them: a contributing peer learning which other machines the owner
    // routes to is fleet-topology disclosure the design's §5.2 narrows.
    const scope = pairingScopePresetString('inference');
    for (const path of [
      '/monitoring/fleet-routing-receipts',
      '/monitoring/fleet-serve-receipts',
    ]) {
      const required = requiredPairingScope('GET', path);
      expect(required).toBeDefined();
      expect(pairingScopeIncludes(scope, required!)).toBe(false);
    }
  });
});

describe('station#1398 slice 2: the fleet inference family and the model-inventory override', () => {
  test('no credential that exists today reaches /api/inference without a grant minted for it', () => {
    // The decoupling's payoff, stated as an authorization fact rather than a
    // constant: the default grant (unscoped offers, migrated pre-scoping
    // credentials, the operator bootstrap credential) and every pre-#1398
    // preset are all refused. Only the `inference` preset passes.
    for (const scope of [
      DEFAULT_GRANT_PAIRING_SCOPE,
      pairingScopePresetString('read-only'),
      pairingScopePresetString('standard'),
      pairingScopePresetString('delegation'),
    ]) {
      expect(pairingScopeIncludes(scope, 'inference:invoke')).toBe(false);
    }
    expect(
      pairingScopeIncludes(
        pairingScopePresetString('inference'),
        'inference:invoke',
      ),
    ).toBe(true);
  });

  test('the inference preset buys the inference family and NOTHING else', () => {
    const scope = pairingScopePresetString('inference');
    const required = requiredPairingScope('GET', '/api/inference/manifest');
    expect(required).toBeDefined();
    expect(pairingScopeIncludes(scope, required!)).toBe(true);

    // Every other family this peer might try. Each resolves to a real scope
    // (never `undefined`, which would be a fail-closed bug signal), and the
    // inference-only grant satisfies none of them.
    for (const [method, path] of [
      ['GET', '/api/orchestration/sessions'],
      ['POST', '/api/orchestration/delegations'],
      ['POST', '/api/agents/example/chat'],
      ['GET', '/api/coding/files'],
      ['POST', '/api/pairing/offers'],
      ['GET', '/config/app'],
      ['PUT', '/config/app'],
    ] as const) {
      const scopeRequired = requiredPairingScope(method, path);
      expect(scopeRequired).toBeDefined();
      expect(pairingScopeIncludes(scope, scopeRequired!)).toBe(false);
    }
  });

  test('the ONE route the inference preset also buys is the model-inventory leaf, and it is the contributed subset', () => {
    // Called out because this test's title would otherwise be false: the
    // OQ-2 leaf override means an inference-preset grant DOES reach
    // `GET /api/connections/model-inventory`. That is deliberate and only
    // defensible because the payload was narrowed in the same change —
    // otherwise raising the tier would hand the full launchable enumeration
    // to exactly the peer class `model-not-contributed`'s refusal parity
    // keeps it from. The payload half is pinned in
    // `routes/connections/__tests__/connections.routes.test.ts`; this pins
    // that the reach is real and intentional rather than an oversight.
    const scope = pairingScopePresetString('inference');
    const required = requiredPairingScope(
      'GET',
      '/api/connections/model-inventory',
    );
    expect(required).toBe('inference:invoke');
    expect(pairingScopeIncludes(scope, required!)).toBe(true);

    // And it buys nothing else under `/api/connections` — the sibling
    // endpoints that DO enumerate every connection stay out of reach.
    for (const path of [
      '/api/connections',
      '/api/connections/models',
      '/api/connections/agents',
      '/api/connections/agents/catalog',
    ]) {
      const siblingScope = requiredPairingScope('GET', path);
      expect(siblingScope).toBe('orchestration:read');
      expect(pairingScopeIncludes(scope, siblingScope!)).toBe(false);
    }
  });

  test('OQ-2: the model-inventory leaf wins over the /api/connections family without disturbing its siblings', () => {
    expect(requiredPairingScope('GET', '/api/connections')).toBe(
      'orchestration:read',
    );
    expect(requiredPairingScope('GET', '/api/connections/models')).toBe(
      'orchestration:read',
    );
    expect(
      requiredPairingScope('GET', '/api/connections/model-inventory'),
    ).toBe('inference:invoke');
    // Same fail-closed discipline as the ssh/sessions override: the leaf
    // adds GET/HEAD only, so an unanticipated mutating method still resolves
    // to a real scope through the family rule rather than to `undefined`.
    expect(
      requiredPairingScope('POST', '/api/connections/model-inventory'),
    ).toBe('orchestration:operate');
  });
});

describe('pairing-route-scopes: WS upgrade paths', () => {
  test('voice requires orchestration:operate', () => {
    expect(PAIRING_WS_SCOPES.voice).toBe('orchestration:operate');
  });

  test('every WS scope is a real member of the pairing-scope vocabulary', () => {
    // terminal:operate never appears as an HTTP route-table value (terminal
    // has no HTTP surface — see this file's module doc), so this checks
    // against PAIRING_SCOPES directly rather than the HTTP table's values.
    for (const scope of Object.values(PAIRING_WS_SCOPES)) {
      expect(PAIRING_SCOPES).toContain(scope);
    }
  });
});

/**
 * `credentialAuthorizedForScope` is the exact function the voice WebSocket
 * first-frame auth wrapper calls in `runtime-initialize.ts`
 * (`PAIRING_WS_SCOPES.voice`), exercised here without the runtime's heavy
 * cold-start wiring (archive#1098).
 */
describe.each([['voice', PAIRING_WS_SCOPES.voice]] as const)(
  'credentialAuthorizedForScope: %s WebSocket gate',
  (_name, requiredScope) => {
    test('a read-only credential is denied', async () => {
      const resolver = {
        verifyCredential: vi.fn(async () => true),
        identifyDevice: () => null,
        resolveGrantedScope: vi.fn(async () =>
          pairingScopePresetString('read-only'),
        ),
      };
      await expect(
        credentialAuthorizedForScope(resolver, requiredScope, 'device-1'),
      ).resolves.toBe(false);
    });

    test('a standard credential is allowed', async () => {
      const resolver = {
        verifyCredential: vi.fn(async () => true),
        identifyDevice: () => null,
        resolveGrantedScope: vi.fn(async () =>
          pairingScopePresetString('standard'),
        ),
      };
      await expect(
        credentialAuthorizedForScope(resolver, requiredScope, 'device-1'),
      ).resolves.toBe(true);
    });

    test('the full-scope (operator) credential is allowed', async () => {
      const resolver = {
        verifyCredential: vi.fn(async () => true),
        identifyDevice: () => null,
        resolveGrantedScope: vi.fn(async () => DEFAULT_GRANT_PAIRING_SCOPE),
      };
      await expect(
        credentialAuthorizedForScope(resolver, requiredScope, 'operator'),
      ).resolves.toBe(true);
    });

    test('an invalid credential is denied before resolveGrantedScope is ever called', async () => {
      const resolveGrantedScope = vi.fn(
        async () => DEFAULT_GRANT_PAIRING_SCOPE,
      );
      const resolver = {
        verifyCredential: vi.fn(async () => false),
        identifyDevice: () => null,
        resolveGrantedScope,
      };
      await expect(
        credentialAuthorizedForScope(resolver, requiredScope, 'garbage'),
      ).resolves.toBe(false);
      expect(resolveGrantedScope).not.toHaveBeenCalled();
    });

    test('an unresolvable (undefined) scope is denied', async () => {
      const resolver = {
        verifyCredential: vi.fn(async () => true),
        identifyDevice: () => null,
        resolveGrantedScope: vi.fn(async () => undefined),
      };
      await expect(
        credentialAuthorizedForScope(resolver, requiredScope, 'device-1'),
      ).resolves.toBe(false);
    });
  },
);

describe('API docs stay credentialed while their launcher does not (#934)', () => {
  // The tempting fix for the tray's 401 is to exempt the docs as `public`. The
  // `public` bypass does not check loopback, so on a Station bound to all
  // interfaces that hands the full route inventory and every schema to any
  // peer that can reach the listener. The launcher page exists so the docs
  // never have to become public; these assertions are what stops the shortcut
  // from being taken later.
  test.each(['/ui', '/doc'])('%s requires a credential', (path) => {
    const rule = requiredExternalSurfaceCapability('http', 'GET', path);
    expect(rule).toBeDefined();
    expect(rule?.capability).not.toBe('public');
  });

  test('the launcher itself is public, and only for GET', () => {
    expect(
      requiredExternalSurfaceCapability(
        'http',
        'GET',
        PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
      )?.capability,
    ).toBe('public');
    // A public POST here would be a second, unproven write surface.
    const post = requiredExternalSurfaceCapability(
      'http',
      'POST',
      PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH,
    );
    expect(post?.capability).not.toBe('public');
  });
});

/*
 * Engine device-code login. These leaves START a process on the host, so they
 * carry their own `engine:login` rule instead of inheriting the enrolment
 * family's `access:manage`. Pinned because deleting that rule would go
 * unnoticed otherwise: the explicit enrolment prefix still matches every leaf
 * beneath it, so the leaf scan would keep reporting them as declared.
 */
describe('engine device-code login routes', () => {
  const leaf = '/api/connections/agent/:id/enrolment/:ref/device-code';

  test.each(['GET', 'POST', 'DELETE'] as const)(
    '%s on the device-code leaf requires engine:login through its own rule',
    (method) => {
      expect(requiredPairingScope(method, leaf)).toBe('engine:login');
      expect(matchPairingScopeRule(method, leaf)).toMatchObject({
        origin: 'explicit',
        prefix: leaf,
        scope: 'engine:login',
      });
    },
  );

  test('the enrolment leaf above it keeps access:manage', () => {
    expect(
      requiredPairingScope('GET', '/api/connections/agent/:id/enrolment/:ref'),
    ).toBe('access:manage');
  });
});

test('minting a plugin telemetry pane capability requires an access-management credential', async () => {
  const required = requiredPairingScope('POST', '/api/telemetry/panes');
  expect(required).toBe('access:manage');
  expect(isLeafScopeDeclared('POST', '/api/telemetry/panes')).toBe(true);
  for (const granted of [
    pairingScopePresetString('read-only'),
    pairingScopePresetString('standard'),
  ]) {
    await expect(
      credentialAuthorizedForScope(
        {
          verifyCredential: async () => true,
          identifyDevice: () => null,
          resolveGrantedScope: async () => granted,
        },
        required!,
        'paired-device',
      ),
    ).resolves.toBe(false);
  }
  await expect(
    credentialAuthorizedForScope(
      {
        verifyCredential: async () => true,
        identifyDevice: () => null,
        resolveGrantedScope: async () => DEFAULT_GRANT_PAIRING_SCOPE,
      },
      required!,
      'local-grant',
    ),
  ).resolves.toBe(true);
});

test('declares exact inventory input inspection at the read tier', () => {
  const path = '/api/orchestration/sessions/:threadId/inputs/:eventId';
  expect(isLeafScopeDeclared('GET', path)).toBe(true);
  expect(requiredPairingScope('GET', path)).toBe('orchestration:read');
});

test('Task write-back log is a declared Task read', () => {
  expect(isLeafScopeDeclared('GET', '/api/tasks/:taskId/write-back')).toBe(
    true,
  );
  expect(requiredPairingScope('GET', '/api/tasks/task-a/write-back')).toBe(
    'orchestration:read',
  );
});

test('who changed a Task is read like the Task, and a read-only device removes no text', () => {
  const read = { method: 'GET', path: '/api/tasks/task-a/history' };
  const remove = {
    method: 'POST',
    path: '/api/tasks/task-a/history/change-1/remove-texts',
  };
  expect(isLeafScopeDeclared('GET', '/api/tasks/:taskId/history')).toBe(true);
  expect(
    isLeafScopeDeclared(
      'POST',
      '/api/tasks/:taskId/history/:changeId/remove-texts',
    ),
  ).toBe(true);
  expect(requiredPairingScope(read.method, read.path)).toBe(
    requiredPairingScope('GET', '/api/tasks/task-a'),
  );
  expect(requiredPairingScope(remove.method, remove.path)).toBe(
    'orchestration:operate',
  );
  const passes = (
    preset: Parameters<typeof pairingScopePresetString>[0],
    route: typeof read,
  ) =>
    pairingScopeSatisfiesHttpRoute(
      pairingScopePresetString(preset),
      requiredPairingScope(route.method, route.path)!,
      route,
    );
  // Another Station that only borrows a model reads no Task's history.
  expect(passes('inference', read)).toBe(false);
  expect(passes('read-only', read)).toBe(true);
  expect(passes('read-only', remove)).toBe(false);
  expect(passes('standard', remove)).toBe(true);
});

test('Task capture and review comments require operate scope; capture reads use read scope', () => {
  expect(
    requiredPairingScope(
      'POST',
      '/api/mobile-devices/projects/demo/device-artifacts/upload',
    ),
  ).toBe('terminal:operate');
  expect(
    requiredPairingScope(
      'POST',
      '/api/tasks/task-a/review/device-repro-bundles',
    ),
  ).toBe('terminal:operate');
  for (const path of [
    '/api/tasks/task-a/review/walkthroughs',
    '/api/tasks/task-a/review/walkthroughs/clip-a',
    '/api/tasks/task-a/review/walkthroughs/clip-a/video',
    '/api/tasks/task-a/review/walkthroughs/clip-a/frames/frame-a',
  ])
    expect(requiredPairingScope('GET', path)).toBe('orchestration:read');
  expect(
    requiredPairingScope('POST', '/api/tasks/task-a/review/captures'),
  ).toBe('orchestration:operate');
  expect(
    requiredPairingScope('GET', '/api/tasks/task-a/review/capture-sessions'),
  ).toBe('orchestration:read');
  expect(
    requiredPairingScope(
      'GET',
      '/api/tasks/task-a/review/device-capture-sessions',
    ),
  ).toBe('terminal:operate');
  expect(
    requiredPairingScope('POST', '/api/tasks/task-a/review/device-captures'),
  ).toBe('terminal:operate');
  for (const [method, path] of [
    ['POST', '/api/tasks/task-a/review/device-recordings'],
    ['GET', '/api/tasks/task-a/review/device-recordings/job-a'],
    ['POST', '/api/tasks/task-a/review/device-recordings/job-a/stop'],
  ] as const)
    expect(requiredPairingScope(method, path)).toBe('terminal:operate');
  expect(
    requiredPairingScope(
      'GET',
      '/api/tasks/task-a/review/captures/capture-a/content',
    ),
  ).toBe('orchestration:read');
  expect(requiredPairingScope('POST', '/api/tasks/task-a/review/threads')).toBe(
    'orchestration:operate',
  );
  expect(
    requiredPairingScope('POST', '/api/tasks/task-a/review/captures/extra'),
  ).toBe('orchestration:operate');
});
test('integration status has only the Connections read scope', () => {
  expect(requiredPairingScope('GET', '/api/integrations/status')).toBe(
    'orchestration:read',
  );
  expect(requiredPairingScope('HEAD', '/api/integrations/status')).toBe(
    'orchestration:read',
  );
  expect(
    requiredPairingScope('POST', '/api/integrations/status'),
  ).toBeUndefined();
  expect(
    requiredPairingScope('GET', '/api/integrations/status/other'),
  ).toBeUndefined();
});
