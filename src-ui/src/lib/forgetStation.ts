import { PUBLIC_STATION_HANDSHAKE_PATH } from '@kontourai/station-contracts/environment-security';
import { delMany, entries, get, keys } from 'idb-keyval';
import { isRecord } from '../utils/isRecord';
import { stationMark } from './authorityNamespace';
import { knownThere, type Refusal } from './clearAfterRefusal';
import { forgetChatQuotes, hasChatQuotesFrom } from './forgetChatQuotes';
import {
  discardOfflineReadingUnless,
  KEY,
  type Shelf,
  store,
} from './offlineReadingShelf';
import { allowStationQueries, queryPersistenceStore } from './queryPersistence';
import { healthFetch } from './serverHealth';

/**
 * The prefix `workspacePaneHostStorageKey` builds on. Importing that module
 * would move it, and what it imports, into the files loaded at startup.
 */
const PANE_HOST_PREFIX = 'station:workspace-pane-host:v2';

/**
 * Removes what this browser saved from a Station that has refused it: cached
 * queries, copies kept for offline reading, pane layouts that name its
 * Projects, and, from every chat draft, the quotes that came from it (its
 * terminal output and folder paths). Only a refusal calls this. An outage, a
 * restart or doubt about access keeps everything, because access may still
 * hold.
 *
 * Left alone: other Stations, personal settings, and the person's own words —
 * unsent Task text in its tab, and a chat draft's typed words, which stay even
 * when that Station's quotes are stripped from it.
 */
export async function forgetStation(
  environmentId: string,
  addresses: readonly string[] = [],
): Promise<void> {
  // localStorage-backed, independent of IndexedDB below.
  for (const address of addresses) forgetChatQuotes(address);
  if (typeof indexedDB === 'undefined') return;
  await Promise.all([
    removeQueriesAndPaneHosts(environmentId),
    discardOfflineReadingUnless(
      (namespace) => !namespace.includes(stationMark(environmentId)),
    ),
  ]);
}

/**
 * Removes this Station's caches, whoever was signed in, and the pane layouts of
 * the Projects only they name. A layout does not say which Station it belongs
 * to, so a name another Station also uses is not this one's to act on.
 *
 * The caches go last: only they hold those names, so a run that is cut off can
 * be repeated.
 */
async function removeQueriesAndPaneHosts(environmentId: string): Promise<void> {
  // First, so a delayed save cannot put back what is removed below.
  allowStationQueries(environmentId, false);
  const mark = stationMark(environmentId);
  const store = queryPersistenceStore();
  const own: string[] = [];
  const named = new Set<string>();
  const namedElsewhere = new Set<string>();
  for (const [key, blob] of await entries<IDBValidKey, unknown>(store)) {
    if (typeof key !== 'string') continue;
    const mine = key.includes(mark);
    if (mine) own.push(key);
    for (const name of projectNames(blob))
      (mine ? named : namedElsewhere).add(name);
  }
  for (const name of namedElsewhere) named.delete(name);
  removeProjectPaneHosts(named);
  await delMany(own, store);
}

function projectNames(blob: unknown): string[] {
  try {
    const { clientState } = JSON.parse(String(blob)) as {
      clientState?: {
        queries?: { queryKey?: unknown[]; state?: { data?: unknown } }[];
      };
    };
    return (clientState?.queries ?? [])
      .filter(({ queryKey }) => queryKey?.[0] === 'projects')
      .flatMap(({ state }) => (Array.isArray(state?.data) ? state.data : []))
      .flatMap((project: { id?: unknown; slug?: unknown } | null) => [
        project?.id,
        project?.slug,
      ])
      .filter(
        (name): name is string => typeof name === 'string' && name !== '',
      );
  } catch {
    // An unreadable cache names nothing. It is still removed if it is ours.
    return [];
  }
}

/**
 * Removes the saved pane layouts of these Projects and their Tasks.
 */
function removeProjectPaneHosts(projects: ReadonlySet<string>): void {
  const storage = window.localStorage;
  if (projects.size === 0) return;
  for (const key of Object.keys(storage)) {
    if (!key.startsWith(`${PANE_HOST_PREFIX}:`)) continue;
    const [kind, ...ids] = key.slice(PANE_HOST_PREFIX.length + 1).split(':');
    const project =
      kind === 'task' ? ids[1] : kind === 'project' ? ids[0] : undefined;
    if (project && projects.has(decodeURIComponent(project)))
      storage.removeItem(key);
  }
}

