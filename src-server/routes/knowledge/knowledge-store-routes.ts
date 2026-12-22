/**
 * K4 onboarding routes — thin delegations onto the K2 `KnowledgeStoreProvider`
 * seam (`docs/design/knowledge-foundation.md`'s K4 section): list/create/validate
 * roots and list registered adapters. No route here touches `src-server/
 * knowledge-index/*` (K3 internals) — this file only ever calls through
 * `KnowledgeStoreProvider`'s own public methods.
 *
 * Input validation (SEC-1, mirroring `knowledge-index-routes.ts`'s exact
 * convention): a `project`-scope `projectSlug` reaches a filesystem join (the
 * server-defaulted project store path, `{dataDir}/projects/<slug>/knowledge-store`)
 * so it is validated via `../knowledge-index/path-safety.ts`'s `isSafePathSegment`
 * BEFORE that join happens, returning 400 rather than letting a traversal-shaped
 * slug (e.g. `../../evil`) reach `node:path.join`. `adapterId` is validated against
 * `store.listAdapters()` before `createRoot` is called (400 on unknown adapter) —
 * the same honesty bar `knowledge-index-routes.ts` already sets for `rootId`/
 * `projectSlug`.
 *
 * Dishonest-validation stop-short risk (binding): `POST /roots/validate` returns
 * `store.validateRootForAdapter(...)`'s `{ ok, reason? }` verbatim — this route
 * never rewrites, summarizes, or replaces the adapter's own `reason` string with a
 * generic message. `POST /roots` closes the same gap for every caller (K4 code-review
 * MEDIUM finding, not just the one UI flow that already re-validated on its own before
 * connecting): it calls `validateRootForAdapter` itself before `createRoot` and
 * returns 400 with the adapter's own `reason` on `ok:false` — an adapter with no
 * `validateRoot` hook (e.g. kit-default-store) always reports `{ ok: true }`, so this
 * never rejects a not-yet-existing default personal/project path for that adapter; only
 * an adapter that actually declares a validation hook (e.g. kit-obsidian-store, which
 * rejects a missing/empty target directory) can ever produce a 400 here.
 *
 * SEC-K4-1 (LOW, accepted): an explicit `storeRoot` override is deliberately
 * scope-agnostic — a `project`-scope create may target any absolute path the caller
 * supplies, not just a path under that project. This is intentional, matching Station's
 * existing local-first model (the same trust boundary as the filesystem-browse routes
 * and a project's own `workingDirectory`, both of which already accept an arbitrary
 * local path): once a caller can reach these routes at all, no server-side sandboxing
 * happens to already exist for local filesystem targets, so per-scope path confinement
 * would be a new invariant, not a restoration of one that exists elsewhere in this
 * codebase.
 */

import { basename, join } from 'node:path';
import type {
  KnowledgeRootScope,
  KnowledgeStoreProvider,
  KnowledgeStoreRoot,
  KnowledgeStoreRootView,
} from '@kontourai/station-contracts/knowledge-store';
import { MARKDOWN_FOLDER_ADAPTER_ID } from '@kontourai/station-contracts/knowledge-store';
import { type Context, Hono } from 'hono';
import { parseKnowledgeStoreRoots } from '../../domain/file-storage-schemas.js';
import { FileStorageConflictError } from '../../domain/project-file-transactions.js';
import { isSafePathSegment } from '../../knowledge-index/path-safety.js';
import { CONVERSATION_STORE_ADAPTER_ID } from '../../knowledge-store/adapters/conversation-store.js';
import { MEMORY_ADAPTER_ID } from '../../knowledge-store/memory-root.js';
import {
  KNOWLEDGE_ROOT_NOT_FOUND_ERROR,
  RUNTIME_ROOT_DELETE_FORBIDDEN_ERROR,
} from '../../knowledge-store/session-backed-roots.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { expandTilde } from '../../utils/paths.js';
import { errorMessage, param } from '../schemas/schemas.js';

interface KnowledgeStoreRouteDeps {
  scopedRecallEnabled?: () => boolean;
  store: KnowledgeStoreProvider;
  mayReadRoot?: (
    request: Request,
    root: KnowledgeStoreRoot,
  ) => boolean | Promise<boolean>;
  mayManageRoot?: (
    request: Request,
    root: KnowledgeStoreRoot,
  ) => boolean | Promise<boolean>;
  mayRegisterRoot?: (request: Request) => boolean | Promise<boolean>;
  mayValidateRoot?: (request: Request) => boolean;
  guardReadResponse?: (
    request: Request,
    roots: readonly KnowledgeStoreRoot[],
    response: Response,
  ) => Promise<Response>;
  /** Station home dir — same accessor `knowledge-index-routes.ts` already uses
   * (`context.configLoader.getProjectHomeDir()`). */
  dataDir: string;
  projectIdForSlug?: (slug: string) => string | undefined;
}

