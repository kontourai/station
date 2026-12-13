/**
 * Who may answer a stepped automation's question (#5869), decided by the
 * production operator proof (`automationOperatorProof`, the one the runtime
 * composes for every `/automations` mutation) over the request's real
 * authenticated principal. Nothing here injects "is the operator": each
 * request carries the principal the auth boundary would have bound, and the
 * production classifiers read it.
 *
 * The recording runtime stands behind the route so each case can say
 * whether an answer reached it.
 */
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  bindRuntimeLocalOperator,
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import { automationOperatorProof } from '../automation-operator-proof.js';
import { createAutomationRoutes } from '../automations.js';

const RUN = 'a'.repeat(64);
const WAIT = 'b'.repeat(32);

const OPERATOR_CREDENTIAL: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator-credential',
  authority: 'operator-credential',
  source: 'bearer',
};
/** A person's paired device: not the operator's own, whatever it may read. */
const PAIRED_DEVICE: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'paired-device',
  authority: 'device-credential',
  deviceId: 'device-1',
  deviceKind: 'device',
  source: 'bearer',
  pairingSource: 'pairing-code',
};
/** Another Station's delegation grant. */
const DELEGATION_DEVICE: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'peer-grant',
  authority: 'device-credential',
  deviceId: 'peer-1',
  deviceKind: 'delegation',
  source: 'bearer',
};
/** The desktop app's local grant: minted by proving possession of the home. */
const LOCAL_GRANT: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'local-grant',
  authority: 'device-credential',
  deviceId: 'desktop-app',
  deviceKind: 'device',
  source: 'bearer',
  locality: 'home-possession',
  mintKind: 'local-grant',
};
/** Station's per-boot internal token: what a Session's own tools hold. */
const SESSION_TOKEN: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'internal',
  credential: 'per-boot-internal-token',
  authority: undefined,
  source: 'bearer',
  locality: 'home-possession',
};

function surface(
  options: {
    principal?: RuntimeAuthenticatedRequestPrincipal;
    hosted?: boolean;
    principalCurrent?: boolean;
    membershipRefuses?: boolean;
  } = {},
) {
  const answers: unknown[] = [];
  const app = new Hono();
  app.use('*', async (c, next) => {
    // As the auth boundary does: stamp the principal, then bind whether it
    // proves possession of this Station's home.
    if (options.principal) {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, options.principal);
      bindRuntimeLocalOperator(c.req.raw);
    }
    await next();
  });
  app.route(
    '/automations',
    createAutomationRoutes(
      {
        preview: { select: (branches) => branches.enabled() },
        listDeliveries: () => [],
        listPolls: () => [],
        stepsPreview: { select: (branches) => branches.enabled() },
        answerStep: async (input) => {
          answers.push(input);
          return {
            kind: 'answered',
            result: {
              runId: input.intentId,
              waitId: input.waitId,
              stepIndex: 0,
              choiceId: input.choiceId,
              next: 'continue',
            },
          };
        },
        operator: automationOperatorProof({
          hosted: () => options.hosted === true,
          principalCurrent: () => options.principalCurrent !== false,
          membershipOperator: async () => {
            if (options.membershipRefuses) throw new Error('forbidden');
          },
          operatorId: () => 'operator-1',
        }),
      },
      { warn: vi.fn() } as never,
    ),
  );
  const answer = (headers: Record<string, string> = {}) =>
    app.request(`/automations/runs/${RUN}/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ waitId: WAIT, choiceId: 'yes' }),
    });
  return { answers, answer };
}

afterEach(() => vi.restoreAllMocks());

describe('who may answer a stepped automation’s question', () => {
  test.each([
    ['the operator’s credential', OPERATOR_CREDENTIAL],
    ['the desktop app’s local grant', LOCAL_GRANT],
  ] as const)(
    'the operator in person (%s): the answer is recorded as theirs',
    async (_name, principal) => {
      const s = surface({ principal });
      const response = await s.answer();
      expect(response.status, await response.clone().text()).toBe(200);
      expect(s.answers).toEqual([
        {
          intentId: RUN,
          waitId: WAIT,
          choiceId: 'yes',
          principalId: 'operator-1',
        },
      ]);
    },
  );

  test.each([
    [
      'a paired device that is not the operator’s own',
      { principal: PAIRED_DEVICE },
      {},
    ],
    [
      'another Station’s delegation grant',
      { principal: DELEGATION_DEVICE },
      {},
    ],
    [
      'an agent’s tool call carrying the operator’s credential',
      { principal: OPERATOR_CREDENTIAL },
      { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
    ],
    [
      'a Session’s own Station token, which proves home-possession',
      { principal: SESSION_TOKEN },
      {},
    ],
    [
      'the desktop app’s local grant used from an agent’s tool call',
      { principal: LOCAL_GRANT },
      { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
    ],
    ['a request no auth boundary saw', {}, {}],
    [
      'the operator’s credential after it stopped being current',
      { principal: OPERATOR_CREDENTIAL, principalCurrent: false },
      {},
    ],
    [
      'the operator’s credential on a hosted deployment',
      { principal: OPERATOR_CREDENTIAL, hosted: true },
      {},
    ],
    [
      'the operator’s credential the membership authority refuses',
      { principal: OPERATOR_CREDENTIAL, membershipRefuses: true },
      {},
    ],
  ] as const)(
    '%s is refused with operator_required and nothing reaches the run',
    async (_name, options, headers) => {
      const s = surface(options);
      const response = await s.answer(headers);
      expect(response.status, await response.clone().text()).toBe(403);
      expect(await response.json()).toEqual({
        success: false,
        error: 'Changing Automations needs the operator, in person.',
        code: 'operator_required',
      });
      expect(s.answers).toEqual([]);
    },
  );
});
