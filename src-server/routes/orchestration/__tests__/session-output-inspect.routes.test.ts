import { expect, test, vi } from 'vitest';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { createOrchestrationRoutes } from '../orchestration.js';

test.each([
  [
    'changed since',
    { status: 'unavailable', changed: true },
    503,
    'session-output-changed',
  ],
  [
    'in a folder that is gone',
    { status: 'unavailable', folderGone: true },
    503,
    'session-output-folder-gone',
  ],
  ['not readable now', { status: 'unavailable' }, 503, undefined],
  ['not for this reader', { status: 'not-found' }, 404, undefined],
])(
  'answers a delivered file that is %s without its path or cause',
  async (_, outcome, status, code) => {
    const app = createOrchestrationRoutes(
      {
        canUserReadSession: () => true,
        sessionOutputs: { inspect: async () => outcome },
      } as never,
      {
        eventBus: new EventBus(),
        logger: { debug: vi.fn(), warn: vi.fn() },
        resolvePrincipal: () => ({
          id: 'human:local:operator',
          kind: 'human',
          display: 'Operator',
        }),
        isRequestPrincipalCurrent: () => true,
      },
    );
    const response = await app.request(
      '/sessions/session-a/outputs/event-0/inspect',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    );
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Session outputs unavailable',
      ...(code ? { code } : {}),
    });
  },
);