interface CreateRootBody {
  scope?: unknown;
  expectedProjectId?: unknown;
  expectedFolderIdentity?: unknown;
  adapterId?: unknown;
  storeRoot?: unknown;
  displayName?: unknown;
}

interface ValidateRootBody {
  adapterId?: unknown;
  storeRoot?: unknown;
}

function isKnownScope(value: unknown): value is KnowledgeRootScope {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { kind?: unknown }).kind;
  if (kind === 'personal') return true;
  if (kind === 'project') {
    return typeof (value as { projectSlug?: unknown }).projectSlug === 'string';
  }
  return false;
}

function defaultDisplayName(scope: KnowledgeRootScope): string {
  return scope.kind === 'personal'
    ? 'Personal knowledge store'
    : `${scope.projectSlug} knowledge store`;
}

export function createKnowledgeStoreRoutes(deps: KnowledgeStoreRouteDeps) {
  const app = new Hono();

  app.get('/capabilities', async (c) => {
    const canManageSources = Boolean(await deps.mayRegisterRoot?.(c.req.raw));
    return c.json({
      success: true,
      data: {
        canManageSources,
        canAttachLegacy:
          canManageSources &&
          typeof deps.store.attachRootToProject === 'function',
        canCheckHostPaths: Boolean(deps.mayValidateRoot?.(c.req.raw)),
      },
    });
  });

  // Public listing keeps registration metadata separate from the host path.
  app.get('/roots', async (c) => {
    try {
      const roots = await deps.store.listRoots();
      const mayReadRoot = deps.mayReadRoot;
      const visible = mayReadRoot
        ? await Promise.all(roots.map((root) => mayReadRoot(c.req.raw, root)))
        : undefined;
      const visibleRoots = visible
        ? roots.filter((_, index) => visible[index])
        : roots;
      const canReadPaths = await deps.mayRegisterRoot?.(c.req.raw);
      const data: KnowledgeStoreRootView[] = canReadPaths
        ? visibleRoots
        : visibleRoots.map(({ storeRoot: _storeRoot, ...root }) => root);
      const response = c.json({ success: true, data }, 200, {
        'Cache-Control': 'private, no-store',
      });
      return deps.guardReadResponse
        ? deps.guardReadResponse(c.req.raw, visibleRoots, response)
        : response;
    } catch {
      return c.json(
        { success: false, error: 'Knowledge libraries could not be loaded.' },
        500,
      );
    }
  });

  // GET /adapters — id/displayName only; never leak adapter internals
  // (`create`/`validateRoot` function references are dropped by this mapping).
  app.get('/adapters', async (c) => {
    try {
      // The conversation-store adapter backs only the runtime-registered
      // conversation root; it is not user-selectable (see POST /roots).
      const adapters = deps.store
        .listAdapters()
        .filter(
          (a) =>
            a.id !== CONVERSATION_STORE_ADAPTER_ID &&
            a.id !== MEMORY_ADAPTER_ID &&
            (a.id !== MARKDOWN_FOLDER_ADAPTER_ID ||
              deps.scopedRecallEnabled?.()),
        )
        .map((a) => ({ id: a.id, displayName: a.displayName }));
      return c.json({ success: true, data: adapters });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  // POST /roots — body: { scope, adapterId, storeRoot?, displayName? }.
  // `storeRoot` omitted => server-defaulted so "create" is a single click with
  // no path to type: personal defaults to `{dataDir}/knowledge/personal`;
  // project defaults to `{dataDir}/projects/<slug>/knowledge-store`.
  app.post('/roots', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as CreateRootBody;

      if (!isKnownScope(body.scope)) {
        return c.json({ success: false, error: 'Invalid scope' }, 400);
      }
      const scope = body.scope;

      if (scope.kind === 'project' && !isSafePathSegment(scope.projectSlug)) {
        return c.json({ success: false, error: 'Invalid projectSlug' }, 400);
      }

      if (typeof body.adapterId !== 'string' || body.adapterId.length === 0) {
        return c.json({ success: false, error: 'Invalid adapterId' }, 400);
      }
      const adapterId = body.adapterId;
      const folder = adapterId === MARKDOWN_FOLDER_ADAPTER_ID;
      if (folder && (!deps.scopedRecallEnabled?.() || !body.storeRoot))
        return c.json(
          {
            success: false,
            error: 'Choose a Markdown folder with Scoped recall enabled.',
          },
          400,
        );
      // Only the runtime registers a conversation-store root. Another root
      // backed by it would be one more per-caller root to protect, created by
      // a caller who then drives its builds.
      if (adapterId === MEMORY_ADAPTER_ID)
        return c.json(
          { success: false, error: 'Private memory is managed by Station.' },
          403,
        );
      if (adapterId === CONVERSATION_STORE_ADAPTER_ID) {
        return c.json(
          {
            success: false,
            error:
              'The conversation-store adapter backs only the built-in conversation root',
          },
          403,
        );
      }
      const knownAdapterIds = deps.store.listAdapters().map((a) => a.id);
      if (!knownAdapterIds.includes(adapterId)) {
        return c.json(
          { success: false, error: `Unknown adapterId: ${adapterId}` },
          400,
        );
      }

      if (
        body.storeRoot !== undefined &&
        (typeof body.storeRoot !== 'string' || body.storeRoot.length === 0)
      ) {
        return c.json({ success: false, error: 'Invalid storeRoot' }, 400);
      }
      if (
        body.displayName !== undefined &&
        typeof body.displayName !== 'string'
      ) {
        return c.json({ success: false, error: 'Invalid displayName' }, 400);
      }

      const projectId =
        scope.kind === 'project'
          ? deps.projectIdForSlug?.(scope.projectSlug)
          : undefined;
      if (scope.kind === 'project' && deps.projectIdForSlug && !projectId)
        return c.json({ success: false, error: 'Project not found.' }, 404);
      if (
        scope.kind === 'project' &&
        deps.projectIdForSlug &&
        body.expectedProjectId !== projectId
      )
        return c.json(
          {
            success: false,
            error:
              'Project changed or its expected identity is missing. Refresh and review the Project before registering a source.',
          },
          409,
        );
      const storeRoot =
        typeof body.storeRoot === 'string' && body.storeRoot.length > 0
          ? expandTilde(body.storeRoot)
          : projectId
            ? join(deps.dataDir, 'knowledge', 'projects', projectId, 'store')
            : defaultStoreRoot(deps.dataDir, scope);

      const displayName =
        typeof body.displayName === 'string' && body.displayName.length > 0
          ? body.displayName
          : folder
            ? basename(storeRoot)
            : defaultDisplayName(scope);

      if (deps.mayRegisterRoot && !(await deps.mayRegisterRoot(c.req.raw)))
        return c.json(
          {
            success: false,
            error: 'Knowledge source registration is not permitted.',
          },
          403,
        );

      // Honest-validation guarantee at the API layer (not just the UI flow — K4
      // code-review MEDIUM finding): reject a create for a target the adapter
      // itself would flag before ever calling createRoot. Verbatim passthrough of
      // the adapter's own `reason`, same convention as `POST /roots/validate`.
      // For an adapter with no `validateRoot` hook (e.g. kit-default-store),
      // `validateRootForAdapter` always returns `{ ok: true }`, so this never
      // rejects a not-yet-existing default path for that adapter.
      const validation = await deps.store.validateRootForAdapter(
        adapterId,
        storeRoot,
      );
      if (!validation.ok) {
        return c.json({ success: false, error: validation.reason }, 400);
      }

      const folderIdentity = folder ? validation.folderIdentity : undefined;
      if (
        folder &&
        (!folderIdentity ||
          !deps.scopedRecallEnabled?.() ||
          body.expectedFolderIdentity !== folderIdentity)
      )
        return c.json(
          { success: false, error: 'Folder changed. Check the folder again.' },
          409,
        );
      const root = await deps.store.createRoot({
        scope,
        ...(folderIdentity && { folderIdentity }),
        ...(projectId ? { projectId } : {}),
        adapterId,
        storeRoot,
        displayName,
      });
      return c.json({ success: true, data: root }, 201);
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  // POST /roots/validate — body: { adapterId, storeRoot }. Verbatim passthrough
  // of the adapter's own `{ ok, reason? }` — see module doc.
  app.post('/roots/validate', async (c) => {
    try {
      if (deps.mayValidateRoot && !deps.mayValidateRoot(c.req.raw))
        return c.json(
          {
            success: false,
            error: 'Checking host paths requires the Station operator.',
          },
          403,
        );
      const body = (await c.req.json().catch(() => ({}))) as ValidateRootBody;

      if (typeof body.adapterId !== 'string' || body.adapterId.length === 0) {
        return c.json({ success: false, error: 'Invalid adapterId' }, 400);
      }
      if (typeof body.storeRoot !== 'string' || body.storeRoot.length === 0) {
        return c.json({ success: false, error: 'Invalid storeRoot' }, 400);
      }

      const expanded = expandTilde(body.storeRoot);
      const result = await deps.store.validateRootForAdapter(
        body.adapterId,
        expanded,
      );
      return c.json({ success: true, data: result });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  // DELETE /roots/:id — deregister only (K2's `removeRoot` never deletes store
  // files; see its own doc comment).
  const disconnect = async (c: Context) => {
    try {
      const id = param(c, 'id');
      let expected: KnowledgeStoreRoot | undefined;
      const raw = await c.req.text();
      if (c.req.method === 'POST' && !raw)
        return c.json(
          { success: false, error: 'An exact source reference is required.' },
          400,
        );
      if (raw) {
        if (Buffer.byteLength(raw) > 16384)
          return c.json(
            {
              success: false,
              error: 'Knowledge source reference is too large.',
            },
            400,
          );
        try {
          const body = JSON.parse(raw);
          if (!body || Object.keys(body).length !== 1 || !body.expectedRoot)
            throw new Error('Invalid reference');
          [expected] = parseKnowledgeStoreRoots([body.expectedRoot]);
          if (expected?.id !== id) throw new Error('Different source');
        } catch {
          return c.json(
            { success: false, error: 'Knowledge source reference is invalid.' },
            400,
          );
        }
      }

      const root = await deps.store.getRoot(id);
      if (!root) {
        return c.json(
          { success: false, error: KNOWLEDGE_ROOT_NOT_FOUND_ERROR },
          404,
        );
      }
      if (
        (deps.mayReadRoot && !(await deps.mayReadRoot(c.req.raw, root))) ||
        (deps.mayManageRoot && !(await deps.mayManageRoot(c.req.raw, root)))
      )
        return c.json(
          { success: false, error: KNOWLEDGE_ROOT_NOT_FOUND_ERROR },
          404,
        );
      // The built-in conversation root is registered by Station at boot;
      // removing it would orphan its per-caller projections (Refs #2656).
      if (root.adapterId === CONVERSATION_STORE_ADAPTER_ID) {
        return c.json(
          { success: false, error: RUNTIME_ROOT_DELETE_FORBIDDEN_ERROR },
          403,
        );
      }
      await deps.store.removeRoot(id, expected);
      return c.json({ success: true, data: { id } });
    } catch (e: unknown) {
      if (e instanceof FileStorageConflictError)
        return c.json(
          {
            success: false,
            error:
              'This source changed before disconnect. Refresh and review it again.',
          },
          409,
        );
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  };
  app.delete('/roots/:id', disconnect);
  app.post('/roots/:id/disconnect', disconnect);
  app.post('/roots/:id/attach-project', async (c) => {
    if (!deps.store.attachRootToProject)
      return c.json(
        {
          success: false,
          error: 'Legacy source attachment is unavailable on this Station.',
        },
        503,
      );
    if (!deps.mayRegisterRoot || !(await deps.mayRegisterRoot(c.req.raw)))
      return c.json(
        {
          success: false,
          error: 'Attaching legacy stores requires the Station operator.',
        },
        403,
      );
    let expected: KnowledgeStoreRoot;
    let projectSlug: string;
    let projectId: string;
    try {
      const input = await readBoundedRequestBody(c.req.raw, 16_384);
      if (input.status !== 'ok') throw new Error('Invalid source reference');
      const body = JSON.parse(input.body);
      if (
        !body ||
        Object.keys(body).sort().join(',') !==
          'expectedRoot,projectId,projectSlug'
      )
        throw new Error('Invalid fields');
      const parsed = parseKnowledgeStoreRoots([body.expectedRoot])[0];
      if (
        !parsed ||
        parsed.id !== c.req.param('id') ||
        typeof body.projectSlug !== 'string' ||
        !isSafePathSegment(body.projectSlug) ||
        typeof body.projectId !== 'string'
      )
        throw new Error('Invalid reference');
      expected = parsed;
      projectSlug = body.projectSlug;
      projectId = body.projectId;
    } catch {
      return c.json(
        { success: false, error: 'Invalid source attachment reference.' },
        400,
      );
    }
    try {
      const currentProjectId = deps.projectIdForSlug?.(projectSlug);
      if (!currentProjectId || currentProjectId !== projectId)
        return c.json(
          {
            success: false,
            error:
              'Project changed before attachment. Refresh and review it again.',
          },
          409,
        );
      const root = await deps.store.attachRootToProject(
        expected,
        projectSlug,
        currentProjectId,
      );
      return c.json({ success: true, data: root });
    } catch (error) {
      if (error instanceof FileStorageConflictError)
        return c.json(
          {
            success: false,
            error:
              'Source changed before attachment. Refresh and review it again.',
          },
          409,
        );
      return c.json(
        { success: false, error: 'Source attachment could not be completed.' },
        503,
      );
    }
  });

  return app;
}

/** `scope.projectSlug` is validated via `isSafePathSegment` by the caller
 * (`POST /roots`) before this is ever invoked. */
function defaultStoreRoot(dataDir: string, scope: KnowledgeRootScope): string {
  if (scope.kind === 'personal') {
    return join(dataDir, 'knowledge', 'personal');
  }
  return join(dataDir, 'projects', scope.projectSlug, 'knowledge-store');
}
