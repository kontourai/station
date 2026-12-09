import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { createProjectKeptWorktreeReader } from '../../services/projects/project-kept-worktrees.js';
import type { createProjectWorktreeSizer } from '../../services/projects/project-worktree-sizes.js';
import { isNonPersonCaller } from '../plugins/plugin-person-approval.js';

type ReadWorktrees = ReturnType<typeof createProjectKeptWorktreeReader>;
type Project = Parameters<ReadWorktrees>[0]['project'];
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const SIZE_REQUEST_MS = 5_000;
const CHECK_TIMEOUT_COPY =
  "Station could not check this Project's worktrees in time. Try again in a moment.";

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
    const result = await deps
      .readWorktrees({
        project,
        authority: deps.authority(request),
        includeUnrecorded,
        mayDiscard:
          deps.canReachDiscard(request) &&
          pairingScopeIncludes(
            grantedPairingScope(c) ?? '',
            PAIRING_SCOPE_ORCHESTRATION_OPERATE,
          ),
      })
      .catch(() => null);
    if (
      !deps.current(request) ||
      (includeUnrecorded && !deps.canReadUnrecorded(request))
    )
      return notFound();
    if (!result) return c.json(listFailure(result), 503, NO_STORE);
    return c.json({ success: true, data: result.inventory }, 200, NO_STORE);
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
          { project, authority, includeUnrecorded: false, mayDiscard: false },
          SIZE_REQUEST_MS,
        )
        .catch(() => null);
      if (!deps.current(request)) return notFound();
      requireSizesPreview();
      if (!result) return c.json(listFailure(result), 503, NO_STORE);
      if (request.signal.aborted)
        return c.json(listFailure(undefined), 503, NO_STORE);
      const data = deps.worktreeSizes.read(
        JSON.stringify([project.id, authority.mode, authority.userId]),
        result.present,
      );
      if (deps.worktreeSizes.busy()) {
        const answered = new Set(
          data.sizes.map(({ conversationId }) => conversationId),
        );
        for (const row of result.inventory.kept) {
          if (answered.has(row.conversationId) || row.folderState !== 'unread')
            continue;
          data.sizes.push({
            conversationId: row.conversationId,
            size: {
              state: 'not-measured',
              reason: row.turnRunning ? 'turn-running' : 'busy',
            },
          });
        }
      }
      return c.json({ success: true, data }, 200, NO_STORE);
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404, NO_STORE);
      return c.json(listFailure(null), 503, NO_STORE);
    }
  });
  return app;
}
