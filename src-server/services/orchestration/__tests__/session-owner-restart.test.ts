/**
 * A stored Session keeps its owner across a restart: a new store over the
 * same file, and a new authorizer, read the same owner from what was
 * written, through the single-Session read and the inventory read. A Session
 * with no recorded owner is readable by no one, before and after.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventStore } from '../event-store.js';
import { SessionAuthorization } from '../session-authorization.js';

const makeTempDir = trackTempDirs();

const PERSON = 'human:tailscale-serve:someone@example.test';
const STATION = 'station:22222222-2222-4222-8222-222222222222';
const dirs: string[] = [];
const stores: EventStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function openStore(path: string): EventStore {
  const store = new EventStore(path);
  stores.push(store);
  return store;
}

function seed(store: EventStore, threadId: string, userId?: string) {
  const at = '2026-12-23T00:00:00.000Z';
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'closed',
    createdAt: at,
    updatedAt: at,
  } as never);
  store.appendEvent({
    eventId: `${threadId}:start`,
    provider: 'claude',
    threadId,
    createdAt: at,
    method: 'session.started',
    sessionId: threadId,
    ...(userId ? { metadata: { userId } } : {}),
  } as never);
}

function authorizer(store: EventStore) {
  return new SessionAuthorization({
    eventStore: store,
    personalConversationAccess: {
      // The production rule's shape: the operator's own devices share the
      // operator's Sessions; nobody else is in the personal account.
      canRead: (requester, owner) =>
        requester === LOCAL_OPERATOR_PRINCIPAL_ID &&
        owner === LOCAL_OPERATOR_PRINCIPAL_ID,
      ownerIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID],
    },
  });
}

const as = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);

async function readable(auth: SessionAuthorization, reader: string) {
  const single = ['person-owned', 'operator-owned', 'ownerless'].filter((id) =>
    auth.canReadSession(id, as(reader)),
  );
  const listed = await auth.withSessionInventory(
    as(reader),
    (sessions, canRead) =>
      sessions
        .map((session) => session.threadId)
        .filter((id) => canRead(id))
        .sort(),
    undefined,
    {},
  );
  return { single: single.sort(), listed };
}

describe('a stored Session keeps its owner across a restart', () => {
  test('the person reads their Session, the operator theirs, another Station neither, and an ownerless Session nobody, before and after', async () => {
    const dir = makeTempDir('station-owner-restart-');
    dirs.push(dir);
    const path = join(dir, 'orchestration.sqlite');
    const first = openStore(path);
    seed(first, 'person-owned', PERSON);
    seed(first, 'operator-owned', LOCAL_OPERATOR_PRINCIPAL_ID);
    seed(first, 'ownerless');
    const expected = {
      person: { single: ['person-owned'], listed: ['person-owned'] },
      operator: { single: ['operator-owned'], listed: ['operator-owned'] },
      station: { single: [], listed: [] },
    };
    const readAll = async (auth: SessionAuthorization) => ({
      person: await readable(auth, PERSON),
      operator: await readable(auth, LOCAL_OPERATOR_PRINCIPAL_ID),
      station: await readable(auth, STATION),
    });
    expect(await readAll(authorizer(first))).toEqual(expected);
    expect(first.findSessionOwnerUserId('person-owned')).toBe(PERSON);

    // Restart: a new store over the same file, a new authorizer, no cache.
    first.close();
    stores.splice(stores.indexOf(first), 1);
    const reopened = openStore(path);
    expect(reopened.findSessionOwnerUserId('person-owned')).toBe(PERSON);
    expect(reopened.findSessionOwnerUserId('ownerless')).toBeUndefined();
    expect(await readAll(authorizer(reopened))).toEqual(expected);
  });
});
