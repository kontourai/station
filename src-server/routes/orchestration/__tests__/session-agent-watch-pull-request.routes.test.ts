import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import { createSessionAgentControlRoutes } from '../session-agent-control.js';

/**
 * `POST /watch-pull-request` from an agent's tool call: watching a pull
 * request changes the chat it reports into, so only an agent whose owner
 * may change that chat sets the watch. Reading the chat is not enough, and
 * an agent whose turn was sent from a narrowed device changes only its
 * owner's own chats.
 */
const OWNER = 'human:local:operator';
const PROJECT = 'project-1';

function harness(options: { canChange: boolean; narrowed?: true }) {
  const canUserMutateSession = vi.fn(() => options.canChange);
  const watchPullRequest = vi.fn(async () => ({ watching: true }) as never);
  const dispatchWithReceipt = vi.fn();
  const prepareWatch = vi.fn(() => 'prepared');
  const caller: StationControlCaller = {
    sessionId: 'agent-session',
    assurance: 'bound',
    principal: {
      id: OWNER,
      source: 'session-owner',
      elevationEligible: options.narrowed !== true,
      ...(options.narrowed ? { narrowed: true as const } : {}),
    },
    projectIdSource: 'session-record',
    localProjectId: PROJECT,
    conversationId: 'agent-conversation',
  };
  const routes = createSessionAgentControlRoutes({
    orchestrationService: {
      canUserReadSession: () => true,
      ownerWritesInSomebodyElses: () => false,
      canUserEndSession: canUserMutateSession,
      canUserMutateSession,
      currentConversationSessionId: (id: string) => id,
      dispatchWithReceipt,
      hasActiveTurn: () => false,
    } as never,
    eventStore: {
      conversationForSession: () => undefined,
    } as never,
    eventBus: { subscribe: () => () => {} } as never,
    stationControlDispatchScope: {
      target: () => ({
        ownerId: OWNER,
        scope: { kind: 'project', id: PROJECT },
        host: false,
        remote: false,
        ownerHoldsAction: true,
      }),
      conversationExists: () => true,
      ownProjectSlug: () => undefined,
    } as never,
    resolvePrincipal: () => ({ id: OWNER, kind: 'human', display: 'Owner' }),
    resolveAgentDispatchActor: () => ({
      kind: 'verified',
      principalId: OWNER,
    }),
    watchPullRequest,
    delegationResults: {
      prepareWatch,
      cancelWatch: vi.fn(),
      dropPendingWatch: vi.fn(),
    },
  } as never);
  const host = new Hono();
  host.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'internal',
      credential: 'internal-test',
      authority: undefined,
      source: 'bearer',
    } as RuntimeAuthenticatedRequestPrincipal);
    bindStationControlRequestAuthority(c.req.raw, {
      kind: 'caller',
      caller,
      boundOperator: false,
    });
    await next();
  });
  host.route('/', routes);
  const watch = () =>
    host.request('/watch-pull-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'member-chat', ref: '42' }),
    });
  const send = () =>
    host.request('/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'member-chat',
        text: 'continue this',
        mode: 'auto',
        notifyOnSettle: true,
        requestKey: 'send-key-1',
      }),
    });
  return {
    watch,
    send,
    canUserMutateSession,
    watchPullRequest,
    dispatchWithReceipt,
    prepareWatch,
  };
}

describe('an agent watches a pull request only for a chat its owner may change', () => {
  test('a chat the owner may change gets the watch', async () => {
    const h = harness({ canChange: true });
    const response = await h.watch();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(h.watchPullRequest).toHaveBeenCalledOnce();
  });

  test('a chat the owner may only read gets none, and reads as absent', async () => {
    const h = harness({ canChange: false });
    const response = await h.watch();
    expect(response.status).toBe(404);
    expect(h.canUserMutateSession).toHaveBeenCalledWith(
      'member-chat',
      OWNER,
      undefined,
      false,
    );
    expect(h.watchPullRequest).not.toHaveBeenCalled();
  });

  test('a turn sent from a narrowed device asks with that standing', async () => {
    const h = harness({ canChange: false, narrowed: true });
    expect((await h.watch()).status).toBe(404);
    expect(h.canUserMutateSession).toHaveBeenCalledWith(
      'member-chat',
      OWNER,
      undefined,
      true,
    );
    expect(h.watchPullRequest).not.toHaveBeenCalled();
  });
});

// Sending to a Session changes it: an agent whose owner may only read the
// target sends nothing there, and no watch is stored for it first.
describe('an agent sends to a Session only when its owner may change it', () => {
  test('a Session the owner may only read gets no message and no watch, and reads as absent', async () => {
    const h = harness({ canChange: false });
    const response = await h.send();
    expect(response.status).toBe(404);
    expect(h.canUserMutateSession).toHaveBeenCalledWith(
      'member-chat',
      OWNER,
      undefined,
      false,
    );
    expect(h.prepareWatch).not.toHaveBeenCalled();
    expect(h.dispatchWithReceipt).not.toHaveBeenCalled();
  });

  test('a turn sent from a narrowed device asks with that standing', async () => {
    const h = harness({ canChange: false, narrowed: true });
    expect((await h.send()).status).toBe(404);
    expect(h.canUserMutateSession).toHaveBeenCalledWith(
      'member-chat',
      OWNER,
      undefined,
      true,
    );
    expect(h.prepareWatch).not.toHaveBeenCalled();
  });
});
