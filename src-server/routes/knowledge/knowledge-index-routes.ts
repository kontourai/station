/**
 * Explicit rebuild, migration, and search over Knowledge store roots.
 * Resolve the embedder per request so configuration changes are observed.
 * Rebuilds of session-backed roots require the local operator and run through
 * the Station indexer; searches recheck the caller before releasing records.
 *
 * Read-only Markdown folders are always searched live. For indexed roots,
 * search admits only chunks embedded by the current embedder's generation
 * (#2727) and reports readable roots indexed under another one. It returns a
 * cached excerpt only while the re-read record still contains it as a chunk
 * (#2728); a withheld excerpt is counted, never shown. Hits the caller cannot
 * read are refilled from further down the ranking. Validate path-bearing
 * migration input before filesystem work; report an in-progress rebuild as
 * 409 and retain per-root partial failures.
 */
import type {
  IEmbeddingProvider,
  KnowledgeIndexProvider,
} from '@kontourai/station-contracts/knowledge-index';
import {
  type KitRecord,
  type KnowledgeStoreProvider,
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import { knowledgeRootIncarnationKey } from '@kontourai/station-shared/knowledge-root-identity';
import { Hono } from 'hono';
import { knowledgeEmbeddingIdentity } from '../../knowledge-index/embedding-identity.js';
import { chunkIndexRecord } from '../../knowledge-index/index-chunks.js';
import { RebuildInProgressError } from '../../knowledge-index/inflight-guard.js';
import { migratePreIndexKnowledge } from '../../knowledge-index/migrate-pre-index-knowledge.js';
import { isSafePathSegment } from '../../knowledge-index/path-safety.js';
import { CONVERSATION_ROOT_ID } from '../../knowledge-store/adapters/conversation-store.js';
import {
  knowledgeRootReadKind,
  SESSION_BACKED_BUILD_FORBIDDEN_ERROR,
} from '../../knowledge-store/session-backed-roots.js';
import {
  canReadDirectly,
  isCurrentKnowledgeRecord,
  localRecall,
  mergeRecallHits,
} from '../../services/knowledge/local-recall.js';
import {
  fuseRecallHits,
  matchesRecallEvidence,
  recallQuery,
} from '../../services/knowledge/recall-ranking.js';
import { errorMessage } from '../schemas/schemas.js';
import { projectKnowledgePersistenceError } from './knowledge-persistence-errors.js';
import { MEMORY_PREVIEW_DISABLED } from './memory-routes.js';

interface KnowledgeIndexRouteDeps {
  store: KnowledgeStoreProvider;
  previewDisabledForRoot?: (rootId: string) => boolean;
  indexProvider: KnowledgeIndexProvider;
  scopedRecallEnabled?: () => boolean;
  /** Station home dir — the root both pre-index trees and K2 store roots hang off
   * (`migratePreIndexKnowledge`'s `dataDir`). */
  dataDir: string;
  /** Resolved fresh on every request — see module doc. */
  getEmbedder: () => IEmbeddingProvider | null;
  /** The automatic path binds every outgoing chunk to live consent. */
  automaticConversations?: { captureSearchPermission(): () => boolean };
  /**
   * Runs index building (rebuild, migration) as the Station's own background
   * reader, never as the caller. The index is shared: rebuilding a
   * session-backed root as a caller who reads only part of it would drop
   * everyone else's hits. Every search re-reads each hit as its own caller.
   * Defaults to running as-is.
   */
  runAsIndexer?: <T>(build: () => Promise<T>) => Promise<T>;
  /**
   * Whether this request may build a session-backed (conversation-store)
   * root's index: only the local operator. Absent, no request may. Other
   * roots are unaffected.
   */
  mayBuildSessionBackedRoot?: (request: Request) => boolean;
  mayBuildPrivateRoot?: (
    request: Request,
    root: KnowledgeStoreRoot,
  ) => boolean | Promise<boolean>;
  /**
   * #2377 slice B: whether this request may see a search hit from `root`,
   * decided BEFORE the record is read (a hit carries its title and excerpt).
   * The index is Station-wide; a conversation-backed root re-reads each
   * record as the caller, but a Project or personal root's records are not
   * per-caller, so a station-control agent needs its session owner's access
   * to the root's scope. Absent: every root passes, as before.
   */
  mayReadHitRoot?: (
    request: Request,
    root: KnowledgeStoreRoot,
  ) => boolean | Promise<boolean>;
  guardReadResponse?: (
    request: Request,
    roots: readonly KnowledgeStoreRoot[],
    response: Response,
    chatPermission?: () => boolean,
  ) => Promise<Response>;
}

interface RebuildRootReport {
  rootId: string;
  status: 'ok' | 'error';
  records?: number;
  chunks?: number;
  error?: string;
}

const NO_EMBEDDER_ERROR =
  'No embedding provider connection is configured — enable one before rebuilding or migrating the knowledge index';

/** The machine code on every "no usable embedding provider" 400 (#5915).
 * Callers branch on this code, never on `NO_EMBEDDER_ERROR`'s words, so the
 * sentence can be reworded without breaking them. */
const NO_EMBEDDING_PROVIDER_CODE = 'no_embedding_provider';

const NO_EMBEDDER_REFUSAL = {
  success: false,
  code: NO_EMBEDDING_PROVIDER_CODE,
  error: NO_EMBEDDER_ERROR,
} as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matching control characters to reject them from rootId
const ROOT_ID_CONTROL_CHAR_PATTERN = /[\x00-\x1f]/;

/** A `rootId` never reaches a filesystem path (see module doc), but still must be a
 * plausible, non-empty identifier — reject control characters and absurd lengths. */
function isPlausibleRootId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 300 &&
    !ROOT_ID_CONTROL_CHAR_PATTERN.test(value)
  );
}

