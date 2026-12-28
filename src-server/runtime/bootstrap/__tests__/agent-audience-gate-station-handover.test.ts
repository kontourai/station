import { STATION_CALLER_HEADER } from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { stationMayCall } from '../../../security/station-connection-calls.js';
import {
  type AgentAudienceGateDeps,
  installAgentAudienceGate,
  isAgentAudienceSurface,
} from '../agent-audience-gate.js';
import {
  headerMayNameStation,
  stationConnectionGate,
  stationGateAdmittedDelegation,
} from '../station-connection-gate.js';

/**
 * Another Station's calls are decided by the Station gate, which lets
 * through only what Stations really make (`station-connection-calls.ts`).
 * The Agent gate after it passes exactly what that gate admitted, read from
 * the gate's own record on the request, and decides everything else as for
 * anybody: a reordering, or a call that only says it is a Station's, gets
 * the Agent gate's own refusal.
 */
const STATION_CREDENTIAL = 'test-only-station-delegation-credential';
const PHONE_CREDENTIAL = 'test-only-phone-credential';
/** An older Station connected as one of the owner's devices, full access. */
const OLD_STATION_CREDENTIAL = 'test-only-old-station-credential';
const SCOPE = 'orchestration:read orchestration:operate';
const DEVICES: Record<string, { id: string; kind: string; scope: string }> = {
  [STATION_CREDENTIAL]: { id: 'station-b', kind: 'delegation', scope: SCOPE },
  [PHONE_CREDENTIAL]: { id: 'phone', kind: 'device', scope: SCOPE },
  [OLD_STATION_CREDENTIAL]: {
    id: 'old-station',
    kind: 'device',
    scope: `${SCOPE} terminal:operate`,
  },
};

function harness(options: { stationGate: boolean }) {
  const reached = vi.fn();
  const app = new Hono();
  app.use('*', async (c, next) => {
    const credential = c.req.header('authorization')?.slice('Bearer '.length);
    if (credential)
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential,
        authority: 'device-credential',
        deviceId: DEVICES[credential]?.id,
        source: 'bearer',
        // Owner standing, as full access on an owner's device gives it.
        ...(credential === OLD_STATION_CREDENTIAL
          ? { standing: 'owner-device' as const }
          : {}),
      } as RuntimeAuthenticatedRequestPrincipal);
    await next();
  });
  if (options.stationGate)
    app.use(
      '*',
      stationConnectionGate({
        identifyDevice: (credential) => DEVICES[credential] ?? null,
        // As the runtime composes it; no account is signed in here.
        mayNameItself: (request) =>
          headerMayNameStation(request, {
            identifyDevice: (credential) => DEVICES[credential] ?? null,
            accountSignedIn: () => false,
          }),
      }),
    );
  const deps: AgentAudienceGateDeps = {
    // Neither a Station nor this phone is anybody the Agent gate admits.
    caller: async () => ({ kind: 'none' }),
    listAgents: async () => [],
    holdReason: () => undefined,
    isConnectedStation: stationGateAdmittedDelegation,
  };
  installAgentAudienceGate(app as never, deps);
  app.all('*', (c) => {
    reached(`${c.req.method} ${c.req.path}`);
    return c.json({ success: true });
  });
  const ask = (
    method: string,
    path: string,
    credential: string,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        ...headers,
      },
      ...(method === 'GET'
        ? {}
        : {
            body: JSON.stringify({
              target: { environment: { kind: 'current' }, agent: 'concierge' },
              input: 'hello',
              message: 'hello',
            }),
          }),
    });
  return { ask, reached };
}

/** Agent addresses main's Station list names, one concrete address each. */
const STATION_AGENT_CALLS: readonly [string, string][] = [
  ['GET', '/api/agents'],
  ['GET', '/api/agents/concierge'],
  ['POST', '/api/orchestration/chat'],
  ['POST', '/api/orchestration/chat/background'],
  ['POST', '/api/orchestration/chat/delegated'],
  ['POST', '/api/orchestration/chat/conversation-1/continue'],
  ['POST', '/agents/concierge/conversation-imports'],
  ['POST', '/api/orchestration/delegations'],
  ['POST', '/api/orchestration/delegations/task-1/continue'],
];

describe('another Station reaches what the Station gate admitted, and nothing beyond it', () => {
  test('every Agent address on main’s Station list reaches its route for a connected Station', async () => {
    const h = harness({ stationGate: true });
    for (const [method, path] of STATION_AGENT_CALLS) {
      // The sample really is an Agent address on main's list.
      expect([
        method,
        path,
        isAgentAudienceSurface(method, path),
        stationMayCall({
          method,
          path,
          query: new URLSearchParams(),
          scope: SCOPE,
        }),
      ]).toEqual([method, path, true, true]);
      const answer = await h.ask(method, path, STATION_CREDENTIAL);
      expect([method, path, answer.status]).toEqual([method, path, 200]);
    }
    expect(h.reached).toHaveBeenCalledTimes(STATION_AGENT_CALLS.length);
  });

  test('an Agent address not on the list stays closed to a connected Station', async () => {
    const h = harness({ stationGate: true });
    const path = '/agents/concierge/invoke';
    expect(
      stationMayCall({
        method: 'POST',
        path,
        query: new URLSearchParams(),
        scope: SCOPE,
      }),
    ).toBe(false);
    expect((await h.ask('POST', path, STATION_CREDENTIAL)).status).toBe(403);
    expect(h.reached).not.toHaveBeenCalled();
  });

  test('without the Station gate before it, the Agent gate refuses a Station as anybody', async () => {
    const h = harness({ stationGate: false });
    for (const [method, path] of STATION_AGENT_CALLS) {
      const answer = await h.ask(method, path, STATION_CREDENTIAL);
      // The Agent gate answers itself (the list it shows nobody is empty);
      // no route behind it is reached.
      if (path === '/api/agents')
        expect(await answer.json()).toEqual({ success: true, data: [] });
      else
        expect([method, path, answer.status]).not.toEqual([method, path, 200]);
    }
    expect(h.reached).not.toHaveBeenCalled();
  });

  // An older Station connected with an ordinary invitation and full access
  // names itself: it is that Station for every gate after the Station gate,
  // as a stored connection is, and reaches the same Agent addresses.
  test('an older Station connected as an owner’s device with full access reaches the Agent addresses when it names itself', async () => {
    const h = harness({ stationGate: true });
    for (const [method, path] of STATION_AGENT_CALLS) {
      const answer = await h.ask(method, path, OLD_STATION_CREDENTIAL, {
        [STATION_CALLER_HEADER]: 'station',
      });
      expect([method, path, answer.status]).toEqual([method, path, 200]);
    }
    expect(h.reached).toHaveBeenCalledTimes(STATION_AGENT_CALLS.length);
    // Not past the list, as for any Station.
    expect(
      (
        await h.ask(
          'POST',
          '/agents/concierge/invoke',
          OLD_STATION_CREDENTIAL,
          {
            [STATION_CALLER_HEADER]: 'station',
          },
        )
      ).status,
    ).toBe(403);
  });

  test('a device that only calls itself a Station gets the Agent gate’s own answer', async () => {
    const h = harness({ stationGate: true });
    const answer = await h.ask(
      'POST',
      '/api/orchestration/delegations',
      PHONE_CREDENTIAL,
      { [STATION_CALLER_HEADER]: 'station' },
    );
    expect(answer.status).not.toBe(200);
    expect(h.reached).not.toHaveBeenCalled();
  });
});
