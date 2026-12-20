import { AsyncLocalStorage } from 'node:async_hooks';
import {
  INTERNAL_SESSION_READ_SCOPE,
  type InternalSessionReadScope,
  type SessionReadAuthority,
} from '@kontourai/station-contracts/tenancy';

/**
 * The session-read authority of the HTTP request a process-singleton reader
 * runs inside. Some readers (knowledge-store adapters reached through
 * `KnowledgeStoreProvider.adapterFor`, Starter Work's inspection owners) are
 * built once and called with no request, so the runtime binds the request
 * principal's authority around their routes and the reader looks it up here.
 *
 * Absent (a read outside any request, or a request whose principal could not
 * be resolved) means no one: session-backed data is then not read at all,
 * rather than read as the operator.
 */
const requestAuthorities = new AsyncLocalStorage<SessionReadAuthority>();
/** See `runAsStationKnowledgeIndexer`. */
const stationIndexing = new AsyncLocalStorage<true>();

/**
 * #5869: whether a conversation is a held automation chat kept from the HTTP
 * request a process-singleton reader runs inside (another chat's Agent, a
 * caller-less Agent request, or a paired Station's forwarded request). The
 * runtime binds it beside the request's read authority; absent (no request,
 * or no hold composed), nothing is withheld by it, and the read authority
 * still decides what may be read at all.
 */
const requestHoldFilters = new AsyncLocalStorage<
  (conversationId: string) => boolean
>();

export function runWithRequestReadAuthority<T>(
  authority: SessionReadAuthority,
  run: () => T,
): T {
  // A request scope always leaves any enclosing indexer context: a request
  // nested inside a build must never read with the internal scope.
  return stationIndexing.exit(() => requestAuthorities.run(authority, run));
}

/**
 * A request whose principal could not be resolved: it reads no session, so
 * it leaves both any enclosing indexer context and any outer request scope.
 */
export function runWithoutRequestReadAuthority<T>(run: () => T): T {
  return stationIndexing.exit(() => requestAuthorities.exit(run));
}

export function currentRequestReadAuthority():
  | SessionReadAuthority
  | undefined {
  return requestAuthorities.getStore();
}

/**
 * Station-internal knowledge indexing (index rebuild, Neo4j sync): the index
 * and graph are shared Station-wide artifacts, so they are built from ALL
 * sessions under the named internal scope, and every read path re-reads each
 * session-backed record as its own caller before showing it. Only the
 * knowledge readers consult this (`currentKnowledgeReadScope`);
 * `currentRequestReadAuthority` never returns it, and a request scope nested
 * inside a build leaves it (`runWithRequestReadAuthority`).
 */
export function runAsStationKnowledgeIndexer<T>(build: () => T): T {
  // #5869: the build is not the request that started it. The shared index
  // keeps every chat, held ones included, whoever asked for the rebuild;
  // each read path asks the hold again for its own caller.
  return stationIndexing.run(true, () => requestHoldFilters.exit(build));
}

/**
 * The scope a knowledge adapter reads sessions with: all sessions while the
 * Station indexer builds, otherwise the request's own principal (or none).
 */
export function currentKnowledgeReadScope():
  | SessionReadAuthority
  | InternalSessionReadScope
  | undefined {
  return stationIndexing.getStore()
    ? INTERNAL_SESSION_READ_SCOPE
    : requestAuthorities.getStore();
}

export function runWithRequestHoldFilter<T>(
  heldFromRequest: (conversationId: string) => boolean,
  run: () => T,
): T {
  return requestHoldFilters.run(heldFromRequest, run);
}

export function currentRequestHoldFilter():
  | ((conversationId: string) => boolean)
  | undefined {
  return requestHoldFilters.getStore();
}
