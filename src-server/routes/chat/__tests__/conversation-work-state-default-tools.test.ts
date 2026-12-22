/**
 * #6067 review finding 4: `settle_conversation` from a chat's default Station
 * tools settles or reopens only that chat and the tasks it delegated. Every
 * other caller keeps the admission #6677 gave it ("opens or is readable").
 *
 * The route is the real one; the caller and the delegation lookup are the two
 * facts the runtime composition supplies (`runtime-routes.ts`).
 */
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConversationWorkStateStore } from '../../../services/orchestration/conversation-work-state-store.js';
import { createConversationWorkStateRoutes } from '../conversation-work-state.js';

const temp = trackTempDirs();
const CALLER = { sessionId: 'session-own', conversationId: 'chat-own' };

function setup(defaultTools: boolean) {
  const store = new ConversationWorkStateStore(temp('work-state-default-'));
  const write = vi.spyOn(store, 'set');
  const app = new Hono();
  app.route(
    '/',
    createConversationWorkStateRoutes({
      store,
      // The owner can read every conversation named here: admission alone
      // would let each one through.
      canRead: async () => true,
      canReadSession: () => true,
      authorityFor: () =>
        sessionReadAuthorityFromRequest(
          'human:local:operator',
          undefined,
          undefined,
        ),
      isOwnerDevice: () => false,
      current: () => true,
      preview: { select: (branches) => branches.enabled() },
      ...(defaultTools
        ? {
            defaultToolsCaller: () => CALLER,
            delegatedBy: (id: string, caller: typeof CALLER) =>
              id === 'task-delegated' && caller.sessionId === CALLER.sessionId,
          }
        : {}),
    }),
  );
  const put = (id: string, settled: boolean) =>
    app.request(`/${id}/work-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settled }),
    });
  return { put, write };
}

describe("settle_conversation from a chat's default Station tools", () => {
  test('settles its own chat, by conversation or session id, and a task it delegated', async () => {
    const { put, write } = setup(true);
    for (const id of ['chat-own', 'session-own', 'task-delegated'])
      expect([id, (await put(id, true)).status]).toEqual([id, 200]);
    expect(write.mock.calls.map((call) => call[1])).toEqual([
      'chat-own',
      'session-own',
      'task-delegated',
    ]);
  });

  test("refuses another of its owner's conversations, to settle or to reopen, and records nothing", async () => {
    const { put, write } = setup(true);
    for (const settled of [true, false]) {
      const response = await put('chat-in-another-project', settled);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        success: false,
        code: 'station_control_out_of_scope',
        reason: 'default-tools-conversation',
      });
    }
    expect(write).not.toHaveBeenCalled();
  });

  test('any other caller keeps the admission it had: the same conversation settles', async () => {
    const { put, write } = setup(false);
    expect((await put('chat-in-another-project', true)).status).toBe(200);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
