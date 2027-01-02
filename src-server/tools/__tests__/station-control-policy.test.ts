/**
 * #2377 slice A: the station-control authority table against the owner's
 * decisions, written out here independently of the table so a weakened entry
 * cannot pass by agreeing with itself.
 */
import { describe, expect, test } from 'vitest';

import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  authorizeStationControlRequest,
  DISPATCH_ROUTES,
  evaluateStationControlPolicy,
  matchStationControlRoute,
  RESTRICTED_NETWORK_STATION_CONTROL_TOOLS,
  restrictedNetworkRouteWithheld,
  restrictedNetworkStationControlTools,
  STATION_CONTROL_INFRASTRUCTURE_POLICY,
  STATION_CONTROL_OPERATOR_PRINCIPAL_ID,
  STATION_CONTROL_TOOL_POLICY,
  type StationControlDispatchTarget,
  type StationControlPolicyCaller,
  type StationControlPolicyContext,
  type StationControlToolPolicy,
  stationControlOutOfScopeRefusal,
  stationControlRefusalBody,
  stationControlScopeRefusal,
  stationControlSessionScope,
} from '../station-control-policy.js';

const OPERATOR = 'human:local:operator';
const isOperatorPrincipal = (id: string) => id === OPERATOR;

const TABLE = Object.entries(STATION_CONTROL_TOOL_POLICY) as [
  string,
  StationControlToolPolicy,
][];

// Decision 1 (owner, 2026-09-25), transcribed from the issue.
// Decision 1 names no delegated-custody exception: every Station-wide
// mutation needs a bound operator caller.
const DECISION_1_BOUND_OPERATOR = [
  'create_agent',
  'update_agent',
  'delete_agent',
  'install_skill',
  'uninstall_skill',
  'update_skill',
  'delete_integration',
  'update_config',
  'add_job',
  'update_job',
  'run_job',
  'enable_job',
  'disable_job',
  'delete_job',
  'create_ssh_environment',
  'connect_ssh_environment',
  'disconnect_ssh_environment',
  'remove_ssh_environment',
  'reindex_knowledge',
  'migrate_knowledge',
  // Guides are shared server state; the first slice keeps bound operator authority.
  'write_pull_request_guides',
];
// Decision 2 (slice B): operator-wide reads — Station-wide data no single
// person's view contains — need a bound caller acting for the operator.
const DECISION_2_OPERATOR_READS = [
  // get_job_logs is now scoped per recorded run target at the route.
  'get_achievements',
  'get_ssh_environment',
  // Slice B review: Station-wide usage totals (H1), the operator-only
  // plugin update scan (M1) and the saved SSH environment list (M2).
  'get_usage',
  'check_plugin_updates',
  'list_delegation_environments',
  'read_pull_request_guide',
  // #4513: Station-wide sources, rules and execution ledger.
  'list_automation_sources',
  'list_automation_rules',
  'list_automation_deliveries',
  'list_automation_episodes',
  // Database diagnostics include sizes for Sessions across the Station.
  'storage_report',
];
// Decision 2 (slice B): reads scoped to the principal the caller's session
// acts for. Transcribed from the slice B brief, independently of the table.
const DECISION_2_PRINCIPAL_READS = [
  'list_conversations',
  'get_conversation_messages',
  // #3159: the route further limits it to the caller's conversation, its
  // scope, and conversations a person referenced there.
  'read_conversation',
  'board_read',
  'get_basis',
  'get_answer_assessment_target',
  'get_task_basis',
  'get_session_inventory',
  'list_plugins',
  'read_monitoring_events',
  'navigate_to',
  'list_projects',
  'get_project',
  'list_project_layouts',
  'search_knowledge',
  'get_review_request',
  'list_review_receipts',
  'get_review_receipt',
  // #3160: an owner-scoped read of a Session the owner may read.
  'wait_session',
  // #3413: owner-scoped reads of the Sessions the caller's scope admits.
  'list_project_activity',
  'get_session_digest',
];
// Decision 3: answering a worker's request needs bound + Project approve;
// until slice C adds the Project path, only the bound operator.
const DECISION_3_BOUND_APPROVE = ['respond_to_task_request'];
const DECISION_1_PERSON_ONLY = [
  'create_integration',
  'install_registry_integration',
  'create_provider',
];
// `propose_job` never proposes a job that trusts every tool: the person
// chooses that themselves.
const DECISION_1_PERSON_ONLY_WITH_TRUST_ALL_TOOLS = [
  'add_job',
  'update_job',
  'propose_job',
];
// Slice C: dispatch keeps today's effective policy (any verified caller).
const SLICE_C_DISPATCH = [
  'send_message',
  'delegate_task',
  'continue_task',
  'interrupt_task',
  'get_task',
  'get_task_events',
  'list_delegated_tasks',
];

const CALLERS: Record<string, StationControlPolicyCaller | null> = {
  none: null,
  'bound-operator': {
    assurance: 'bound',
    principal: { id: OPERATOR, elevationEligible: true },
  },
  'bound-operator-inferred': {
    assurance: 'bound',
    principal: { id: OPERATOR, elevationEligible: false },
  },
  'bound-other-person': {
    assurance: 'bound',
    principal: { id: 'human:local:someone-else', elevationEligible: true },
  },
  'delegated-operator': {
    assurance: 'delegated-custody',
    principal: { id: OPERATOR, elevationEligible: true },
  },
  'bearer-operator': {
    assurance: 'bearer-exposed',
    principal: { id: OPERATOR, elevationEligible: true },
  },
};
const BODIES: unknown[] = [undefined, { trustAllTools: true }];

function contexts(): StationControlPolicyContext[] {
  return Object.values(CALLERS).flatMap((caller) =>
    BODIES.map((body) => ({ caller, isOperatorPrincipal, body })),
  );
}

