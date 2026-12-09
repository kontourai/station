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
  measureSizes: ReturnType<typeof createProjectWorktreeSizer>;
}) {
  const app = new Hono();
  const mayRead = (request: Request) =>
    deps.current(request) &&
    getRuntimeAuthenticatedRequestPrincipal(request)?.kind === 'credential' &&
    stationControlRequestAuthority(request) === undefined &&
    !isNonPersonCaller(request);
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
      .catch(() => undefined);
    if (
      !deps.current(request) ||
      (includeUnrecorded && !deps.canReadUnrecorded(request))
    )
      return notFound();
    if (!result)
      return c.json(
        { success: false, error: CHECK_TIMEOUT_COPY },
        503,
        NO_STORE,
      );
    return c.json({ success: true, data: result.inventory }, 200, NO_STORE);
  });
  app.get('/:slug/worktrees/sizes', async (c) => {
    const deadline = performance.now() + SIZE_REQUEST_MS;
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
      const result = await deps.readWorktrees(
        {
          project,
          authority: deps.authority(request),
          includeUnrecorded: false,
          mayDiscard: false,
        },
        deadline - performance.now(),
      );
      if (!deps.current(request)) return notFound();
      requireSizesPreview();
      const data = result
        ? await deps.measureSizes(result.present, deadline - performance.now())
        : { sizes: [], complete: false };
      if (!deps.current(request)) return notFound();
      requireSizesPreview();
      return c.json({ success: true, data }, 200, NO_STORE);
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404, NO_STORE);
      return c.json(
        { success: false, error: CHECK_TIMEOUT_COPY },
        503,
        NO_STORE,
      );
    }
  });
  return app;
}
