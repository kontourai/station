import type {
  KnowledgeDocumentImportInput,
  KnowledgeDocumentImportReceipt,
  KnowledgeSourceCapabilities,
} from '@kontourai/station-contracts/knowledge-store';

/**
 * K3 knowledge-index management fetchers: the client for the two explicit,
 * user/CLI-triggered index-management verbs
 * (`docs/design/knowledge-foundation.md`'s K3 section),
 * `POST /api/knowledge/index/rebuild` and `POST /api/knowledge/migrate`
 * (`src-server/routes/knowledge/knowledge-index-routes.ts`). Both the CLI
 * (`station knowledge reindex`/`migrate`) and the station-control tools
 * (`reindex_knowledge`/`migrate_knowledge`) call through these two fetchers;
 * the HTTP call is never re-implemented inline in either caller, per this
 * module family's portability contract (`./index.ts`'s header comment).
 */

import type {
  ProjectS3ObjectPage,
  ProjectS3ObjectRead,
  ProjectS3Source,
} from '@kontourai/station-contracts/project';
import { envelopeError } from './api-error-message';
import { type ClientRequestOptions, getJson, mutateJson } from './http';

interface KnowledgeEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: 'knowledge_migration_failed';
  /** `POST /api/knowledge/index/search` only. */
  index?: KnowledgeSearchIndexReport;
}