interface SearchIndexBody {
  localRegistrationId?: unknown;
  indexedRegistrationId?: unknown;
  query?: unknown;
  topK?: unknown;
  rootIds?: unknown;
  filter?: unknown;
}

/** `POST /index/search` response entry — always a re-resolved record's own fields
 * (title/category), never a bare `KnowledgeIndexHit` passthrough (module doc). */
interface KnowledgeSearchResult {
  recordId: string;
  rootId: string;
  score: number;
  title: string;
  excerpt: string;
  category: string;
}

/** `POST /index/search` sibling of `data`: what the index could not answer
 * for the current embedder. Only roots this caller may read are named. */
interface KnowledgeSearchIndexReport {
  /** Roots holding chunks from another, or an unknown, embedding generation.
   * Their chunks are never searched; rebuild the root to recover them. */
  staleRoots: Array<{
    rootId: string;
    reason: 'embedding-changed' | 'unknown-generation';
  }>;
  /** Readable records whose indexed excerpt is no longer in the record. */
  staleRecords: number;
  skippedRoots?: string[];
  incompleteRoots?: string[];
  /** Either the text scan or the index refill reached its limit. */
  scanLimitReached: boolean;
}

const DEFAULT_SEARCH_TOP_K = 10;
const MAX_SEARCH_TOP_K = 50;
/** How far down the ranking a search may read to refill hits it withheld. */
const MAX_SEARCH_SCAN = 1000;

function isPlausibleRootIdArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => isPlausibleRootId(v));
}

// Pair registrations before consulting the registry. Its enumeration order
// need not match the source order in the request.
function registrationPins(rootIds: string[] | undefined, input: unknown) {
  const ids = Array.isArray(input) ? input : [input];
  if (
    !rootIds?.length ||
    rootIds.length > 100 ||
    rootIds.length !== ids.length ||
    new Set(rootIds).size !== rootIds.length ||
    !isPlausibleRootIdArray(ids) ||
    ids.some((id) => !id.trim())
  )
    return null;
  return new Map(rootIds.map((id, i) => [id, ids[i]]));
}

function isPlainFilterObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createKnowledgeIndexRoutes(deps: KnowledgeIndexRouteDeps) {
  const app = new Hono();

  // POST /index/rebuild — body: { rootId?: string } (omitted = every registered root).
  // Drops and re-derives the index partition for each targeted root via
  // `indexProvider.rebuildRoot`, which walks the K2 store's records from scratch —
  // never a read from anything the index itself already holds.
  const runAsIndexer =
    deps.runAsIndexer ?? (<T>(build: () => Promise<T>) => build());
  app.post('/index/rebuild', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        rootId?: unknown;
      };
      if (body.rootId !== undefined && !isPlausibleRootId(body.rootId)) {
        return c.json({ success: false, error: 'Invalid rootId' }, 400);
      }
      const requestedRootId =
        typeof body.rootId === 'string' && body.rootId.length > 0
          ? body.rootId
          : undefined;
      if (requestedRootId && deps.previewDisabledForRoot?.(requestedRootId))
        return c.json(MEMORY_PREVIEW_DISABLED, 404);
      const embedder = deps.getEmbedder();
      if (!embedder) return c.json(NO_EMBEDDER_REFUSAL, 400);
      const rootIds = requestedRootId
        ? [requestedRootId]
        : (await deps.store.listRoots()).map((root) => root.id);

      const privateRoots = new Map<string, KnowledgeStoreRoot>();
      const snapshots = new Map<string, KnowledgeStoreRoot>();
      const selectedRootIds: string[] = [];
      const isOperator = deps.mayBuildSessionBackedRoot?.(c.req.raw) ?? false;
      for (const rootId of rootIds) {
        const kind = await knowledgeRootReadKind(deps.store, rootId);
        if (kind === 'session-backed' && !isOperator)
          return c.json(
            { success: false, error: SESSION_BACKED_BUILD_FORBIDDEN_ERROR },
            403,
          );
        if (
          deps.automaticConversations &&
          (kind === 'session-backed' || rootId === CONVERSATION_ROOT_ID)
        ) {
          if (requestedRootId)
            return c.json(
              { success: false, error: 'Past chats update automatically.' },
              409,
            );
          continue;
        }
        if (kind === 'author-private') {
          const root = await deps.store.getRoot(rootId);
          if (
            !isOperator ||
            !root ||
            root.readPolicy?.kind !== 'author-private' ||
            !deps.mayBuildPrivateRoot ||
            !(await deps.mayBuildPrivateRoot(c.req.raw, root))
          ) {
            if (requestedRootId)
              return c.json(
                { success: false, error: 'Knowledge root access denied.' },
                403,
              );
            continue;
          }
          if (!deps.store.withRootRevision)
            return c.json(
              {
                success: false,
                error: 'Knowledge root revision is unavailable.',
              },
              503,
            );
          privateRoots.set(rootId, root);
          snapshots.set(rootId, root);
        } else {
          const root = await deps.store.getRoot(rootId);
          if (root?.adapterId === MARKDOWN_FOLDER_ADAPTER_ID) {
            if (requestedRootId)
              return c.json(
                { success: false, error: 'Knowledge root cannot be indexed.' },
                400,
              );
            continue;
          }
          if (root?.readPolicy !== undefined) {
            if (requestedRootId)
              return c.json(
                { success: false, error: 'Knowledge root access denied.' },
                403,
              );
            continue;
          }
          if (root) snapshots.set(rootId, root);
        }
        selectedRootIds.push(rootId);
      }

      if (
        selectedRootIds.length > 0 &&
        deps.store.withRootRevision &&
        !deps.indexProvider.supportsRootRevision
      )
        return c.json(
          {
            success: false,
            error: 'Knowledge index revision support is unavailable.',
          },
          503,
        );

      const roots: RebuildRootReport[] = [];
      for (const rootId of selectedRootIds) {
        const expected = privateRoots.get(rootId);
        if (
          !expected &&
          (await knowledgeRootReadKind(deps.store, rootId)) === 'author-private'
        ) {
          if (requestedRootId)
            return c.json(
              { success: false, error: 'Knowledge root access denied.' },
              403,
            );
          continue;
        }
        if (expected) {
          const current = await deps.store.getRoot(rootId);
          if (
            !current ||
            knowledgeRootIncarnationKey(current) !==
              knowledgeRootIncarnationKey(expected) ||
            !deps.mayBuildPrivateRoot ||
            !(await deps.mayBuildPrivateRoot(c.req.raw, current))
          ) {
            if (requestedRootId)
              return c.json(
                { success: false, error: 'Knowledge root access denied.' },
                403,
              );
            privateRoots.delete(rootId);
            continue;
          }
        }
        try {
          const snapshot = snapshots.get(rootId);
          const withRootRevision: Parameters<
            KnowledgeIndexProvider['rebuildRoot']
          >[1]['withRootRevision'] =
            snapshot && deps.store.withRootRevision
              ? (operation) =>
                  deps.store.withRootRevision!(snapshot, async (adapter) => {
                    if (
                      expected &&
                      (!deps.mayBuildPrivateRoot ||
                        !(await deps.mayBuildPrivateRoot(c.req.raw, expected)))
                    )
                      throw new Error('Knowledge root access ended.');
                    return operation(adapter);
                  })
              : undefined;
          const result = await runAsIndexer(() =>
            deps.indexProvider.rebuildRoot(rootId, {
              store: deps.store,
              embedder,
              withRootRevision,
            }),
          );
          roots.push({
            rootId,
            status: 'ok',
            records: result.records,
            chunks: result.chunks,
          });
        } catch (e: unknown) {
          const current = await deps.store.getRoot(rootId);
          if (
            (expected || current?.readPolicy !== undefined) &&
            (!current ||
              !expected ||
              knowledgeRootIncarnationKey(current) !==
                knowledgeRootIncarnationKey(expected) ||
              !deps.mayBuildPrivateRoot ||
              !(await deps.mayBuildPrivateRoot(c.req.raw, current)))
          ) {
            if (requestedRootId)
              return c.json(
                { success: false, error: 'Knowledge root access denied.' },
                403,
              );
            privateRoots.delete(rootId);
            continue;
          }
          // A racing concurrent rebuild for this SAME root aborts the whole request
          // with 409 (caught by the outer catch below) rather than being downgraded
          // to a per-root error — the caller should retry the whole request, not
          // treat this root as merely "failed".
          if (e instanceof RebuildInProgressError) throw e;
          roots.push({ rootId, status: 'error', error: errorMessage(e) });
        }
      }

      // Partial-failure honesty (code-review MED-3): a per-root failure is reported
      // alongside every root that DID succeed with a 200, rather than discarding
      // completed work's report on the first failure. Only a wholly-failed request
      // (every targeted root errored) is a genuine 500.
      const whollyFailed =
        roots.length > 0 && roots.every((r) => r.status === 'error');
      const response = whollyFailed
        ? c.json(
            {
              success: false,
              error: 'All root rebuilds failed',
              data: { roots },
            },
            500,
          )
        : c.json({ success: true, data: { roots } });
      return deps.guardReadResponse && privateRoots.size
        ? deps.guardReadResponse(
            c.req.raw,
            [...privateRoots.values()],
            response,
          )
        : response;
    } catch (e: unknown) {
      if (e instanceof RebuildInProgressError) {
        return c.json({ success: false, error: e.message }, 409);
      }
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  // Indexed searches embed the query, then re-read each matching record.
  // Live folders take a separate, bounded text path even on a connected host.
  app.post('/index/search', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as SearchIndexBody;

      if (typeof body.query !== 'string' || body.query.trim().length === 0) {
        return c.json({ success: false, error: 'Invalid query' }, 400);
      }

      let topK = DEFAULT_SEARCH_TOP_K;
      if (body.topK !== undefined) {
        if (
          typeof body.topK !== 'number' ||
          !Number.isInteger(body.topK) ||
          body.topK <= 0 ||
          body.topK > MAX_SEARCH_TOP_K
        ) {
          return c.json({ success: false, error: 'Invalid topK' }, 400);
        }
        topK = body.topK;
      }

      let rootIds: string[] | undefined;
      if (body.rootIds !== undefined) {
        if (!isPlausibleRootIdArray(body.rootIds)) {
          return c.json({ success: false, error: 'Invalid rootIds' }, 400);
        }
        rootIds = body.rootIds;
      }

      if (rootIds?.some((id) => deps.previewDisabledForRoot?.(id)))
        return c.json(MEMORY_PREVIEW_DISABLED, 404);
      const scoped = deps.scopedRecallEnabled?.() === true;
      const chatPermission =
        deps.automaticConversations?.captureSearchPermission();
      const directWithoutModel =
        deps.automaticConversations && !deps.getEmbedder();
      const local = body.localRegistrationId !== undefined;
      const requestedHybrid = Array.isArray(body.indexedRegistrationId);
      const indexed =
        !requestedHybrid && body.indexedRegistrationId !== undefined;
      const pinned = local || indexed || requestedHybrid;
      if (pinned && !scoped)
        return c.json(
          {
            success: false,
            code: 'feature_preview_disabled',
            previewId: 'scoped-recall',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
            error:
              'Enable Scoped recall in Settings → Advanced → Feature previews.',
          },
          404,
        );
      const pins = pinned
        ? registrationPins(
            rootIds,
            local ? body.localRegistrationId : body.indexedRegistrationId,
          )
        : null;
      if (pinned && (!pins || (local && (indexed || requestedHybrid))))
        return c.json(
          { success: false, error: 'Choose matching registered sources.' },
          400,
        );
      let filter: Record<string, unknown> | undefined;
      if (body.filter !== undefined) {
        if (!isPlainFilterObject(body.filter)) {
          return c.json({ success: false, error: 'Invalid filter' }, 400);
        }
        filter = body.filter;
      }
      const localError =
        filter && Object.keys(filter).length > 0
          ? 'Local search does not support filters.'
          : body.query.length > 1024
            ? 'Use at most 1,024 characters for local search.'
            : undefined;

      if (requestedHybrid && localError)
        return c.json({ success: false, error: localError }, 400);
      // SQLite treats [] like an omitted filter. An explicit empty
      // selection must never reach the model or become a global search.
      const emptySearch = () =>
        c.json({
          success: true,
          data: [],
          index: {
            ...(scoped && { mode: 'local', skippedRoots: [] }),
            staleRoots: [],
            staleRecords: 0,
            scanLimitReached: false,
          },
        });
      if (rootIds?.length === 0) return emptySearch();
      const selectReadableRoots = scoped || !!deps.automaticConversations;
      let embedder = selectReadableRoots ? null : deps.getEmbedder();
      let folders: KnowledgeStoreRoot[] = [];
      const query = body.query;
      const rootReadable = new Map<string, boolean>();
      const visibleRoots = new Map<string, KnowledgeStoreRoot>();
      const chatGrantEnded = () =>
        visibleRoots.has(CONVERSATION_ROOT_ID) &&
        chatPermission &&
        !chatPermission();
      const deliver = (response: Response) =>
        deps.guardReadResponse
          ? deps.guardReadResponse(
              c.req.raw,
              [...visibleRoots.values()],
              response,
              visibleRoots.has(CONVERSATION_ROOT_ID)
                ? chatPermission
                : undefined,
            )
          : response;
      const mayReadRoot = async (rootId: string): Promise<boolean> => {
        if (scoped) {
          const root = visibleRoots.get(rootId);
          return !!root && root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID;
        }
        let readable = rootReadable.get(rootId);
        if (readable === undefined) {
          const root = await deps.store.getRoot(rootId);
          // An unregistered root decides nothing: fail closed.
          readable =
            !!root &&
            root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID &&
            (!deps.mayReadHitRoot ||
              (await deps.mayReadHitRoot(c.req.raw, root)));
          if (readable && root) visibleRoots.set(rootId, root);
          rootReadable.set(rootId, readable);
        }
        return readable;
      };

      if (!selectReadableRoots && embedder && rootIds?.length) {
        // A client can retain a folder selection across preview changes.
        // Treat disabled folders exactly like absent roots, without sending
        // a folder-only query to the model or widening it to the whole index.
        const requested = new Set(rootIds);
        rootIds = (await deps.store.listRoots())
          .filter(
            (root) =>
              requested.has(root.id) &&
              root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID,
          )
          .map((root) => root.id);
        if (!rootIds.length) return emptySearch();
      }
      const direct = async (report?: {
        semanticUnavailable?: true;
        emptyIndex?: true;
        staleRoots?: KnowledgeSearchIndexReport['staleRoots'];
      }) => {
        const roots = [...visibleRoots.values()];
        if (localError)
          return c.json({ success: false, error: localError }, 400);
        const result = await localRecall(
          deps.store,
          roots,
          query,
          topK,
          c.req.raw.signal,
        ).catch(() => null);
        if (chatGrantEnded()) return emptySearch();
        if (
          !result ||
          (scoped && !deps.scopedRecallEnabled?.()) ||
          ((folders.length || pinned) &&
            roots.length === result.index.skippedRoots.length)
        )
          return c.json(
            {
              success: false,
              error: 'Local search is unavailable. Check the selected sources.',
            },
            503,
          );
        const response = c.json({
          success: true,
          data: result.data,
          index: { ...result.index, ...report },
        });
        return deliver(response);
      };
      if (selectReadableRoots) {
        const requested = rootIds ? new Set(rootIds) : undefined;
        for (const root of await deps.store.listRoots()) {
          if (
            !scoped &&
            ((directWithoutModel && !canReadDirectly(root)) ||
              root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID)
          )
            continue;
          if (requested && !requested.has(root.id)) continue;
          if (deps.previewDisabledForRoot?.(root.id)) continue;
          if (
            !deps.mayReadHitRoot ||
            (await deps.mayReadHitRoot(c.req.raw, root))
          )
            visibleRoots.set(root.id, root);
        }
        const roots = [...visibleRoots.values()];
        if (
          pins &&
          (roots.length !== pins.size ||
            roots.some(
              (root) =>
                pins.get(root.id) !== root.registrationId ||
                root.readPolicy ||
                root.adapterId === 'conversation-store' ||
                (requestedHybrid && !canReadDirectly(root)),
            ))
        )
          return c.json(
            {
              success: false,
              error: 'Source changed or unavailable. Refresh your sources.',
            },
            409,
          );
        folders = roots.filter(
          (root) => root.adapterId === MARKDOWN_FOLDER_ADAPTER_ID,
        );
        if (indexed && folders.length)
          return c.json(
            { success: false, error: 'Use text search for a Markdown folder.' },
            400,
          );
        rootIds = roots
          .filter((root) => root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID)
          .map((root) => root.id);
        // sqlite-vec treats an empty root list as an unfiltered search. Never
        // send a folder-only query to the embedding connection.
        if (!rootIds.length && !scoped) return emptySearch();
        if (!local && !directWithoutModel && rootIds.length)
          embedder = deps.getEmbedder();
        if (indexed && !embedder)
          return c.json(
            {
              success: false,
              error: 'Choose a search model to use the index.',
            },
            503,
          );
        if (!embedder)
          return direct(
            requestedHybrid && rootIds.length
              ? { semanticUnavailable: true }
              : undefined,
          );
      }
      if (!embedder) return c.json(NO_EMBEDDER_REFUSAL, 400);
      // Agent and CLI searches use both rankings when the current host can
      // lease direct reads. Filters and explicit index requests stay strict.
      const directRoots = [...visibleRoots.values()].filter(canReadDirectly);
      const hybrid =
        requestedHybrid ||
        (scoped &&
          !pinned &&
          !localError &&
          !!deps.store.withRootRevision &&
          directRoots.some(
            (root) => root.adapterId !== MARKDOWN_FOLDER_ADAPTER_ID,
          ));
      const generations = await deps.indexProvider.generations?.(rootIds);
      if (hybrid && generations?.length === 0)
        return direct({ emptyIndex: true });
      if (indexed && generations?.length === 0) {
        const response = c.json({
          success: true,
          data: [],
          index: {
            mode: 'indexed',
            emptyIndex: true,
            staleRoots: [],
            staleRecords: 0,
            scanLimitReached: false,
          },
        });
        return deliver(response);
      }
      const embeddingIdentity = knowledgeEmbeddingIdentity(embedder);
      const staleRoots: KnowledgeSearchIndexReport['staleRoots'] = [];
      for (const generation of generations ?? []) {
        if (generation.embeddingIdentity === embeddingIdentity) continue;
        if (staleRoots.some((stale) => stale.rootId === generation.rootId)) {
          continue;
        }
        // Leftover chunks of a removed root are not a rebuild the caller can do.
        if (!(await deps.store.getRoot(generation.rootId))) continue;
        if (!(await mayReadRoot(generation.rootId))) continue;
        staleRoots.push({
          rootId: generation.rootId,
          reason:
            generation.embeddingIdentity === null
              ? 'unknown-generation'
              : 'embedding-changed',
        });
      }

      // A model swap can change vector width, making even an empty lookup
      // against the old table invalid. Preserve live hits without embedding.
      if (
        hybrid &&
        generations &&
        !generations.some(
          (generation) => generation.embeddingIdentity === embeddingIdentity,
        )
      )
        return direct({ staleRoots });

      // The generation read can outlive a chat-search grant. Recheck before
      // sending a query that includes chats, even in a mixed selection.
      if (chatPermission && rootIds?.includes(CONVERSATION_ROOT_ID)) {
        const root = visibleRoots.get(CONVERSATION_ROOT_ID);
        if (
          !root ||
          (deps.mayReadHitRoot && !(await deps.mayReadHitRoot(c.req.raw, root)))
        )
          return emptySearch();
        const current = await deps.store.getRoot(CONVERSATION_ROOT_ID);
        if (
          !current ||
          knowledgeRootIncarnationKey(current) !==
            knowledgeRootIncarnationKey(root) ||
          !chatPermission()
        )
          return emptySearch();
      }
      c.req.raw.signal.throwIfAborted();
      let vector: number[];
      try {
        [vector] = await embedder.embed([query]);
        if (
          hybrid &&
          (!vector ||
            vector.length !== embedder.dimensions() ||
            !vector.every(Number.isFinite))
        )
          return direct({ semanticUnavailable: true, staleRoots });
      } catch (error) {
        // Only the optional model may fail over. Authorization, cancellation,
        // index reads and record verification still fail closed.
        if (!hybrid || c.req.raw.signal.aborted) throw error;
        return direct({ semanticUnavailable: true, staleRoots });
      }
      const resolvedAdapters = new Map<
        string,
        Awaited<ReturnType<KnowledgeStoreProvider['adapterFor']>>
      >();
      // One read per record per request, however many of its chunks match.
      const currentRecords = new Map<
        string,
        { record: KitRecord; chunks: Set<string> } | null
      >();
      const staleRecordKeys = new Set<string>();
      const scopedQuery = hybrid ? recallQuery(query) : undefined;
      const foundRecords = new Set<string>();
      const results: KnowledgeSearchResult[] = [];
      let scanned = 0;
      let fetchK = topK;
      let scanLimitReached = false;
      // Withheld hits (unreadable root, missing record, stale excerpt) must
      // not shrink the answer: read further down the ranking until topK
      // results are found, the index runs out, or the scan bound is hit.
      for (;;) {
        const hits = await deps.indexProvider.search(vector, {
          topK: fetchK,
          rootIds,
          filter,
          embeddingIdentity,
        });
        for (; scanned < hits.length && results.length < topK; scanned += 1) {
          const hit = hits[scanned];
          if (!(await mayReadRoot(hit.rootId))) continue;
          let adapter = resolvedAdapters.get(hit.rootId);
          if (!adapter) {
            try {
              adapter = await deps.store.adapterFor(hit.rootId);
            } catch {
              continue; // root no longer registered — drop this hit, not the whole search.
            }
            resolvedAdapters.set(hit.rootId, adapter);
          }

          const recordKey = JSON.stringify([hit.rootId, hit.recordId]);
          let current = currentRecords.get(recordKey);
          if (current === undefined) {
            const record = await adapter.get(hit.recordId);
            current = record
              ? {
                  record,
                  chunks: new Set(chunkIndexRecord(hit.rootId, record.body)),
                }
              : null;
            currentRecords.set(recordKey, current);
          }
          if (!current) continue; // K3's "never treat a hit as the record" rule — module doc.
          const { record } = current;
          if (scoped && !isCurrentKnowledgeRecord(record)) continue;
          // The excerpt is current only while the record still produces it.
          if (!current.chunks.has(hit.text)) {
            staleRecordKeys.add(recordKey);
            continue;
          }

          if (scopedQuery) {
            if (
              foundRecords.has(recordKey) ||
              !matchesRecallEvidence(scopedQuery, record, hit.text)
            )
              continue;
            foundRecords.add(recordKey);
          }
          results.push({
            recordId: hit.recordId,
            rootId: hit.rootId,
            score: hit.score,
            title: record.title,
            excerpt: hit.text,
            category: record.category,
          });
        }
        if (results.length >= topK || hits.length < fetchK) break;
        if (fetchK >= MAX_SEARCH_SCAN) {
          scanLimitReached = true;
          break;
        }
        fetchK = Math.min(fetchK * 4, MAX_SEARCH_SCAN);
      }

      const index: KnowledgeSearchIndexReport = {
        staleRoots,
        staleRecords: staleRecordKeys.size,
        scanLimitReached,
      };
      let data = results;
      if (hybrid || folders.length) {
        // A filter belongs to the index. Never return an unfiltered file hit.
        if (localError) {
          index.skippedRoots = folders.map((root) => root.id);
        } else {
          const batch = await localRecall(
            deps.store,
            hybrid ? directRoots : folders,
            query,
            topK,
            c.req.raw.signal,
          );
          index.scanLimitReached ||= batch.index.scanLimitReached;
          index.skippedRoots = batch.index.skippedRoots;
          index.incompleteRoots = batch.index.incompleteRoots;
          data = hybrid
            ? fuseRecallHits(
                results.filter(
                  (hit) => !batch.index.skippedRoots.includes(hit.rootId),
                ),
                batch.data,
                topK,
              )
            : mergeRecallHits(results, batch.data, topK);
        }
      }
      if (chatGrantEnded()) return emptySearch();
      if (scoped && !deps.scopedRecallEnabled?.())
        return c.json(
          { success: false, error: 'Scoped recall is no longer available.' },
          409,
        );
      const response = c.json({
        success: true,
        data,
        index:
          indexed || hybrid
            ? { ...index, mode: hybrid ? 'hybrid' : 'indexed' }
            : index,
      });
      return deliver(response);
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  // POST /migrate — body: { projectSlug?: string } (omitted = every pre-index
  // namespace found under `{dataDir}/projects`). Delegates entirely to the
  // non-destructive migration core (`migratePreIndexKnowledge`) — this route never
  // touches the pre-index vectordb/per-project-knowledge directory trees itself.
  app.post('/migrate', async (c) => {
    try {
      const embedder = deps.getEmbedder();
      if (!embedder) {
        return c.json(NO_EMBEDDER_REFUSAL, 400);
      }

      const body = (await c.req.json().catch(() => ({}))) as {
        projectSlug?: unknown;
      };
      if (
        body.projectSlug !== undefined &&
        !isSafePathSegment(body.projectSlug)
      ) {
        return c.json({ success: false, error: 'Invalid projectSlug' }, 400);
      }
      const projectSlug =
        typeof body.projectSlug === 'string' && body.projectSlug.length > 0
          ? body.projectSlug
          : undefined;

      // Migration may reuse a root at its managed destination. Its owner
      // refuses a private registration and uses the registration lease when available.
      const result = await migratePreIndexKnowledge(
        {
          dataDir: deps.dataDir,
          store: deps.store,
          indexProvider: deps.indexProvider,
          embedder,
        },
        { projectSlug },
      );

      // Partial-failure honesty (code-review MED-3): a wholly-failed migration (at
      // least one namespace was attempted and every attempted namespace errored) is
      // a genuine 500; any run with at least one successful namespace is a 200,
      // with the per-namespace breakdown available in `data.namespaceResults`.
      const whollyFailed =
        result.namespaceResults.length > 0 &&
        result.namespaceResults.every((r) => r.status === 'error');
      if (whollyFailed) {
        return c.json(
          {
            success: false,
            error: 'Pre-index knowledge migration failed',
            data: result,
          },
          500,
        );
      }

      return c.json({ success: true, data: result });
    } catch (e: unknown) {
      if (e instanceof RebuildInProgressError) {
        return c.json({ success: false, error: e.message }, 409);
      }
      const persistence = projectKnowledgePersistenceError(e);
      if (persistence) {
        return c.json(
          { success: false, error: persistence.error },
          persistence.status,
        );
      }
      return c.json(
        { success: false, error: 'Pre-index knowledge migration failed' },
        500,
      );
    }
  });

  return app;
}
