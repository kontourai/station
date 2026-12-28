/**
 * Where "who else is, or was, on this Station?" gets its facts. One place, so
 * the start's one-time decision, the pairing inbox, automations and access
 * tokens can't each forget one.
 *
 * Project sharing is a setting: switching it off forgets nobody. What it stored
 * is then read straight from this home, because the services that own it aren't
 * started. A file that is there but can't be read is unknown (a throw), never
 * "nobody".
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  localAccountPeople,
  type StationPeopleSources,
} from './station-people.js';

interface StoredSharing {
  readonly memberIds: readonly string[];
  readonly activeMemberIds: readonly string[];
  readonly invited: boolean;
  readonly accounts: number;
}

function readStored<T>(
  path: string,
  table: string,
  absent: T,
  read: (db: DatabaseSync) => T,
): T {
  if (!existsSync(path)) return absent;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
  try {
    const made = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get(table);
    return made ? read(db) : absent;
  } finally {
    db.close();
  }
}

/** Everybody Project sharing and guest accounts ever recorded in this home. */
function readStoredSharing(home: string): StoredSharing {
  const projects = readStored(
    join(home, 'security', 'project-membership.sqlite'),
    'project_members',
    {
      memberIds: [] as string[],
      activeMemberIds: [] as string[],
      invited: false,
    },
    (db) => {
      const members = db
        .prepare('SELECT principal_id, record FROM project_members')
        .all()
        .map(({ principal_id, record }) => ({
          id: String(principal_id),
          active:
            (JSON.parse(String(record)) as { status?: unknown }).status ===
            'active',
        }));
      return {
        memberIds: members.map(({ id }) => id),
        activeMemberIds: members
          .filter(({ active }) => active)
          .map(({ id }) => id),
        invited:
          db.prepare('SELECT 1 FROM project_invitations LIMIT 1').get() !==
          undefined,
      };
    },
  );
  const accounts = readStored(
    join(home, 'authentication', 'local-accounts.sqlite'),
    'user',
    0,
    (db) =>
      Number(db.prepare('SELECT count(*) AS count FROM user').get()?.count),
  );
  return { ...projects, accounts };
}

const LOGIN_RECORD = 'human:tailscale-serve:';

/** Whoever automations in this home were made by, wherever they are kept. */
function readJobMakers(home: string): string[] {
  const maker = (job: unknown): string[] => {
    const id = (job as { createdBy?: { userId?: unknown } } | null)?.createdBy
      ?.userId;
    return typeof id === 'string' ? [id] : [];
  };
  const kept = readStored(
    join(home, 'scheduler', 'scheduler.sqlite'),
    'scheduler_jobs',
    [] as string[],
    (db) =>
      db
        .prepare('SELECT data FROM scheduler_jobs')
        .all()
        .flatMap(({ data }) => maker(JSON.parse(String(data)))),
  );
  // From before the ledger, and not taken into it yet.
  const list = join(home, 'scheduler', 'jobs.json');
  if (!existsSync(list)) return kept;
  const jobs: unknown = JSON.parse(readFileSync(list, 'utf8'));
  return [...kept, ...(Array.isArray(jobs) ? jobs.flatMap(maker) : [])];
}

export function stationPeopleSources(from: {
  readonly home: string;
  /** Whoever chats in this home were started by. */
  readonly chatMakers: () => readonly string[];
  /** Started only while Project sharing is on. */
  readonly membership: () =>
    | {
        activeMemberPrincipalIds(): readonly string[];
        everShared(isOwner: (principalId: string) => boolean): boolean;
      }
    | undefined;
  /** Started only while guest accounts are on. */
  readonly localAccounts: () =>
    | { list(): readonly { readonly disabled: boolean }[] }
    | undefined;
  readonly groupPrincipalIds: () => readonly string[];
  /** Sharing is on and didn't load: nothing about people is known. */
  readonly failed?: () => boolean;
}): StationPeopleSources {
  let logins: readonly string[] | undefined;
  let stored: StoredSharing | undefined;
  // Nothing writes these files while sharing is off, so once is enough.
  const off = () => (stored ??= readStoredSharing(from.home));
  const assertLoaded = () => {
    if (from.failed?.()) throw new Error('Project membership did not load');
  };
  return {
    memberPrincipalIds: () => {
      assertLoaded();
      return (
        from.membership()?.activeMemberPrincipalIds() ?? off().activeMemberIds
      );
    },
    groupPrincipalIds: from.groupPrincipalIds,
    sharingHistory: () => {
      assertLoaded();
      // Deletion can open the membership store even with sharing switched off.
      return readStoredSharing(from.home);
    },
    localAccounts: () => {
      const accounts = from.localAccounts();
      return accounts
        ? localAccountPeople(() => accounts.list(), {
            includeDisabled: false,
          })()
        : off().accounts;
    },
    earlierGuests: (isOwner) => {
      assertLoaded();
      const membership = from.membership();
      if (
        membership
          ? membership.everShared(isOwner)
          : off().invited || off().memberIds.some((id) => !isOwner(id))
      )
        return true;
      return (from.localAccounts()?.list().length ?? off().accounts) > 0;
    },
    // Once: from now on whoever makes something is somebody Station knows.
    recordedLogins: () =>
      (logins ??= [
        ...new Set([...readJobMakers(from.home), ...from.chatMakers()]),
      ].filter((id) => id.startsWith(LOGIN_RECORD))),
  };
}
