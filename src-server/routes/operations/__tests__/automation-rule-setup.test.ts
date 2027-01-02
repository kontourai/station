/**
 * Who sets up an Automation rule: only this Station's owner, in person. A run a
 * rule starts is the owner's for that reason alone, without a maker on record
 * (`internal-starts.test.ts`). If somebody else may ever set one up, record who
 * did, and let its runs be theirs.
 *
 * The production proof decides over the principal the auth boundary binds, as
 * in `automation-answer-ingress.test.ts`.
 */
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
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

type Principal = RuntimeAuthenticatedRequestPrincipal;
const COMPUTER: Principal = {
  kind: 'credential',
  credential: 'operator-credential',
  authority: 'operator-credential',
  source: 'bearer',
};
const phone = (credential: string, standing?: 'owner-device'): Principal => ({
  kind: 'credential',
  credential,
  authority: 'device-credential',
  deviceId: credential,
  deviceKind: 'device',
  source: 'bearer',
  pairingSource: 'pairing-code',
  ...(standing ? { standing } : {}),
});

/** Everything that sets a rule or its source up, changes it or switches it on. */
const CHANGES: readonly [method: string, path: string][] = [
  ['POST', '/sources'],
  ['PUT', '/sources/s-1/enable'],
  ['POST', '/rules'],
  ['PUT', '/rules/r-1'],
  ['PUT', '/rules/r-1/enable'],
];

function surface(principal: Principal) {
  const touched = vi.fn();
  const store = new Proxy(
    {},
    {
      get: (_target, method) => () => {
        touched(method);
        throw new Error('The store was reached');
      },
    },
  );
  const app = new Hono();
  app.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, principal);
    bindRuntimeLocalOperator(c.req.raw);
    await next();
  });
  app.route(
    '/automations',
    createAutomationRoutes(
      {
        preview: { select: (branches) => branches.enabled() },
        listDeliveries: () => [],
        listPolls: () => [],
        store: store as never,
        operator: automationOperatorProof({
          hosted: () => false,
          principalCurrent: () => true,
          membershipOperator: async () => undefined,
          operatorId: () => 'human:local:operator',
        }),
      },
      { warn: vi.fn() } as never,
    ),
  );
  const change = async (
    method: string,
    path: string,
    headers: Record<string, string> = {},
  ) => {
    const response = await app.request(`/automations${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: '{}',
    });
    return {
      status: response.status,
      code: ((await response.json()) as { code?: string }).code,
    };
  };
  return { change, touched };
}

describe('who sets up an Automation rule', () => {
  test.each([
    ['the owner at the computer', COMPUTER],
    [
      'the owner’s phone with full owner standing, which carries no login',
      phone('owner-phone', 'owner-device'),
    ],
  ])('%s passes the check', async (_label, principal) => {
    const s = surface(principal);
    for (const [method, path] of CHANGES) {
      const answer = await s.change(method, path);
      // What the empty body lacks is said after the check.
      expect(answer.code, `${method} ${path}`).not.toBe('operator_required');
      expect(answer.status, `${method} ${path}`).not.toBe(403);
    }
  });

  test.each([
    ['a phone of the owner’s with less access', phone('narrow-phone'), {}],
    ['another person’s device', phone('guest-phone'), {}],
    [
      'an agent, with the owner’s credential',
      COMPUTER,
      { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
    ],
    [
      'an agent, from the owner’s phone',
      phone('owner-phone', 'owner-device'),
      { [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL },
    ],
  ])('%s sets nothing up', async (_label, principal, headers) => {
    const s = surface(principal);
    for (const [method, path] of CHANGES)
      expect(
        await s.change(method, path, headers),
        `${method} ${path}`,
      ).toEqual({ status: 403, code: 'operator_required' });
    expect(s.touched).not.toHaveBeenCalled();
  });
});
