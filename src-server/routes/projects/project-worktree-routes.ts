import { basename } from 'node:path';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import { Hono } from 'hono';
import { isNarrowedDeviceRequest } from '../../security/narrowed-operator-device.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { isOperatorOwner } from '../../services/identity/operator-owner.js';
import type { createProjectKeptWorktreeReader } from '../../services/projects/project-kept-worktrees.js';
import type { createProjectWorktreeSizer } from '../../services/projects/project-worktree-sizes.js';
import { isNonPersonCaller } from '../plugins/plugin-person-approval.js';

type ReadWorktrees = ReturnType<typeof createProjectKeptWorktreeReader>;
type Project = Parameters<ReadWorktrees>[0]['project'];
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const SIZE_REQUEST_MS = 5_000;
const CHECK_TIMEOUT_COPY =
  "Station could not check this Project's worktrees in time. Try again in a moment.";

/**
 * For anyone but the Station's owner: a full path names the owner's folders,
 * often with their login name. The last part still tells worktrees apart.
 */
function withFolderNamesOnly(inventory: ProjectWorktreesRead) {
  const named = <T extends { path: string }>(row: T): T => ({
    ...row,
    path: basename(row.path),
  });
  return {
    ...inventory,
    kept: inventory.kept.map(named),
    // These rows also hold a command with the path in it.
    unrecorded: [],
    repositories: inventory.repositories.map(named),
  } satisfies ProjectWorktreesRead;
}

export function createProjectWorktreeRoutes(deps: {
  project(slug: string): Project | undefined;
  authority(request: Request): SessionReadAuthority;
  current(request: Request): boolean;
  canReadUnrecorded(request: Request): boolean;
  canReachDiscard(request: Request): boolean;
  readWorktrees: ReadWorktrees;
  sizesPreview: FeaturePreviewSelector;
  worktreeSizes: ReturnType<typeof createProjectWorktreeSizer>;
}) {
  const app = new Hono();
  const mayRead = (request: Request) =>
    deps.current(request) &&
    getRuntimeAuthenticatedRequestPrincipal(request)?.kind === 'credential' &&
    stationControlRequestAuthority(request) === undefined &&
    !isNonPersonCaller(request);
  const listFailure = (result: null | undefined) => ({
    success: false,
    error: result === null ? 'Could not list worktrees.' : CHECK_TIMEOUT_COPY,
  });
  app.get('/:slug/worktrees', async (c) => {
    const request = c.req.raw;
    const notFound = () =>
      c.json({ success: false, error: 'Project not found' }, 404, NO_STORE);
    if (!mayRead(request)) return notFound();
    const project = deps.project(c.req.param('slug'));
    if (!project) return notFound();
    const includeUnrecorded = deps.canReadUnrecorded(request);
    const authority = deps.authority(request);
    const result = await deps
      .readWorktrees({
        project,
        authority,
        purpose: 'list',
        includeUnrecorded,
        mayDiscard:
          deps.canReachDiscard(request) &&
          pairingScopeIncludes(
            grantedPairingScope(c) ?? '',
            PAIRING_SCOPE_ORCHESTRATION_OPERATE,
          ),
        narrowed: isNarrowedDeviceRequest(request),
      })
      .catch(() => null);
    if (
      !deps.current(request) ||
      (includeUnrecorded && !deps.canReadUnrecorded(request))
    )
      return notFound();
    if (!result) return c.json(listFailure(result), 503, NO_STORE);
    // Also the owner on a device that may do less.
    const owner = includeUnrecorded || isOperatorOwner(authority.userId);
    const data = owner
      ? result.inventory
      : withFolderNamesOnly(result.inventory);
    return c.json({ success: true, data }, 200, NO_STORE);
  });
  app.get('/:slug/worktrees/sizes', async (c) => {
    const request = c.req.raw;
    const notFound = () =>
      c.json({ success: false, error: 'Project not found' }, 404, NO_STORE);
    if (!mayRead(request)) return notFound();
    const requireSizesPreview = () =>
      requireFeaturePreview(
        deps.sizesPreview,
        'kept-worktree-sizes',
        'Kept worktree sizes',
      );
    try {
      requireSizesPreview();
      const project = deps.project(c.req.param('slug'));
      if (!project) return notFound();
      const authority = deps.authority(request);
      const result = await deps
        .readWorktrees(
          {
            project,
            authority,
            purpose: 'sizes',
            includeUnrecorded: false,
            mayDiscard: false,
            narrowed: isNarrowedDeviceRequest(request),
          },
          SIZE_REQUEST_MS,
        )
        .catch(() => null);
      if (!deps.current(request)) return notFound();
      requireSizesPreview();
      if (!result) return c.json(listFailure(result), 503, NO_STORE);
      if (request.signal.aborted)
        return c.json(listFailure(undefined), 503, NO_STORE);
      const unread = result.inventory.kept.flatMap(
        ({ conversationId, folderState }) =>
          folderState === 'unread' ? [conversationId] : [],
      );
      const data = deps.worktreeSizes.read(
        JSON.stringify([project.id, authority.mode, authority.userId]),
        result.present,
        { projectId: project.id, retry: c.req.query('retry') === '1', unread },
      );
      return c.json({ success: true, data }, 200, NO_STORE);
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404, NO_STORE);
      return c.json(listFailure(null), 503, NO_STORE);
    }
  });
  return app;
}