describe('station-control authority table: the owner decisions', () => {
  test('decision 1: station-wide mutations need a bound operator caller', () => {
    for (const name of DECISION_1_BOUND_OPERATOR) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof STATION_CONTROL_TOOL_POLICY
      ] as StationControlToolPolicy;
      expect([name, policy.assurance, policy.role]).toEqual([
        name,
        'bound',
        'operator',
      ]);
    }
  });

  test('decision 3: answering a worker request needs a bound caller whose owner holds Project approve', () => {
    for (const name of DECISION_3_BOUND_APPROVE) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof STATION_CONTROL_TOOL_POLICY
      ] as StationControlToolPolicy;
      expect([
        name,
        policy.assurance,
        policy.role,
        policy.projectAction,
        policy.tightenedBy,
      ]).toEqual([name, 'bound', 'project', 'approve', ['C']]);
    }
  });

  test('decision 2: operator-wide reads need a bound operator caller', () => {
    for (const name of DECISION_2_OPERATOR_READS) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof STATION_CONTROL_TOOL_POLICY
      ] as StationControlToolPolicy;
      expect([name, policy.assurance, policy.role, policy.toolClass]).toEqual([
        name,
        'bound',
        'operator',
        'read-only',
      ]);
    }
  });

  test('decision 2: principal-scoped reads need a caller whose session has a recorded owner', () => {
    for (const name of DECISION_2_PRINCIPAL_READS) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof STATION_CONTROL_TOOL_POLICY
      ] as StationControlToolPolicy;
      expect([name, policy.toolClass, policy.assurance]).toEqual([
        name,
        'read-only',
        'any',
      ]);
      expect([name, ['self', 'project'].includes(policy.role)]).toEqual([
        name,
        true,
      ]);
      expect([
        name,
        evaluateStationControlPolicy(policy, { caller: null })?.code,
      ]).toEqual([name, 'station_control_caller_required']);
      expect([
        name,
        evaluateStationControlPolicy(policy, {
          caller: { assurance: 'bearer-exposed' },
        })?.code,
      ]).toEqual([name, 'station_control_role_required']);
      expect([
        name,
        evaluateStationControlPolicy(policy, {
          caller: CALLERS['bound-other-person'],
          isOperatorPrincipal,
        }),
      ]).toEqual([name, undefined]);
      expect([
        name,
        evaluateStationControlPolicy(policy, {
          caller: {
            assurance: 'bearer-exposed',
            principal: {
              id: 'human:local:someone-else',
              elevationEligible: true,
            },
          },
          isOperatorPrincipal,
        }),
      ]).toEqual([name, undefined]);
    }
  });

  test('no operator mutation accepts less than a bound caller', () => {
    for (const [name, policy] of TABLE)
      if (policy.role === 'operator')
        expect([name, policy.assurance]).toEqual([name, 'bound']);
  });

  test('decision 1: host code and credentials are a person’s step', () => {
    const always = TABLE.filter(([, p]) => p.personOnly === 'always').map(
      ([n]) => n,
    );
    expect(always.sort()).toEqual([...DECISION_1_PERSON_ONLY].sort());
    const conditional = TABLE.filter(
      ([, p]) => p.personOnly === 'when-trust-all-tools',
    ).map(([n]) => n);
    expect(conditional.sort()).toEqual(
      [...DECISION_1_PERSON_ONLY_WITH_TRUST_ALL_TOOLS].sort(),
    );
  });

  test('the operator set matches the owner decisions for reads and mutations', () => {
    const operator = TABLE.filter(([, p]) => p.role === 'operator').map(
      ([n]) => n,
    );
    expect(operator.sort()).toEqual(
      [
        ...DECISION_1_BOUND_OPERATOR,
        ...DECISION_2_OPERATOR_READS,
        ...DECISION_1_PERSON_ONLY,
      ].sort(),
    );
  });

  test('slice C: dispatch keeps any verified caller and names slice C', () => {
    for (const name of SLICE_C_DISPATCH) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof STATION_CONTROL_TOOL_POLICY
      ] as StationControlToolPolicy;
      expect([name, policy.assurance, policy.tightenedBy]).toEqual([
        name,
        'any',
        ['C'],
      ]);
      expect(policy.toolClass).toBe('mutating');
    }
  });

  test('decision 4, slice D: a caller-less request is refused every entry, route-enforced and reads of nobody’s data included', () => {
    const entries = [
      ...TABLE,
      ...Object.entries(STATION_CONTROL_INFRASTRUCTURE_POLICY),
    ] as [string, StationControlToolPolicy][];
    // The control: the reads of nobody's data and the route-enforced entries
    // are exactly the ones a verified caller with no owner still reaches.
    const openToAnyVerified = entries.filter(
      ([, policy]) =>
        evaluateStationControlPolicy(policy, {
          caller: { assurance: 'bearer-exposed' },
        }) === undefined,
    );
    expect(openToAnyVerified.length).toBeGreaterThan(10);
    for (const [name, policy] of entries)
      expect([
        name,
        evaluateStationControlPolicy(policy, { caller: null })?.code,
      ]).toEqual([
        name,
        policy.personOnly === 'always'
          ? 'station_control_person_only'
          : 'station_control_caller_required',
      ]);
  });
});

