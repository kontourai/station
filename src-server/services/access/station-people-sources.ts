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
/** How long `recordedUnder` may answer from its last count. */
const COUNTED_KEPT_MS = 5 * 60_000;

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
  /** How many chats each of them started. */
  readonly chatsByMaker?: () => ReadonlyMap<string, number>;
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
  let counted:
    | {
        at: number;
        chats: ReadonlyMap<string, number>;
        automations: readonly string[];
      }
    | undefined;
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
    recordedUnder: (ids, now = false) => {
      if (!from.chatsByMaker) throw new Error('Chats are not counted here');
      if (now || !counted || Date.now() - counted.at > COUNTED_KEPT_MS)
        counted = {
          at: Date.now(),
          chats: from.chatsByMaker(),
          automations: readJobMakers(from.home),
        };
      let chats = 0;
      // One that only has work an agent handed on still stands there.
      for (const [id, count] of counted.chats)
        if (ids.has(id.toLowerCase())) chats += Math.max(count, 1);
      return {
        chats,
        automations: counted.automations.filter((id) =>
          ids.has(id.toLowerCase()),
        ).length,
      };
    },
  };
}
