import { afterEach, expect, it, vi } from 'vitest';
import { _setApiBase } from '../api-core.js';
import { setClientCredentialResolver } from '../client/http.js';
import {
  deletePersonalLayout,
  promotePersonalLayout,
} from '../client/personal-layouts.js';
import { acknowledgeConversation } from '../query-domains/chatRuntimeConversations.js';
import { completeInboxUpdate } from '../query-domains/notifications.js';

const STATION = 'https://station.example.test';
const scope = { apiBase: STATION, authorityKey: 'owner' };

afterEach(() => {
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

/** Requests started before a timer could fire, which is all a closing page has. */
async function sentWhileClosing(write: () => Promise<unknown>) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ success: true, data: { saved: true } }),
  );
  vi.stubGlobal('fetch', fetch);
  setClientCredentialResolver(() => ({
    credential: 'credential',
    origin: STATION,
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  const done = write();
  let sent: RequestInit[] = [];
  await new Promise<void>((resolve) =>
    setTimeout(() => {
      sent = fetch.mock.calls.map(([, init]) => init);
      resolve();
    }, 0),
  );
  await done;
  return sent;
}

it.each([
  [
    'deleting a Board',
    () =>
      deletePersonalLayout(STATION, 'brief', {
        requestScope: scope,
        keepalive: true,
      }),
  ],
  [
    'moving a Board',
    () =>
      promotePersonalLayout(STATION, 'brief', 'desk', {
        requestScope: scope,
        keepalive: true,
      }),
  ],
  [
    'finishing an Inbox update',
    () =>
      completeInboxUpdate(
        { kind: 'notification', id: 'n1', revision: 1 },
        scope,
        { keepalive: true },
      ),
  ],
  [
    'marking a chat as opened',
    () => {
      _setApiBase(STATION);
      return acknowledgeConversation('c1', '2026-12-27T10:00:00.000Z', 7, {
        keepalive: true,
      });
    },
  ],
])('%s is sent at once and outlives the page', async (_name, write) => {
  const sent = await sentWhileClosing(write);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ keepalive: true });
});