export interface AttachProjectS3SourceInput {
  shareWithProject: true;
  id: string;
  expectedProjectId: string;
  displayName: string;
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
  profile: string;
}
export async function getProjectS3Capabilities(
  base: string,
  opts: ClientRequestOptions,
): Promise<{ enabled: boolean; canManage: boolean }> {
  return unwrapKnowledgeResponse(
    await getJson(`${base}/api/knowledge/s3-sources/capabilities`, opts),
  );
}
export async function getProjectS3Profiles(
  base: string,
  opts: ClientRequestOptions,
): Promise<{ available: boolean; profiles: string[] }> {
  return unwrapKnowledgeResponse(
    await getJson(`${base}/api/knowledge/s3-sources/profiles`, opts),
  );
}
function s3Path(base: string, projectSlug: string, sourceId?: string) {
  return `${base}/api/knowledge/s3-sources/projects/${encodeURIComponent(projectSlug)}${sourceId ? `/${encodeURIComponent(sourceId)}` : ''}`;
}
export async function listProjectS3Sources(
  base: string,
  projectSlug: string,
  opts: ClientRequestOptions,
): Promise<ProjectS3Source[]> {
  return unwrapKnowledgeResponse(
    await getJson(s3Path(base, projectSlug), opts),
  );
}
export async function attachProjectS3Source(
  base: string,
  projectSlug: string,
  input: AttachProjectS3SourceInput,
  opts: ClientRequestOptions,
): Promise<ProjectS3Source> {
  return unwrapKnowledgeResponse(
    await mutateJson(s3Path(base, projectSlug), 'POST', opts, input),
  );
}
export async function disconnectProjectS3Source(
  base: string,
  projectSlug: string,
  source: ProjectS3Source,
  opts: ClientRequestOptions,
): Promise<void> {
  await unwrapKnowledgeResponse(
    await mutateJson(
      `${s3Path(base, projectSlug, source.id)}/disconnect`,
      'POST',
      opts,
      { expectedSource: source },
    ),
  );
}
export async function listProjectS3Objects(
  base: string,
  projectSlug: string,
  sourceId: string,
  cursor: string | undefined,
  opts: ClientRequestOptions,
): Promise<ProjectS3ObjectPage> {
  return unwrapKnowledgeResponse(
    await getJson(
      `${s3Path(base, projectSlug, sourceId)}/objects${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
      opts,
    ),
  );
}
export async function readProjectS3Object(
  base: string,
  projectSlug: string,
  sourceId: string,
  key: string,
  etag: string,
  opts: ClientRequestOptions,
): Promise<ProjectS3ObjectRead> {
  const query = new URLSearchParams({ key, etag });
  return unwrapKnowledgeResponse(
    await getJson(
      `${s3Path(base, projectSlug, sourceId)}/object?${query}`,
      opts,
    ),
  );
}

export async function importKnowledgeDocuments(
  apiBase: string,
  input: KnowledgeDocumentImportInput,
  opts: ClientRequestOptions,
): Promise<KnowledgeDocumentImportReceipt> {
  return unwrapKnowledgeResponse(
    await mutateJson(
      `${apiBase}/api/knowledge/document-imports`,
      'POST',
      opts,
      input,
    ),
  );
}

export async function getKnowledgeDocumentImport(
  apiBase: string,
  rootId: string,
  requestId: string,
  opts: ClientRequestOptions,
): Promise<KnowledgeDocumentImportReceipt> {
  return unwrapKnowledgeResponse(
    await getJson(
      `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/document-imports/${encodeURIComponent(requestId)}`,
      opts,
    ),
  );
}

export async function resumeKnowledgeDocumentImport(
  apiBase: string,
  input: {
    expectedRoot: KnowledgeStoreRoot;
    requestId: string;
    retryUncertain: boolean;
  },
  opts: ClientRequestOptions,
): Promise<KnowledgeDocumentImportReceipt> {
  return unwrapKnowledgeResponse(
    await mutateJson(
      `${apiBase}/api/knowledge/roots/${encodeURIComponent(input.expectedRoot.id)}/document-imports/${encodeURIComponent(input.requestId)}/resume`,
      'POST',
      opts,
      {
        expectedRoot: input.expectedRoot,
        retryUncertain: input.retryUncertain,
      },
    ),
  );
}

/**
 * Mirrors `scheduler.ts`'s `unwrapSchedulerResponse`: parse the body first and
 * prefer its `{success:false, error}` text over a generic status message,
 * matching the exact `{success, error}` shape
 * `src-server/routes/knowledge/knowledge-index-routes.ts` returns on both the
 * no-embedder (400) and unexpected-failure (500) paths.
 */
async function unwrapKnowledgeResponse<T>(response: Response): Promise<T> {
  return (await unwrapKnowledgeEnvelope<T>(response)).data as T;
}

async function unwrapKnowledgeEnvelope<T>(
  response: Response,
): Promise<KnowledgeEnvelope<T>> {
  const fallback = `Knowledge API error: ${response.status}`;
  let result: KnowledgeEnvelope<T> | null = null;
  try {
    result = (await response.json()) as KnowledgeEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    // Unreadable, but answered: the status still says what happened (#2708).
    throw envelopeError(response, undefined, fallback);
  }
  if (!response.ok || !result.success) {
    // #2708: status, `code` (a station-control refusal, or
    // `knowledge_migration_failed`) and `details` survive.
    throw envelopeError(response, result, fallback);
  }
  return result;
}

export interface RebuildKnowledgeIndexOptions {
  /** Omitted = rebuild every registered root. */
  rootId?: string;
}

/**
 * Partial-failure honesty (code-review MED-3): `status` distinguishes a root that
 * actually rebuilt (`'ok'`, with real `records`/`chunks` counts) from one that
 * failed (`'error'`, with `error` set) WITHIN a single multi-root request — a
 * failure on one root no longer discards the report of roots that already
 * succeeded earlier in the same request.
 */
export interface RebuildKnowledgeIndexRootResult {
  rootId: string;
  status: 'ok' | 'error';
  records?: number;
  chunks?: number;
  error?: string;
}

export interface RebuildKnowledgeIndexResult {
  roots: RebuildKnowledgeIndexRootResult[];
}

export interface MigratePreIndexKnowledgeOptions {
  /** Omitted = every pre-index namespace found under every project. */
  projectSlug?: string;
}

/** Partial-failure honesty (code-review MED-3) — see `RebuildKnowledgeIndexRootResult`'s
 * doc comment for the same `status`/`error` convention, applied per pre-index namespace here. */
export interface MigratePreIndexKnowledgeNamespaceResult {
  projectSlug: string;
  namespace: string;
  status: 'ok' | 'error';
  documentsMigrated?: number;
  chunksIndexed?: number;
  error?: string;
}

export interface MigratePreIndexKnowledgeResult {
  documentsMigrated: number;
  chunksIndexed: number;
  namespacesProcessed: string[];
  namespaceResults: MigratePreIndexKnowledgeNamespaceResult[];
}

/**
 * `POST /api/knowledge/index/rebuild` — drops and re-derives the index
 * partition for the targeted root(s) (or every registered root, when
 * `opts.rootId` is omitted) from the K2 store, from scratch.
 */
export async function rebuildKnowledgeIndex(
  apiBase: string,
  opts?: RebuildKnowledgeIndexOptions,
  requestOpts?: ClientRequestOptions,
): Promise<RebuildKnowledgeIndexResult> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/index/rebuild`,
    'POST',
    requestOpts,
    { rootId: opts?.rootId },
  );
  return unwrapKnowledgeResponse<RebuildKnowledgeIndexResult>(response);
}

/**
 * `POST /api/knowledge/migrate` — non-destructively migrates pre-index
 * `vectordb/` / `projects/<slug>/knowledge/<namespace>` data into a K2 store
 * root plus the K3 index (or every pre-index namespace, when `opts.projectSlug`
 * is omitted). Never deletes or mutates the pre-index source trees.
 */
export async function migratePreIndexKnowledge(
  apiBase: string,
  opts?: MigratePreIndexKnowledgeOptions,
  requestOpts?: ClientRequestOptions,
): Promise<MigratePreIndexKnowledgeResult> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/migrate`,
    'POST',
    requestOpts,
    { projectSlug: opts?.projectSlug },
  );
  return unwrapKnowledgeResponse<MigratePreIndexKnowledgeResult>(response);
}

/**
 * K4 knowledge-store-root fetchers: thin delegations to the
 * `/api/knowledge/roots`, `/api/knowledge/roots/validate`, and
 * `/api/knowledge/adapters` routes
 * (`src-server/routes/knowledge/knowledge-store-routes.ts`), which themselves delegate
 * to K2's `KnowledgeStoreProvider` (`listRoots`/`createRoot`/`removeRoot`/
 * `listAdapters`/`validateRootForAdapter`). Same envelope shape and
 * `unwrapKnowledgeResponse` pattern as the K3 fetchers above — one module,
 * one unwrap helper, for every `/api/knowledge/*` route.
 */
import type {
  KnowledgeAdapterDescriptor,
  KnowledgeRootScope,
  KnowledgeRootValidation,
  KnowledgeStoreRoot,
  KnowledgeStoreRootView,
} from '@kontourai/station-contracts/knowledge-store';

/** Body for `POST /api/knowledge/roots`. `storeRoot`/`displayName` are optional —
 * the server defaults `storeRoot` server-side (personal/project scope) when omitted. */
export interface CreateKnowledgeRootInput {
  scope: KnowledgeRootScope;
  /** Required by current Stations for Project registration; comparison only, not stored authority. */
  expectedProjectId?: string;
  /** For live Markdown folders, return the identity observed during validation. */
  expectedFolderIdentity?: string;
  adapterId: string;
  storeRoot?: string;
  displayName?: string;
}

/** Body for `POST /api/knowledge/roots/validate`. */
export interface ValidateKnowledgeRootInput {
  adapterId: string;
  storeRoot: string;
}

/** Verbatim `{ ok, reason? }` passthrough of the adapter's own honest
 * `validateRoot` result — never rewritten/generalized (dishonest-validation
 * stop-short risk). */
export type ValidateKnowledgeRootResult = KnowledgeRootValidation;

/** `GET /api/knowledge/adapters` response shape — id/displayName only, the
 * route never leaks adapter internals (no `create`/`validateRoot` functions
 * cross the wire). */
export type KnowledgeAdapterSummary = Pick<
  KnowledgeAdapterDescriptor,
  'id' | 'displayName'
>;

/** `GET /api/knowledge/roots` — registrations visible to this caller. */
export async function listKnowledgeRoots(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<KnowledgeStoreRootView[]> {
  const response = await getJson(`${apiBase}/api/knowledge/roots`, opts);
  return unwrapKnowledgeResponse<KnowledgeStoreRootView[]>(response);
}

/**
 * `POST /api/knowledge/roots` — register a new knowledge-store root. When
 * `input.storeRoot` is omitted the server applies its own default path
 * (personal: `{dataDir}/knowledge/personal`; project: `{dataDir}/projects/
 * <slug>/knowledge-store`) — this fetcher never invents a client-side default.
 */
export async function createKnowledgeRoot(
  apiBase: string,
  input: CreateKnowledgeRootInput,
  opts?: ClientRequestOptions,
): Promise<KnowledgeStoreRoot> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots`,
    'POST',
    opts,
    input,
  );
  return unwrapKnowledgeResponse<KnowledgeStoreRoot>(response);
}

/**
 * `POST /api/knowledge/roots/validate` — asks the named adapter to honestly
 * validate a candidate `storeRoot` path (e.g. `kit-obsidian-store` checking
 * for a `.obsidian/` vault marker) BEFORE any create call. Callers must
 * render `result.reason` verbatim on `ok:false`, never substitute a generic
 * message or silently fall back to another adapter.
 */
export async function validateKnowledgeRoot(
  apiBase: string,
  input: ValidateKnowledgeRootInput,
  opts?: ClientRequestOptions,
): Promise<ValidateKnowledgeRootResult> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots/validate`,
    'POST',
    opts,
    input,
  );
  return unwrapKnowledgeResponse<ValidateKnowledgeRootResult>(response);
}