describe('station-control authority table: no label nothing computes', () => {
  test('every self and project role is one the guard evaluates: an owner is required', () => {
    for (const [name, policy] of [
      ...TABLE,
      ...Object.entries(STATION_CONTROL_INFRASTRUCTURE_POLICY),
    ] as [string, StationControlToolPolicy][]) {
      if (policy.role !== 'self' && policy.role !== 'project') continue;
      if (policy.enforcedBy === 'route') continue;
      // A caller with no recorded owner acts for no one.
      expect([
        name,
        evaluateStationControlPolicy(policy, {
          caller: { assurance: 'bound' },
        })?.code,
      ]).toEqual([name, 'station_control_role_required']);
      if (policy.role === 'project')
        expect([name, policy.projectAction]).not.toEqual([name, undefined]);
    }
  });

  test('every remaining tightenedBy tag names an open slice; slice B names none', () => {
    for (const [name, policy] of [
      ...TABLE,
      ...Object.entries(STATION_CONTROL_INFRASTRUCTURE_POLICY),
    ] as [string, StationControlToolPolicy][])
      for (const slice of policy.tightenedBy ?? [])
        expect([name, ['C', 'D'].includes(slice)]).toEqual([name, true]);
  });

  test('every entry that owns a leaf shared with dispatch names slice C', () => {
    const dispatchLeaves = new Set(
      DISPATCH_ROUTES.map(
        (route) => `${route.method} ${route.path.replace(/:[A-Za-z]+/g, ':')}`,
      ),
    );
    const missing = TABLE.filter(([, policy]) =>
      policy.routes.some((route) =>
        dispatchLeaves.has(
          `${route.method} ${route.path.replace(/:[A-Za-z]+/g, ':')}`,
        ),
      ),
    )
      .filter(([, policy]) => !policy.tightenedBy?.includes('C'))
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  test('read-only entries are never person-only; only the operator-wide reads need more than any caller', () => {
    for (const [name, policy] of TABLE) {
      if (policy.toolClass !== 'read-only') continue;
      expect([name, policy.personOnly]).toEqual([name, 'never']);
      expect([name, policy.assurance]).toEqual([
        name,
        DECISION_2_OPERATOR_READS.includes(name) ? 'bound' : 'any',
      ]);
    }
  });

  test('every route is a rooted pattern with no wildcard', () => {
    for (const [name, policy] of TABLE)
      for (const route of policy.routes) {
        expect([name, route.path]).toEqual([
          name,
          expect.stringMatching(/^(\/(:[A-Za-z]+|[A-Za-z0-9._-]+))+$/),
        ]);
      }
  });

  test('every declared route resolves back to its own tool', () => {
    for (const [name, policy] of TABLE)
      for (const route of policy.routes) {
        const concrete = route.path.replace(/:[A-Za-z]+/g, 'x');
        expect([
          name,
          matchStationControlRoute(route.method, concrete)?.owners,
        ]).toEqual([name, expect.arrayContaining([name])]);
      }
  });
});

describe('station-control authority table: shared leaves', () => {
  // A route cannot tell which tool is calling, so a leaf reached by a
  // stricter and a looser tool is only as strict as the looser one. This is
  // the complete list of tool routes the server guard enforces more loosely
  // than the tool's own entry, each for the reason given. A new sharing turns
  // this red instead of silently weakening a tool.
  const DISPATCH_LEAVES = DISPATCH_ROUTES.map(
    (route) => `${route.method} ${route.path}`,
  );
  const EXPECTED_WEAKENED: Record<string, readonly string[]> = {
    // Its own respond leaf is strict; the rest is the dispatch plumbing it
    // shares (slice C). The respond COMMAND on /commands is held to a bound
    // operator by the leaf's own rule, not by this entry.
    respond_to_task_request: DISPATCH_LEAVES,
    // Slice B: its status poll, get_review_request, now needs a recorded
    // owner too, so it no longer loosens this entry. Slice C2a: the SSH list
    // and connect leaves are no longer dispatch leaves, so neither
    // `list_delegation_environments` nor `connect_ssh_environment` is
    // loosened any more.
  };

  test('the complete list of tool routes the guard enforces more loosely than the tool', () => {
    const weakened: Record<string, string[]> = {};
    for (const [name, policy] of TABLE) {
      for (const route of policy.routes) {
        const concrete = route.path.replace(/:[A-Za-z]+/g, 'x');
        const looser = contexts().some(
          (context) =>
            evaluateStationControlPolicy(policy, context) !== undefined &&
            authorizeStationControlRequest(route.method, concrete, context) ===
              undefined,
        );
        if (looser)
          weakened[name] = [
            ...(weakened[name] ?? []),
            `${route.method} ${route.path}`,
          ];
      }
    }
    expect(weakened).toEqual(EXPECTED_WEAKENED);
  });
});

describe('station-control authority: route matching and refusals', () => {
  test('the tool side names the same operator the server does', () => {
    expect(STATION_CONTROL_OPERATOR_PRINCIPAL_ID).toBe(
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
    // Without an injected predicate the default is that operator id.
    const decide = (id: string) =>
      authorizeStationControlRequest('PUT', '/config/app', {
        caller: {
          assurance: 'bound',
          principal: { id, elevationEligible: true },
        },
      })?.code;
    expect(decide(LOCAL_OPERATOR_PRINCIPAL_ID)).toBeUndefined();
    expect(decide('human:local:someone-else')).toBe(
      'station_control_role_required',
    );
  });

  test('HEAD is GET, the method is part of the leaf, and an unknown leaf is unmapped', () => {
    expect(matchStationControlRoute('HEAD', '/config/app')?.owners).toEqual([
      'get_config',
    ]);
    expect(matchStationControlRoute('PUT', '/config/app')?.owners).toEqual([
      'update_config',
    ]);
    expect(matchStationControlRoute('DELETE', '/config/app')).toBeUndefined();
    expect(
      authorizeStationControlRequest('POST', '/notifications', {
        caller: CALLERS['bound-operator'] ?? null,
        isOperatorPrincipal,
      })?.code,
    ).toBe('station_control_route_unmapped');
  });

  test('each refusal code for one operator mutation (update_config)', () => {
    const decide = (caller: StationControlPolicyCaller | null) =>
      authorizeStationControlRequest('PUT', '/config/app', {
        caller,
        isOperatorPrincipal,
      })?.code;
    expect(decide(null)).toBe('station_control_caller_required');
    expect(decide(CALLERS['bearer-operator'] ?? null)).toBe(
      'station_control_assurance_insufficient',
    );
    expect(decide(CALLERS['delegated-operator'] ?? null)).toBe(
      'station_control_assurance_insufficient',
    );
    expect(decide(CALLERS['bound-other-person'] ?? null)).toBe(
      'station_control_role_required',
    );
    expect(decide(CALLERS['bound-operator-inferred'] ?? null)).toBe(
      'station_control_role_required',
    );
    expect(decide(CALLERS['bound-operator'] ?? null)).toBeUndefined();
  });

  test('add_job with trustAllTools is a person’s step even for the bound operator; without it the operator may', () => {
    const decide = (body: unknown) =>
      authorizeStationControlRequest('POST', '/scheduler/jobs', {
        caller: CALLERS['bound-operator'] ?? null,
        isOperatorPrincipal,
        body,
      })?.code;
    expect(decide({ name: 'j', trustAllTools: true })).toBe(
      'station_control_person_only',
    );
    expect(decide({ name: 'j', trustAllTools: false })).toBeUndefined();
    expect(decide({ name: 'j' })).toBeUndefined();
  });

  test('a respondToRequest command needs the bound operator, whichever tool reaches /commands', () => {
    const decide = (caller: StationControlPolicyCaller | null, body: unknown) =>
      authorizeStationControlRequest('POST', '/api/orchestration/commands', {
        caller,
        isOperatorPrincipal,
        body,
      })?.code;
    for (const decision of ['accept', 'acceptForSession'])
      expect(
        decide(CALLERS['bearer-operator'] ?? null, {
          type: 'respondToRequest',
          decision,
        }),
      ).toBe('station_control_assurance_insufficient');
    expect(
      decide(CALLERS['bound-other-person'] ?? null, {
        type: 'respondToRequest',
      }),
    ).toBe('station_control_role_required');
    expect(decide(null, { type: 'respondToRequest' })).toBe(
      'station_control_caller_required',
    );
    expect(
      decide(CALLERS['bound-operator'] ?? null, { type: 'respondToRequest' }),
    ).toBeUndefined();
    for (const mode of ['auto', 'connection-default'])
      expect(
        decide(CALLERS['bearer-operator'] ?? null, {
          type: 'setApprovalMode',
          mode,
        }),
      ).toBe('station_control_assurance_insufficient');
    // Slice C3: the thread commands are held to the scope rule (below), so
    // an interrupt whose thread the guard could not read is refused.
    expect(
      decide(CALLERS['bearer-operator'] ?? null, {
        type: 'interruptTurn',
        threadId: 't',
      }),
    ).toBe('station_control_assurance_insufficient');
    // The dedicated respond leaf is the bound operator's too.
    expect(
      authorizeStationControlRequest(
        'POST',
        '/api/orchestration/delegations/t/respond',
        { caller: CALLERS['bearer-operator'] ?? null, isOperatorPrincipal },
      )?.code,
    ).toBe('station_control_assurance_insufficient');
  });

  test('an out-of-scope refusal carries its reason and copy an agent can act on', () => {
    // Pinned here, not read from the policy's own list.
    const reasons = [
      'other-project',
      'global-space',
      'project-from-global',
      'target-unavailable',
      'unreadable-caller',
      'host',
      'remote',
    ] as const;
    const bodies = reasons.map((reason) =>
      stationControlRefusalBody(stationControlOutOfScopeRefusal(reason)),
    );
    expect(bodies.map(({ code, reason }) => [code, reason])).toEqual(
      reasons.map((reason) => ['station_control_out_of_scope', reason]),
    );
    // One sentence per reason, each ending on what to do.
    expect(new Set(bodies.map(({ error }) => error)).size).toBe(reasons.length);
    for (const { error } of bodies) expect(error).toMatch(/person/);
    // Where the agent can stay in its own Project, the copy says how.
    for (const { reason, error } of bodies)
      if (reason === 'other-project' || reason === 'global-space')
        expect(error).toContain('omit projectSlug and projectPath');
    expect(bodies.find(({ reason }) => reason === 'host')?.error).toContain(
      'unconfined (host)',
    );
    // The old copy blamed the credential; a scope refusal does not.
    for (const { error } of bodies) expect(error).not.toMatch(/copied/);
  });

  test('slices C1 and C2a: one scope rule for steer, adopt and dispatch', () => {
    const OTHER = 'human:local:someone-else';
    const P = { kind: 'project', id: 'project-a' } as const;
    const Q = { kind: 'project', id: 'project-b' } as const;
    const GLOBAL = { kind: 'global' } as const;
    const UNREADABLE = { kind: 'unreadable' } as const;
    type Scope = typeof P | typeof Q | typeof GLOBAL | typeof UNREADABLE;
    const inP = (caller: StationControlPolicyCaller | null | undefined) =>
      ({
        ...caller!,
        localProjectId: 'project-a',
        projectIdSource: 'session-record',
      }) as StationControlPolicyCaller;
    const inGlobal = (caller: StationControlPolicyCaller | null | undefined) =>
      ({ ...caller! }) as StationControlPolicyCaller;
    const target = (
      ownerId: string | undefined,
      scope: Scope,
      extra: Partial<StationControlDispatchTarget> = {},
    ): StationControlDispatchTarget => ({
      ...(ownerId ? { ownerId } : {}),
      scope,
      host: false,
      remote: false,
      ...(scope.kind === 'project' ? { ownerHoldsAction: true } : {}),
      ...extra,
    });
    const decide = (
      caller: StationControlPolicyCaller | null,
      t: StationControlDispatchTarget | undefined,
    ) => {
      const refusal = stationControlScopeRefusal(
        caller,
        t,
        isOperatorPrincipal,
      );
      return refusal?.reason
        ? `${refusal.code}:${refusal.reason}`
        : refusal?.code;
    };
    const bearer = CALLERS['bearer-operator'];
    const delegated = CALLERS['delegated-operator'];
    const boundOther = CALLERS['bound-other-person'];
    const ASSURANCE = 'station_control_assurance_insufficient';
    const ROLE = 'station_control_role_required';
    // A scope refusal names why, so the agent can act on it.
    const OUT = (reason: string) => `station_control_out_of_scope:${reason}`;

    for (const caller of [bearer, delegated]) {
      // Project P: only P.
      expect(decide(inP(caller), target(OPERATOR, P))).toBeUndefined();
      expect(decide(inP(caller), target(OPERATOR, Q))).toBe(
        OUT('other-project'),
      );
      expect(decide(inP(caller), target(OPERATOR, GLOBAL))).toBe(
        OUT('global-space'),
      );
      // Global: only global.
      expect(
        decide(inGlobal(caller), target(OPERATOR, GLOBAL)),
      ).toBeUndefined();
      expect(decide(inGlobal(caller), target(OPERATOR, P))).toBe(
        OUT('project-from-global'),
      );
      // Unreadable on either side.
      // (An unreadable Project proves no action held there.)
      expect(
        decide(
          inP(caller),
          target(OPERATOR, UNREADABLE, { ownerHoldsAction: false }),
        ),
      ).toBe(OUT('target-unavailable'));
      expect(
        decide(
          {
            ...caller!,
            localProjectId: 'project-a',
            projectIdSource: 'slug-lookup',
          },
          target(OPERATOR, P),
        ),
      ).toBe(OUT('unreadable-caller'));
      expect(
        decide({ ...caller!, projectSlug: 'gone' }, target(OPERATOR, GLOBAL)),
      ).toBe(OUT('unreadable-caller'));
      // Host, remote, another owner, no owner, an unreadable target.
      expect(decide(inP(caller), target(OPERATOR, P, { host: true }))).toBe(
        OUT('host'),
      );
      expect(decide(inP(caller), target(OPERATOR, P, { remote: true }))).toBe(
        OUT('remote'),
      );
      // Another owner's, an ownerless or an unreadable thread says no more
      // than a thread that does not exist.
      expect(decide(inP(caller), target(OTHER, P))).toBe(ASSURANCE);
      expect(decide(inP(caller), target(undefined, P))).toBe(ASSURANCE);
      expect(decide(inP(caller), undefined)).toBe(ASSURANCE);
      // The owner lacks the action in P.
      expect(
        decide(inP(caller), target(OPERATOR, P, { ownerHoldsAction: false })),
      ).toBe(ROLE);
    }

    // A bound caller for another person: its own sessions anywhere local,
    // with the action; never remote, never another owner's.
    for (const scope of [P, Q, GLOBAL] as const)
      expect(decide(inP(boundOther), target(OTHER, scope))).toBeUndefined();
    expect(
      decide(inP(boundOther), target(OTHER, P, { host: true })),
    ).toBeUndefined();
    expect(decide(inP(boundOther), target(OTHER, P, { remote: true }))).toBe(
      ROLE,
    );
    expect(decide(inP(boundOther), target(OPERATOR, P))).toBe(ROLE);
    expect(
      decide(inP(boundOther), target(OTHER, P, { ownerHoldsAction: false })),
    ).toBe(ROLE);
    expect(
      decide(
        inP(boundOther),
        target(OTHER, UNREADABLE, { ownerHoldsAction: false }),
      ),
    ).toBe(OUT('target-unavailable'));
    // An inferred owner owns nothing.
    expect(
      decide(inP(CALLERS['bound-operator-inferred']), target(OPERATOR, P)),
    ).toBe(ROLE);

    // The bound operator keeps the operator's reach.
    const boundOperator = inP(CALLERS['bound-operator']);
    for (const t of [
      target(OTHER, Q, { host: true, remote: true, ownerHoldsAction: false }),
      undefined,
    ])
      expect(decide(boundOperator, t)).toBeUndefined();
    expect(decide(null, target(OPERATOR, P))).toBe(
      'station_control_caller_required',
    );

    // The thread commands on `/commands` apply the same rule (slices C1
    // and C3).
    for (const body of [
      { type: 'steerTurn', threadId: 't', input: 'go' },
      { type: 'adoptSession', sourceThreadId: 't' },
      { type: 'interruptTurn', threadId: 't' },
      { type: 'stopSession', threadId: 't' },
      { type: 'discardDraft', threadId: 't' },
    ]) {
      const command = (commandThread?: StationControlDispatchTarget) => {
        const refusal = authorizeStationControlRequest(
          'POST',
          '/api/orchestration/commands',
          {
            caller: inP(bearer),
            isOperatorPrincipal,
            body,
            ...(commandThread ? { commandThread } : {}),
          },
        );
        return refusal?.reason
          ? `${refusal.code}:${refusal.reason}`
          : refusal?.code;
      };
      expect(command(target(OPERATOR, P))).toBeUndefined();
      expect(command(target(OPERATOR, Q))).toBe(OUT('other-project'));
      expect(command(target(OPERATOR, P, { host: true }))).toBe(OUT('host'));
      expect(command()).toBe(ASSURANCE);
    }
  });

  test('a session’s scope: its session-record Project, global when it has none, unreadable otherwise', () => {
    expect(
      stationControlSessionScope({
        localProjectId: 'p',
        projectIdSource: 'session-record',
        projectSlug: 's',
      }),
    ).toEqual({ kind: 'project', id: 'p' });
    expect(stationControlSessionScope({})).toEqual({ kind: 'global' });
    for (const facts of [
      { localProjectId: 'p', projectIdSource: 'slug-lookup' as const },
      { projectSlug: 's' },
      { localProjectId: 'p' },
    ])
      expect(stationControlSessionScope(facts)).toEqual({ kind: 'unreadable' });
  });

  test('retargeting a granted job is a person’s step even for the bound operator', () => {
    const decide = (retargetsGrantedJob: boolean) =>
      authorizeStationControlRequest('PUT', '/scheduler/jobs/nightly', {
        caller: CALLERS['bound-operator'] ?? null,
        isOperatorPrincipal,
        body: { prompt: 'new' },
        retargetsGrantedJob,
      })?.code;
    expect(decide(true)).toBe('station_control_person_only');
    expect(decide(false)).toBeUndefined();
  });
});

// #3161: `declare_pull_request` and the Task close-out opt-in.
describe('station-control authority table: declare_pull_request and Task close-out', () => {
  const LEAF = '/api/orchestration/station-control/declare-pull-request';

  // Written out here, independently of the table.
  test('declare_pull_request: any verified caller with a recorded owner, mutating, never bounded-write, never person-only', () => {
    const policy = STATION_CONTROL_TOOL_POLICY.declare_pull_request;
    expect({
      assurance: policy.assurance,
      role: policy.role,
      toolClass: policy.toolClass,
      personOnly: policy.personOnly,
    }).toEqual({
      assurance: 'any',
      role: 'self',
      toolClass: 'mutating',
      personOnly: 'never',
    });
    // It writes a durable session record, so it keeps the mutating approval:
    // visual reply tools, notify_user, task_summary_update and task_record
    // (#4003) have their own bounded-write policies, and so does terminal_run
    // (#3994), which runs nothing until a person approves that one run.
    expect(
      TABLE.filter(([, entry]) => entry.toolClass === 'bounded-write').map(
        ([name]) => name,
      ),
    ).toEqual([
      'terminal_run',
      'task_summary_update',
      'task_record',
      'remember_project_note',
      'task_thread_reply',
      'task_thread_resolve',
      'html_render',
      'html_preview',
      'notify_user',
    ]);
  });

  test('declare_file answers the same rules on a leaf of its own', () => {
    const { routes, ...rules } = STATION_CONTROL_TOOL_POLICY.declare_file;
    const { routes: _, ...same } =
      STATION_CONTROL_TOOL_POLICY.declare_pull_request;
    expect(rules).toEqual(same);
    const path = '/api/orchestration/station-control/declare-file';
    expect(routes).toEqual([{ method: 'POST', path }]);
    expect(matchStationControlRoute('POST', path)?.owners).toEqual([
      'declare_file',
    ]);
  });

  test('declare_pull_request owns exactly its own leaf, and no other tool reaches it', () => {
    expect(STATION_CONTROL_TOOL_POLICY.declare_pull_request.routes).toEqual([
      { method: 'POST', path: LEAF },
    ]);
    const match = matchStationControlRoute('POST', LEAF);
    expect(match?.owners).toEqual(['declare_pull_request']);
    expect(match?.rules).toEqual([]);
    // It never widens the commands route: that leaf's owners do not include it.
    expect(
      matchStationControlRoute('POST', '/api/orchestration/commands')?.owners,
    ).not.toContain('declare_pull_request');
  });

  test('a caller with a recorded owner is admitted at any assurance; one without is refused', () => {
    for (const caller of [
      CALLERS['bound-operator'],
      CALLERS['bound-other-person'],
      CALLERS['delegated-operator'],
      CALLERS['bearer-operator'],
    ])
      expect(
        authorizeStationControlRequest('POST', LEAF, {
          caller,
          isOperatorPrincipal,
        }),
      ).toBeUndefined();
    expect(
      authorizeStationControlRequest('POST', LEAF, {
        caller: { assurance: 'bound' },
        isOperatorPrincipal,
      })?.code,
    ).toBe('station_control_role_required');
    expect(
      authorizeStationControlRequest('POST', LEAF, {
        caller: null,
        isOperatorPrincipal,
      })?.code,
    ).toBe('station_control_caller_required');
  });

  // #3391: agents need no Project run locations. `/api/projects/:slug`
  // would capture the leaf, so it is excluded by name and answered, for
  // every caller, with the unmapped refusal; the slug read itself stays.
  test('no tool reaches the run-locations read, though the Project detail read stays mapped', () => {
    const route = '/api/projects/run-locations';
    expect(matchStationControlRoute('GET', route)).toBeUndefined();
    expect(matchStationControlRoute('HEAD', route)).toBeUndefined();
    expect(matchStationControlRoute('GET', '/api/projects/acme')).toBeDefined();
    for (const [name, caller] of Object.entries(CALLERS))
      expect([
        name,
        authorizeStationControlRequest('GET', route, {
          caller,
          isOperatorPrincipal,
        })?.code,
      ]).toEqual([name, 'station_control_route_unmapped']);
  });

  // The opt-in is a person's. No tool names the route, so the guard answers
  // every internal request to it, whoever sent it, with the unmapped refusal.
  test('no tool reaches the route a person opts a Task in with', () => {
    const route = '/api/tasks/task-1/close-on-merge';
    expect(matchStationControlRoute('PUT', route)).toBeUndefined();
    for (const [name, caller] of Object.entries(CALLERS))
      expect([
        name,
        authorizeStationControlRequest('PUT', route, {
          caller,
          isOperatorPrincipal,
        })?.code,
      ]).toEqual([name, 'station_control_route_unmapped']);
    for (const [name, policy] of TABLE)
      expect([
        name,
        policy.routes.some((entry) => entry.path.includes('close-on-merge')),
      ]).toEqual([name, false]);
  });

  test.each([
    ['PATCH', '/api/tasks/t/status'],
    ['PATCH', '/api/tasks/t/title'],
    ['POST', '/api/tasks'],
    ['POST', '/api/tasks/t/dispatch'],
  ])('no tool reaches a Task write: %s %s', (method, path) => {
    expect(matchStationControlRoute(method, path)).toBeUndefined();
    for (const [name, caller] of Object.entries(CALLERS)) {
      expect(
        authorizeStationControlRequest(method, path, {
          caller,
          isOperatorPrincipal,
        })?.code,
        name,
      ).toBe('station_control_route_unmapped');
    }
  });

  test('no tool reaches the route a person reopens a Task on the Overview with (#5064)', () => {
    const route = '/api/tasks/task-1/overview-reopen';
    expect(matchStationControlRoute('POST', route)).toBeUndefined();
    for (const [name, caller] of Object.entries(CALLERS))
      expect([
        name,
        authorizeStationControlRequest('POST', route, {
          caller,
          isOperatorPrincipal,
        })?.code,
      ]).toEqual([name, 'station_control_route_unmapped']);
    for (const [name, policy] of TABLE)
      expect([
        name,
        policy.routes.some((entry) => entry.path.includes('overview-reopen')),
      ]).toEqual([name, false]);
  });
});

// #3413 part B: the work-claim tools. Written out here, independently of the
// table: a Session's own declaration, any assurance with a recorded owner,
// mutating (a durable record), each on its own leaf.
describe('station-control authority table: work claims (#3413 B)', () => {
  const LEAVES = {
    claim_work: { method: 'POST', path: '/api/orchestration/work-claims' },
    renew_claim: {
      method: 'POST',
      path: '/api/orchestration/work-claims/:claimId/renew',
    },
    release_claim: {
      method: 'POST',
      path: '/api/orchestration/work-claims/:claimId/release',
    },
  } as const;

  test('each is self-role, any assurance, mutating, never person-only, and owns exactly its own leaf', () => {
    for (const [name, leaf] of Object.entries(LEAVES)) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof LEAVES
      ] as StationControlToolPolicy;
      expect([
        name,
        policy.assurance,
        policy.role,
        policy.toolClass,
        policy.personOnly,
        policy.routes,
      ]).toEqual([name, 'any', 'self', 'mutating', 'never', [leaf]]);
      const concrete = leaf.path.replace(':claimId', 'claim_abc');
      expect([
        name,
        matchStationControlRoute('POST', concrete)?.owners,
      ]).toEqual([name, [name]]);
    }
  });

  test('a caller with a recorded owner reaches each leaf at every assurance; one without, or none, is refused', () => {
    for (const leaf of Object.values(LEAVES)) {
      const path = leaf.path.replace(':claimId', 'claim_abc');
      for (const caller of [
        CALLERS['bound-operator'],
        CALLERS['bound-other-person'],
        CALLERS['delegated-operator'],
        CALLERS['bearer-operator'],
      ])
        expect(
          authorizeStationControlRequest('POST', path, {
            caller,
            isOperatorPrincipal,
          }),
        ).toBeUndefined();
      expect(
        authorizeStationControlRequest('POST', path, {
          caller: { assurance: 'bound' },
          isOperatorPrincipal,
        })?.code,
      ).toBe('station_control_role_required');
      expect(
        authorizeStationControlRequest('POST', path, {
          caller: null,
          isOperatorPrincipal,
        })?.code,
      ).toBe('station_control_caller_required');
    }
  });
  test('no tool reaches the UI read of claims', () => {
    const route = '/api/orchestration/work-claims';
    expect(matchStationControlRoute('GET', route)).toBeUndefined();
    for (const [name, caller] of Object.entries(CALLERS))
      expect([
        name,
        authorizeStationControlRequest('GET', route, {
          caller,
          isOperatorPrincipal,
        })?.code,
      ]).toEqual([name, 'station_control_route_unmapped']);
  });
});

// `fork_conversation`: written out here, independently of the table. It
// writes a new conversation (mutating) where a Session could start, so a
// Project `execute` action; the route decides the scope itself.
describe('station-control authority table: fork_conversation', () => {
  const LEAF = {
    method: 'POST',
    path: '/agents/:slug/conversations/:conversationId/fork',
  } as const;

  test('is project-role execute, any assurance, mutating, never person-only, and owns exactly its own leaf', () => {
    const policy = STATION_CONTROL_TOOL_POLICY.fork_conversation;
    expect([
      policy.assurance,
      policy.role,
      policy.projectAction,
      policy.toolClass,
      policy.personOnly,
      policy.routes,
    ]).toEqual(['any', 'project', 'execute', 'mutating', 'never', [LEAF]]);
    expect(
      matchStationControlRoute('POST', '/agents/terra/conversations/c-1/fork')
        ?.owners,
    ).toEqual(['fork_conversation']);
  });

  test('a caller with a recorded owner reaches the leaf; one without, or none, is refused', () => {
    const path = '/agents/terra/conversations/c-1/fork';
    for (const caller of [
      CALLERS['bound-operator'],
      CALLERS['bound-other-person'],
      CALLERS['delegated-operator'],
      CALLERS['bearer-operator'],
    ])
      expect(
        authorizeStationControlRequest('POST', path, {
          caller,
          isOperatorPrincipal,
        }),
      ).toBeUndefined();
    expect(
      authorizeStationControlRequest('POST', path, {
        caller: { assurance: 'bound' },
        isOperatorPrincipal,
      })?.code,
    ).toBe('station_control_role_required');
    expect(
      authorizeStationControlRequest('POST', path, {
        caller: null,
        isOperatorPrincipal,
      })?.code,
    ).toBe('station_control_caller_required');
  });
});

/**
 * `automation-target-stays-in-own-conversation`: an automation's runs send a
 * turn into its target conversation, so an agent's job may name only its own
 * one, on create and on update, whoever asks.
 */
describe('automation targets stay in the caller’s own conversation', () => {
  const caller: StationControlPolicyCaller = {
    assurance: 'bound',
    principal: { id: OPERATOR, elevationEligible: true },
    sessionId: 'session-a',
    conversationId: 'conversation-a',
  };
  const decide = (
    method: 'POST' | 'PUT',
    automationTargetConversationId: string | null | undefined,
  ) =>
    authorizeStationControlRequest(
      method,
      method === 'POST' ? '/scheduler/jobs' : '/scheduler/jobs/digest',
      {
        caller,
        isOperatorPrincipal: (id) => id === OPERATOR,
        // The edit changes no granted job's work: only the target rule decides.
        retargetsGrantedJob: false,
        automationTargetConversationId,
      },
    );

  test.each(['POST', 'PUT'] as const)(
    '%s: its own conversation, or none, is admitted',
    (method) => {
      expect(decide(method, 'conversation-a')).toBeUndefined();
      expect(decide(method, undefined)).toBeUndefined();
    },
  );

  test.each(['POST', 'PUT'] as const)(
    '%s: another conversation, or a dedicated one, is out of scope',
    (method) => {
      for (const named of ['conversation-b', null])
        expect(decide(method, named)).toMatchObject({
          code: 'station_control_out_of_scope',
          reason: 'other-conversation',
        });
    },
  );
});

test('device_capture_to_task keeps the bound Project edit DEVICE_AGENT policy', () => {
  expect(STATION_CONTROL_TOOL_POLICY.device_capture_to_task).toMatchObject({
    assurance: 'bound',
    role: 'project',
    projectAction: 'edit',
    toolClass: 'mutating',
    enforcedBy: 'route',
  });
});

describe('#4769: the tools a restricted session keeps', () => {
  /**
   * Every tool withheld from a session whose network Station restricts,
   * pinned here so that a tool added to the table must be classified: kept
   * (`RESTRICTED_NETWORK_STATION_CONTROL_TOOLS`) or listed below.
   */
  const WITHHELD = [
    'list_engine_setup',
    'open_engine_setup',
    'device_list',
    'device_open',
    'device_screenshot',
    'device_capture_to_task',
    'device_logs',
    'device_record_to_task',
    'device_install_app',
    'device_launch_app',
    'device_terminate_app',
    'device_open_url',
    'device_snapshot',
    'device_input',
    'device_close',
    'computer_request_access',
    'computer_status',
    'computer_screenshot',
    'computer_act',
    'html_render',
    'html_preview',
    'create_agent',
    'update_agent',
    'delete_agent',
    'fork_conversation',
    'install_skill',
    'uninstall_skill',
    'update_skill',
    'run_independent_review',
    'list_automation_sources',
    'list_automation_rules',
    'list_automation_deliveries',
    'list_automation_episodes',
    'add_job',
    'update_job',
    'run_job',
    'enable_job',
    'disable_job',
    'delete_job',
    'send_message',
    'list_delegation_environments',
    'list_delegation_targets',
    'list_delegated_tasks',
    'delegate_task',
    'get_task',
    'get_task_events',
    'continue_task',
    'respond_to_task_request',
    'interrupt_task',
    'send_to_session',
    'watch_pull_request',
    'watch_pull_request_status',
    'watch_workflow_run',
    'cancel_coordination_subscription',
    'interrupt_session',
    'create_ssh_environment',
    'get_ssh_environment',
    'connect_ssh_environment',
    'disconnect_ssh_environment',
    'remove_ssh_environment',
    'update_config',
    'reindex_knowledge',
    'migrate_knowledge',
    'create_integration',
    'delete_integration',
    'install_registry_integration',
    'create_provider',
    'install_plugin',
    'update_plugin',
    'remove_plugin',
    'write_pull_request_guides',
  ];

  test('every station-control tool is kept or withheld, never neither or both', () => {
    for (const name of Object.keys(STATION_CONTROL_TOOL_POLICY)) {
      const kept = RESTRICTED_NETWORK_STATION_CONTROL_TOOLS.has(name);
      const withheld = WITHHELD.includes(name);
      expect(kept !== withheld, name).toBe(true);
    }
    for (const name of WITHHELD)
      expect(Object.hasOwn(STATION_CONTROL_TOOL_POLICY, name), name).toBe(true);
  });

  test('the served list follows an Agent selection, and a withheld route is the device, preview or settings route', () => {
    expect(
      restrictedNetworkStationControlTools([
        'task_record',
        'request_device_agent_access',
        'device_open',
      ]),
    ).toEqual(['task_record', 'request_device_agent_access']);
    expect(
      restrictedNetworkRouteWithheld(
        'POST',
        '/api/device-agent/request-access',
      ),
    ).toBe(false);
    expect(restrictedNetworkStationControlTools()).not.toContain('device_open');
    expect(
      restrictedNetworkRouteWithheld('POST', '/api/device-agent/open'),
    ).toBe(true);
    expect(restrictedNetworkRouteWithheld('PUT', '/config/app')).toBe(true);
    expect(restrictedNetworkRouteWithheld('GET', '/agents')).toBe(false);
    // A route no tool owns is left to the other rules.
    expect(restrictedNetworkRouteWithheld('GET', '/no/such/route')).toBe(false);
  });
});

describe('the own-Task grant list (#4511)', () => {
  const OWN_TASK_TOOLS = [
    'get_task_brief',
    'task_record',
    'task_summary_update',
    'task_thread_list',
    'task_thread_reply',
  ];
  const widening =
    'Adding a tool to the own-Task grant widens what an unattended automation ' +
    "Session may do in a person's turn; it needs an owner decision. Update " +
    'this list only with that decision.';

  test('exactly these tools are marked ownTask, and each route serves only its tool', () => {
    const marked = TABLE.filter(([, policy]) => policy.ownTask === true)
      .map(([name]) => name)
      .sort();
    expect(marked, widening).toEqual(OWN_TASK_TOOLS);
    for (const name of marked) {
      const policy = STATION_CONTROL_TOOL_POLICY[
        name as keyof typeof STATION_CONTROL_TOOL_POLICY
      ] as StationControlToolPolicy;
      expect(policy.routes.length, name).toBeGreaterThan(0);
      for (const route of policy.routes) {
        const match = matchStationControlRoute(route.method, route.path);
        expect(
          match?.owners,
          `${name}: ${route.method} ${route.path} is served by another tool. ${widening}`,
        ).toEqual([name]);
      }
    }
  });
});

describe('RD-1: an operator tool refused for a turn sent from a narrowed device says why', () => {
  const operatorTool = Object.values(STATION_CONTROL_TOOL_POLICY).find(
    (policy) =>
      policy.role === 'operator' &&
      !('enforcedBy' in policy && policy.enforcedBy === 'route'),
  )!;
  test('the operator’s own session, narrowed: refused, with the reason and the way back', () => {
    const refusal = evaluateStationControlPolicy(operatorTool, {
      caller: {
        assurance: 'bound',
        principal: { id: OPERATOR, elevationEligible: false, narrowed: true },
      },
    });
    expect(refusal?.code).toBe('station_control_role_required');
    expect(refusal?.message).toContain(
      'This turn was sent from a device paired with limited access',
    );
  });
  test('control: another person’s session keeps the ordinary refusal; the operator’s full turn passes', () => {
    expect(
      evaluateStationControlPolicy(operatorTool, {
        caller: {
          assurance: 'bound',
          principal: {
            id: 'human:local:someone-else',
            elevationEligible: true,
          },
        },
      })?.message,
    ).not.toContain('limited access');
    expect(
      evaluateStationControlPolicy(operatorTool, {
        caller: {
          assurance: 'bound',
          principal: { id: OPERATOR, elevationEligible: true },
        },
      }),
    ).toBeUndefined();
  });
});
