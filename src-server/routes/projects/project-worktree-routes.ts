import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import {
  grantedPairingScope,
  type PairingScopeContextStore,
} from '../../security/pairing-route-scopes.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import type { createProjectKeptWorktreeReader } from '../../services/projects/project-kept-worktrees.js';
import { isNonPersonCaller } from '../plugins/plugin-person-approval.js';

type ReadWorktrees = ReturnType<typeof createProjectKeptWorktreeReader>;
type Project = Parameters<ReadWorktrees>[0]['project'];
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export function createProjectWorktreeRoutes(deps: {
  project(slug: string): Project | undefined;
  authority(request: Request): SessionReadAuthority;
  current(request: Request): boolean;
  canReadUnrecorded(request: Request): boolean;
  canReachDiscard(request: Request): boolean;
  readWorktrees: ReadWorktrees;
}) {
  const app = new Hono();
  app.get('/:slug/worktrees', async (c) => {
    const request = c.req.raw;
    const notFound = () =>
      c.json({ success: false, error: 'Project not found' }, 404, NO_STORE);
    if (
      !deps.current(request) ||
      getRuntimeAuthenticatedRequestPrincipal(request)?.kind !== 'credential' ||
      stationControlRequestAuthority(request) !== undefined ||
      isNonPersonCaller(request)
    )
      return notFound();
    const project = deps.project(c.req.param('slug'));
    if (!project) return notFound();
    const includeUnrecorded = deps.canReadUnrecorded(request);
    const data = await deps
      .readWorktrees({
        project,
        authority: deps.authority(request),
        includeUnrecorded,
        mayDiscard:
          deps.canReachDiscard(request) &&
          pairingScopeIncludes(
            grantedPairingScope(c as unknown as PairingScopeContextStore) ?? '',
            PAIRING_SCOPE_ORCHESTRATION_OPERATE,
          ),
      })
      .catch(() => undefined);
    if (
      !deps.current(request) ||
      (includeUnrecorded && !deps.canReadUnrecorded(request))
    )
      return notFound();
    if (!data)
      return c.json(
        { success: false, error: 'Could not list worktrees.' },
        503,
        NO_STORE,
      );
    return c.json({ success: true, data }, 200, NO_STORE);
  });
  return app;
}