/** `GET /api/knowledge/adapters` — list every registered adapter descriptor
 * (id/displayName only). */
export async function listKnowledgeAdapters(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<KnowledgeAdapterSummary[]> {
  const response = await getJson(`${apiBase}/api/knowledge/adapters`, opts);
  return unwrapKnowledgeResponse<KnowledgeAdapterSummary[]>(response);
}

/** `DELETE /api/knowledge/roots/:id` — deregister a root. K2's `removeRoot`
 * never deletes the underlying store files, only the registry entry. */
export async function deleteKnowledgeRoot(
  apiBase: string,
  rootId: string,
  opts?: ClientRequestOptions & { expectedRoot?: KnowledgeStoreRoot },
): Promise<void> {
  const { expectedRoot, ...transportOptions } = opts ?? {};
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}${expectedRoot ? '/disconnect' : ''}`,
    expectedRoot ? 'POST' : 'DELETE',
    opts ? transportOptions : undefined,
    expectedRoot ? { expectedRoot } : undefined,
  );
  await unwrapKnowledgeResponse<void>(response);
}

/**
 * K5 knowledge-record + index-search fetchers: the client for the record-CRUD routes
 * (`src-server/routes/knowledge/knowledge-record-routes.ts`) and the K3 index-search route
 * (`POST /api/knowledge/index/search`, `src-server/routes/knowledge/knowledge-index-routes.ts`).
 * Same envelope shape and `unwrapKnowledgeResponse` pattern as every other
 * `/api/knowledge/*` fetcher in this file.
 *
 * Scope note (mirrors the route's own doc comment): only the operations K5's
 * capture+recall flow needs are exposed — create, get, listByType, link, the
 * bulk graph read, and index search. `update`/`propose`/`apply`/`reject`/
 * `supersede`/`retire` have no fetcher here because no route exposes them.
 */
import type {
  CreateInput,
  KitLink,
  KitRecord,
  KitRecordType,
} from '@kontourai/station-contracts/knowledge-store';
import { rethrowDeadline } from './request-deadline';

/** Body for `POST /api/knowledge/roots/:rootId/records`. */
export interface CreateKnowledgeRecordInput extends CreateInput {
  /** Refuse a different registration even when the root ID was reused. */
  expectedRegistrationId?: string;
}

/** Body for `POST /api/knowledge/roots/:rootId/records/:id/links`. */
export interface LinkKnowledgeRecordInput {
  links: KitLink[];
  evidence: { agent: string; note?: string };
}

/** `POST /api/knowledge/roots/:rootId/records` — create a Kit record on the
 * named root's adapter. Returns the freshly re-read record (never a bare id). */
export async function createKnowledgeRecord(
  apiBase: string,
  rootId: string,
  input: CreateKnowledgeRecordInput,
  opts?: ClientRequestOptions,
): Promise<KitRecord> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/records`,
    'POST',
    opts,
    input,
  );
  return unwrapKnowledgeResponse<KitRecord>(response);
}

/** `GET /api/knowledge/roots/:rootId/records/:id` — full-id lookup only (no
 * alias/prefix resolution over this HTTP surface — see the route's doc comment). */
export async function getKnowledgeRecord(
  apiBase: string,
  rootId: string,
  id: string,
  opts?: ClientRequestOptions,
): Promise<KitRecord> {
  const response = await getJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/records/${encodeURIComponent(id)}`,
    opts,
  );
  return unwrapKnowledgeResponse<KitRecord>(response);
}

