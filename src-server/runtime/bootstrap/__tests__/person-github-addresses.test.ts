/**
 * Station reads GitHub with its owner's sign-in. Whoever reaches one of these
 * addresses learns about any repository the owner can see, so a person held to
 * Project roles reaches none of them, nor the ones that decide what is read.
 */
import { expect, test } from 'vitest';
import { personRouteAllowed } from '../account-bound-device-gate.js';

const PR = '/api/pull-requests/github/github.com/acme/widgets';

test.each([
  ['GET', '/api/pull-requests/context'],
  ['GET', '/api/pull-requests/references'],
  ['GET', PR],
  ['GET', `${PR}/mergeability`],
  ['GET', `${PR}/7`],
  ['GET', `${PR}/7/review`],
  ['POST', `${PR}/7/comments`],
  ['POST', `${PR}/7/approve`],
  // Linking one to a chat, or keeping one on a Task, has it read from then on.
  ['GET', '/api/conversation-pull-requests/chat-1'],
  ['POST', '/api/conversation-pull-requests/chat-1'],
  // Issues, and a Task made from one.
  ['GET', '/api/work-items'],
  ['POST', '/api/tasks'],
  ['POST', '/api/tasks/from-work-item'],
  ['GET', '/api/tasks/task-1/work-item'],
  // "In review" on a Project's page.
  ['GET', '/api/tasks/pull-request-facts'],
  // Rules, their sources, and what an agent's tools ask with.
  ['GET', '/automations/sources'],
  ['GET', '/automations/deliveries'],
  ['POST', '/automations/rules'],
  ['POST', '/api/orchestration/station-control/watch-pull-request'],
  ['POST', '/api/orchestration/station-control/watch-workflow-run'],
  ['POST', '/api/orchestration/session-control/watch-pull-request'],
  ['POST', '/api/orchestration/station-control/declare-pull-request'],
])('another person cannot reach %s %s', (method, path) => {
  const request = new Request(`http://station.test${path}`, { method });
  for (const accountToken of [false, true])
    expect(personRouteAllowed(method, path, request, accountToken)).toBe(false);
});
