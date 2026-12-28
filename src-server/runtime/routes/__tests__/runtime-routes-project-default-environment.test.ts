/**
 * #480/#1964 placement: the production `projectDefaultEnvironment`
 * composition must preserve a saved Project default verbatim — a paired-peer
 * id AND a dangling id — and never substitute `current`. The old SSH-only
 * existence check silently turned both into local execution for callers
 * using this callback. The canonical target resolver downstream validates
 * the saved ref (or raises a named unavailable outcome); it never executes
 * locally for a saved intent.
 *
 * Proof structure:
 * - composition: POST /chat through the REAL production callback built by
 *   `createProjectDefaultEnvironmentCallback` (the exact factory the route
 *   wiring uses) — a saved peer/dangling default must reach the executor
 *   unchanged, never as `current`;
 * - factory: the same callback, called directly, maps a missing or
 *   non-saved default to `current`;
 * - canonical resolver: the REAL `executeExecutionTargetMessage` with a
 *   dangling saved default rejects with the named unavailable outcome and
 *   the local provider surface sees ZERO invocations.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { EnvironmentRef } from '@kontourai/station-contracts/execution-target';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { createRemoteStationForwarder } from '../../../services/remote-stations/remote-station-forwarder.js';
import { executeExecutionTargetMessage } from '../../../tools/station-control-delegation.js';
import { createProjectDefaultEnvironmentCallback } from '../runtime-routes.js';

const ROUTE_TEST_USER_ID = 'placement-default-route-test-user';
const CONTROL_API_BASE = 'http://placement-default.test';

function stubProjectService(defaultEnvironment?: EnvironmentRef) {
  return {
    getProject: (slug: string) => {
      expect(slug).toBe('station');
      return { slug, defaultEnvironment };
    },
  };
}

describe('POST /chat with the production default-environment callback', () => {
  test.each([
    ['a saved peer default', 'env-peer-b'],
    ['a dangling saved default', 'env-deleted'],
  ])(
    '%s reaches the executor unchanged, never as current',
    async (_label, id) => {
      const executeForegroundMessage = vi.fn().mockResolvedValue({
        conversationId: `conversation:placement-${id}`,
        sessionId: `session:placement-${id}`,
        providerTurnId: `provider-turn-placement-${id}`,
        target: { kind: 'agent', id: 'codex' },
      });
      const app = createOrchestrationRoutes(
        // Continuing a chat asks whose parts it has and whether the caller
        // reads it; this chat is the caller's own and unread here.
        {
          ownerWritesInSomebodyElses: () => false,
          hasReadableSession: async () => false,
        } as any,
        {
          getUserId: () => ROUTE_TEST_USER_ID,
          eventBus: new EventBus(),
          logger: { debug: vi.fn() },
          executeForegroundMessage,
          // The REAL production callback via the factory the route wiring uses —
          // not a hand-written arrow. Reintroducing `current` substitution in
          // runtime-routes fails this composition.
          projectDefaultEnvironment: createProjectDefaultEnvironmentCallback(
            stubProjectService({ kind: 'saved', id } as EnvironmentRef),
          ),
        },
      );

      const response = await app.request('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientTurnId: 'fixture-turn-key',
          conversationId: 'existing-projection-conversation',
          message: 'Use the saved default',
          target: {
            agent: 'codex',
            workspace: { kind: 'project', projectSlug: 'station' },
          },
        }),
      });

      expect(response.status).toBe(200);
      expect(executeForegroundMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          target: expect.objectContaining({
            environment: { kind: 'saved', id },
          }),
        }),
      );
    },
  );
});

describe('createProjectDefaultEnvironmentCallback', () => {
  test('maps a missing or non-saved default to current', () => {
    expect(
      createProjectDefaultEnvironmentCallback(stubProjectService())('station'),
    ).toEqual({ kind: 'current' });
    expect(
      createProjectDefaultEnvironmentCallback(
        stubProjectService({ kind: 'current' }),
      )('station'),
    ).toEqual({ kind: 'current' });
  });
});

describe('canonical target resolver with a dangling saved default', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const ambientApiBase = process.env.STATION_API_BASE;
  const touchedProviders: string[] = [];

  function json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  beforeEach(() => {
    process.env.STATION_API_BASE = CONTROL_API_BASE;
    touchedProviders.splice(0);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === `${CONTROL_API_BASE}/.well-known/station/v1`) {
        return json({ environmentId: 'environment-current' });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    if (ambientApiBase === undefined) delete process.env.STATION_API_BASE;
    else process.env.STATION_API_BASE = ambientApiBase;
  });

  test('rejects the named unavailable outcome with zero local provider effect', async () => {
    // Any local execution path must go through this surface; the rejection
    // below must happen before it is touched at all.
    const localProviderSurface = new Proxy(
      {},
      {
        get: (_target, property) => {
          touchedProviders.push(String(property));
          return () => {
            throw new Error(
              `local provider surface must not be reached for a dangling default (touched ${String(property)})`,
            );
          };
        },
      },
    );
    await expect(
      executeExecutionTargetMessage(
        {
          message: 'Run on the deleted default',
          target: {
            environment: {
              kind: 'saved',
              id: environmentId('env-deleted'),
            },
            agent: agentId('codex'),
            workspace: { kind: 'project', projectSlug: 'station' },
          },
          userId: ROUTE_TEST_USER_ID,
        },
        localProviderSurface as never,
        undefined,
        // #2377 C2b: the runtime's forwarder over a home where the default
        // names neither an SSH profile nor a peer.
        createRemoteStationForwarder({
          ssh: {
            list: () => [],
            connect: async () => {
              throw new Error('unreachable');
            },
          } as never,
          peers: { get: () => null } as never,
        }),
      ),
    ).rejects.toThrow('not a saved, verified SSH environment');
    expect(touchedProviders).toEqual([]);
  });
});