/** `GET /api/knowledge/roots/:rootId/records?type=` — `listByType`. */
export async function listKnowledgeRecordsByType(
  apiBase: string,
  rootId: string,
  type: KitRecordType,
  options?: { includeRetired?: boolean },
  opts?: ClientRequestOptions,
): Promise<KitRecord[]> {
  const params = new URLSearchParams({ type });
  if (options?.includeRetired) params.set('includeRetired', 'true');
  const response = await getJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/records?${params.toString()}`,
    opts,
  );
  return unwrapKnowledgeResponse<KitRecord[]>(response);
}

/** `POST /api/knowledge/roots/:rootId/records/:id/links` — append links from
 * `id` to each `links[].target_id`. Returns the freshly re-read source record. */
export async function linkKnowledgeRecord(
  apiBase: string,
  rootId: string,
  id: string,
  input: LinkKnowledgeRecordInput,
  opts?: ClientRequestOptions,
): Promise<KitRecord> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/records/${encodeURIComponent(id)}/links`,
    'POST',
    opts,
    input,
  );
  return unwrapKnowledgeResponse<KitRecord>(response);
}

/** A wikilink-graph node — one per Kit record (module doc: built from
 * `listByType`, not a bare `KnowledgeIndexEntry`). */
export interface KnowledgeGraphNode {
  /** Creation agent and last change, available for a pinned graph. */
  agent?: string;
  updatedAt?: string;
  id: string;
  type: KitRecordType;
  title: string;
  category: string;
}