/** An identity that could not be read is asked for again after these waits. */
const IDENTITY_WAITS_MS = [0, 1_000, 5_000, 30_000];
const IDENTITY_TIMEOUT_MS = 10_000;

/**
 * After a confirmed refusal at `apiBase`: asks that address which Station it
 * is, and forgets that Station. Nothing goes when it is not the Station this
 * browser knew there (`proven` by this page, or `saved` with a connection),
 * because a different one may answer at an old address. An address that names
 * no Station clears nothing either; the next refusal asks again.
 *
 * `signal` ends it when the browser is accepted again or looks elsewhere, and
 * `savedNow` says so for another tab: the saved connections as they are now, or
 * nothing once the clean-up is no longer wanted. `askOnce` leaves an address
 * that does not answer to the next page.
 *
 * Returns whether nothing is left to do. `false`: something may be, because
 * nobody said which Station this is, or because it was ended.
 */
export async function forgetRefusingStation({
  apiBase,
  proven,
  saved,
  brokerRoute,
  signal,
  savedNow,
  askOnce = false,
}: Refusal & {
  signal: AbortSignal;
  savedNow: () => Refusal['saved'] | undefined;
  askOnce?: boolean;
}): Promise<boolean> {
  const known = knownThere({ apiBase, proven, saved });
  // A browser with nothing saved, such as a first visit, asks for nothing.
  if ((await savedNamespaces()).length === 0 && !hasChatQuotesFrom(apiBase)) {
    // Another tab may have finished already. This one's delayed saves stay out.
    if (!signal.aborted)
      for (const station of known) allowStationQueries(station, false);
    return true;
  }
  const identity = await readIdentity(
    apiBase,
    brokerRoute,
    signal,
    askOnce ? [0] : IDENTITY_WAITS_MS,
  );
  if (!identity || signal.aborted) return false;
  if (known.length > 0 && !known.includes(identity)) return true;
  // An address this browser has no identity for may claim any. One that
  // belongs to another saved connection is that connection's to lose.
  if (known.length === 0 && saved.some((s) => s.environmentId === identity))
    return true;
  // Quotes name an address, not a Station. With no identity on record, only
  // data saved from this very Station shows that the address was its own.
  const mark = stationMark(identity);
  let now: Refusal['saved'] | undefined;
  let left: boolean;
  do {
    now = savedNow();
    left = (await savedNamespaces()).some((name) => name.includes(mark));
  } while (!now !== !savedNow());
  if (signal.aborted) return false;
  // Accepted in another tab. With nothing left, that tab only finished first,
  // and what this one holds in memory still has to go.
  if (!now && left) return false;
  if (known.length === 0 && now?.some((s) => s.environmentId === identity))
    return true;
  await forgetStation(
    identity,
    known.length > 0 || left
      ? [
          apiBase,
          ...saved
            .filter(({ environmentId }) => environmentId === identity)
            .flatMap(({ endpoints }) => endpoints.map(({ url }) => url)),
        ]
      : [],
  );
  return true;
}

/** The namespace of everything this browser saved from any Station. */
async function savedNamespaces(): Promise<string[]> {
  if (typeof indexedDB === 'undefined') return [];
  const [caches, shelf] = await Promise.all([
    keys(queryPersistenceStore()),
    get<Shelf>(KEY, store()),
  ]);
  return [
    ...caches.map(String),
    ...(shelf?.copies.length ? [shelf.namespace] : []),
  ];
}

async function readIdentity(
  apiBase: string,
  brokerRoute: Refusal['brokerRoute'],
  signal: AbortSignal,
  waits: readonly number[],
): Promise<string | undefined> {
  for (const wait of waits) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    if (signal.aborted) return undefined;
    try {
      const response = await healthFetch(
        new URL(PUBLIC_STATION_HANDSHAKE_PATH, apiBase),
        {
          headers: { Accept: 'application/json' },
          // Anyone may ask this, and an ended account's cookie is refused.
          credentials: 'omit',
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
          ]),
        },
        brokerRoute,
      );
      const body: unknown = response.ok ? await response.json() : undefined;
      const id = isRecord(body) ? body.environmentId : undefined;
      if (typeof id === 'string' && id) return id;
    } catch {
      // Unreachable, or not a Station's answer: ask again.
    }
  }
  return undefined;
}