/** A wikilink-graph edge — one per forward `KitLink` on some record in the root. */
export interface KnowledgeGraphEdge {
  source: string;
  target: string;
  kind: string;
  label?: string;
}

export interface KnowledgeGraph {
  /** Pinned graphs include only current records and resolved links. */
  registrationId?: string;
  partial?: boolean;
  edgesTruncated?: boolean;
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
}

/** `GET /api/knowledge/roots/:rootId/graph` — bulk nodes/edges for the
 * wikilink graph pane. File-based-adapter roots only (see the route's doc
 * comment for the Neo4j-connected-root scope note). */
export async function getKnowledgeGraph(
  apiBase: string,
  rootId: string,
  opts?: ClientRequestOptions & { expectedRegistrationId?: string },
): Promise<KnowledgeGraph> {
  const pin = opts?.expectedRegistrationId;
  const query =
    pin === undefined
      ? ''
      : `?expectedRegistrationId=${encodeURIComponent(pin)}`;
  const response = await getJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/graph${query}`,
    opts,
  );
  const graph = await unwrapKnowledgeResponse<KnowledgeGraph>(response);
  if (pin !== undefined && (!pin || graph.registrationId !== pin))
    throw new Error(
      'Unable to verify the source. Refresh sources or update Station.',
    );
  return graph;
}

export interface SearchKnowledgeIndexOptions {
  /** Direct text search. Pass one registration ID or up to 100 in rootIds order.
   * Requires the enabled Scoped recall preview. No query goes to a model. */
  localRegistrationId?: string | string[];
  /** A single ID requires the index. An array opts into text + model search
   * for up to 100 registrations in rootIds order. Only the query goes to the
   * model. On model failure, inspect index.semanticUnavailable. */
  indexedRegistrationId?: string | string[];
  query: string;
  topK?: number;
  rootIds?: string[];
  filter?: Record<string, unknown>;
}

/** `POST /api/knowledge/index/search` response entry — always a re-resolved
 * record's own fields (title/category), never a bare index-hit passthrough
 * (K3's "never treat an index hit as the record" rule). */
export interface KnowledgeSearchResult {
  recordId: string;
  rootId: string;
  score: number;
  title: string;
  excerpt: string;
  category: string;
}

/** What `POST /api/knowledge/index/search` could not answer for the current
 * embedding connection (#2727, #2728). Only roots the caller may read appear. */
export interface KnowledgeSearchIndexReport {
  /** The search actually performed against the selected registrations. */
  mode?: 'local' | 'indexed' | 'hybrid';
  /** The requested model was unavailable. Results are from direct reads. */
  semanticUnavailable?: boolean;
  /** The index has no chunks for any of the selected registrations. */
  emptyIndex?: boolean;
  /** Accessible roots that direct search cannot inspect. */
  skippedRoots?: string[];
  /** Live folders searched only in part because some files could not be read. */
  incompleteRoots?: string[];
  /** Roots indexed by another, or an unknown, embedding generation. Their
   * chunks are never searched until the root is reindexed. */
  staleRoots: Array<{
    rootId: string;
    reason: 'embedding-changed' | 'unknown-generation';
  }>;
  /** Records whose indexed excerpt no longer appears in the record; their
   * hits were withheld. Reindex to recover them. */
  staleRecords: number;
  /** The direct scan or the index refill reached a limit. */
  scanLimitReached: boolean;
}

export interface KnowledgeSearchWithReport {
  results: KnowledgeSearchResult[];
  /** `null` from a server that predates the report. */
  index: KnowledgeSearchIndexReport | null;
}

/** `POST /api/knowledge/index/search` — scope the query with `options.rootIds`.
 * Scoped recall searches Markdown folders live. For unfiltered queries up to
 * 1,024 characters it combines current Kit records with indexed matches.
 * Without an embedder it searches eligible file records by text.
 * With the preview off, a missing embedding connection raises a 400 error.
 * Use `searchKnowledgeIndexWithReport` to learn which roots need a reindex. */
export async function searchKnowledgeIndex(
  apiBase: string,
  options: SearchKnowledgeIndexOptions,
  opts?: ClientRequestOptions,
): Promise<KnowledgeSearchResult[]> {
  return (await searchKnowledgeIndexWithReport(apiBase, options, opts)).results;
}

/** `searchKnowledgeIndex` plus the server's report of stale roots and
 * withheld excerpts, so a caller can say a reindex is needed instead of
 * presenting a short answer as complete. */
export async function searchKnowledgeIndexWithReport(
  apiBase: string,
  options: SearchKnowledgeIndexOptions,
  opts?: ClientRequestOptions,
): Promise<KnowledgeSearchWithReport> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/index/search`,
    'POST',
    // POST because the query travels in the body, not because anything is
    // written. Search can read live records as well as the index. Declared
    // so a deadline miss (embedding a query through a cold provider is exactly
    // the slow call that misses one) is not reported as a possible change to
    // the user's knowledge base.
    { ...opts, readOnly: true },
    options,
  );
  const envelope =
    await unwrapKnowledgeEnvelope<KnowledgeSearchResult[]>(response);
  return {
    results: envelope.data as KnowledgeSearchResult[],
    index: envelope.index ?? null,
  };
}

/**
 * K5 Neo4j graph-view fetchers: the client for the Neo4j-backed graph read/sync
 * routes (`src-server/routes/knowledge/neo4j-graph-routes.ts`), scoped to a
 * synced graph view rather than a graph store. Same envelope + `unwrapKnowledgeResponse`
 * convention as every other `/api/knowledge/*` fetcher in this file. Both
 * routes answer an honest `503` when no Neo4j graph-view connection is
 * registered (or the driver failed to load) — that surfaces here as a thrown
 * `Error` carrying the route's own reason text verbatim (never rewritten to a
 * generic message), so a caller can render it directly as the "not
 * configured" state.
 */

/** `GET /api/knowledge/roots/:rootId/graph/neo4j` — reads whatever the last
 * sync (`syncKnowledgeGraphNeo4j`, below) projected for `rootId` into Neo4j.
 * Shares `KnowledgeGraph`'s node/edge shape with the file-based `getKnowledgeGraph`
 * above — same fields, a different backend the caller opts into. */
export async function getKnowledgeGraphNeo4j(
  apiBase: string,
  rootId: string,
  opts?: ClientRequestOptions,
): Promise<KnowledgeGraph> {
  const response = await getJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/graph/neo4j`,
    opts,
  );
  return unwrapKnowledgeResponse<KnowledgeGraph>(response);
}

/** `POST /api/knowledge/roots/:rootId/graph/neo4j-sync` response — mirrors
 * `src-server/knowledge-store/neo4j-graph-sync.ts`'s `SyncStats` shape (kept as
 * a parallel SDK-owned type rather than importing a server module across the
 * plugin boundary). */
export interface KnowledgeGraphNeo4jSyncStats {
  rootId: string;
  recordsScanned: number;
  linksScanned: number;
  nodesWritten: number;
  nodesUnchanged: number;
  linksWritten: number;
  linksUnchanged: number;
  linksSkippedDangling: number;
}

/** `POST /api/knowledge/roots/:rootId/graph/neo4j-sync` — idempotent sync
 * trigger (content-hash guarded server-side); re-running against unchanged
 * data returns all-`*Unchanged` stats, never a throw for "nothing to do". */
export async function syncKnowledgeGraphNeo4j(
  apiBase: string,
  rootId: string,
  opts?: ClientRequestOptions,
): Promise<KnowledgeGraphNeo4jSyncStats> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(rootId)}/graph/neo4j-sync`,
    'POST',
    opts,
  );
  return unwrapKnowledgeResponse<KnowledgeGraphNeo4jSyncStats>(response);
}

export interface AttachKnowledgeRootProjectInput {
  expectedRoot: KnowledgeStoreRoot;
  projectSlug: string;
  projectId: string;
}
/** Explicitly bind one legacy registration; retained store files are unchanged. */
export async function attachKnowledgeRootProject(
  apiBase: string,
  input: AttachKnowledgeRootProjectInput,
  opts?: ClientRequestOptions,
): Promise<KnowledgeStoreRoot> {
  const response = await mutateJson(
    `${apiBase}/api/knowledge/roots/${encodeURIComponent(input.expectedRoot.id)}/attach-project`,
    'POST',
    opts,
    input,
  );
  return unwrapKnowledgeResponse<KnowledgeStoreRoot>(response);
}

/** Read current caller management capabilities without granting them. */
export async function getKnowledgeSourceCapabilities(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<KnowledgeSourceCapabilities> {
  return unwrapKnowledgeResponse<KnowledgeSourceCapabilities>(
    await getJson(`${apiBase}/api/knowledge/capabilities`, opts),
  );
}
