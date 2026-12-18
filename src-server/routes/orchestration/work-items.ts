/**
 * Work Item Provider Routes — project-scoped provider seam (roadmap archive#583,
 * part of epic archive#580, S3). Mounted at /api/projects/:slug/work-items.
 * The listing aggregates every registered backend and never
 * fails the request for a backend's own absence (see
 * `WorkItemProviderService`).
 */
import { join } from 'node:path';
import {
  isHostedSessionReadAuthority,
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import type {
  FlowFleetAction,
  FlowFleetAssignment,
} from '@kontourai/station-contracts/work-item-provider';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import {
  getTenantRequestContext,
  loadHostedTenantRegistryFromEnvironment,
} from '../../runtime/bootstrap/runtime-tenant-context.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import type { AssignmentClaimService } from '../../services/evidence/assignment-claim-service.js';
import {
  AssignmentConflict,
  type FlowFleetPorts,
  updateFlowAssignment,
} from '../../services/projects/flow-fleet-dispatch.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import {
  TrackerError,
  trackerCommand,
} from '../../services/projects/tracker-account.js';
import type { createTrackerWork } from '../../services/projects/tracker-work.js';
import type { WorkItemProviderService } from '../../services/projects/work-item-provider-service.js';
import { errorMessage, getBody, validate } from '../schemas/schemas.js';
import { getCachedUser } from '../system/auth.js';
import {
  type GitHubIssueImport,
  readProjectIssues,
} from './github-issue-import.js';

const id = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.trim() === value);
const assignment = z.union([
  z
    .object({
      action: z.literal('send'),
      input: z
        .object({
          requestId: z.string().uuid(),
          localProjectId: id,
          portableProjectId: id,
          resourceId: id,
          workItemRef: id,
          environmentId: id,
          peerUpdatedAt: z.number().int().safe().nonnegative(),
          agentId: id,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      action: z.enum(['cancel', 'check', 'retry']),
      requestId: z.string().uuid(),
      localProjectId: id,
    })
    .strict(),
]);

export interface WorkItemRouteDeps {
  fleet?: FlowFleetPorts;
  githubIssueImport?: GitHubIssueImport;
  tracker?: {
    allowed: (request: Request) => boolean;
    run: ReturnType<typeof createTrackerWork>;
  };
  /** Resolve a project slug to its workspace path (workingDirectory). */
  getWorkspacePath: (slug: string) => string | undefined;
  /**
   * Runtime composition may supply the request-scoped authority it already
   * minted from trusted ingress. The fallback preserves the same fail-closed
   * hosted semantics for direct route construction.
   */
  getSessionReadAuthority?: (request: Request) => SessionReadAuthority;
  /**
   * AssignmentProvider claim status reader (roadmap archive#584, part of epic
   * archive#580, S4). Optional — when absent, `/claim` always reports
   * `'unavailable'` rather than 404ing, matching the never-throws
   * degradation the rest of this seam already follows.
   */
  assignmentClaimService?: Pick<AssignmentClaimService, 'status'>;
}

export function createWorkItemRoutes(
  workItemProviderService: Pick<WorkItemProviderService, 'listWorkItems'>,
  deps: WorkItemRouteDeps,
) {
  type WorkItemEnv = { Variables: { cwd: string; slug: string } };
  const app = new Hono<WorkItemEnv>();
  const hostedTenantRegistry = loadHostedTenantRegistryFromEnvironment();
  const readAuthorityFor =
    deps.getSessionReadAuthority ??
    ((request: Request) =>
      sessionReadAuthorityFromRequest(
        getCachedUser().alias,
        getTenantRequestContext(request),
        hostedTenantRegistry,
      ));
  const hostedRequest = (request: Request) =>
    isHostedSessionReadAuthority(readAuthorityFor(request));

  app.use('*', async (c, next) => {
    const slug = c.req.param('slug') ?? '';
    const cwd = deps.getWorkspacePath(slug);
    if (!cwd) {
      return c.json(
        { success: false, error: `Project workspace not found: ${slug}` },
        404,
      );
    }
    c.set('cwd', cwd);
    c.set('slug', slug);
    await next();
  });

  function assignmentAccess(c: Context<WorkItemEnv>) {
    const fleet = deps.fleet;
    const request = c.req.raw;
    if (!fleet?.enabled() || hostedRequest(request))
      return c.json({ success: false, error: 'Assignments unavailable.' }, 404);
    if (!fleet.owner(request))
      return c.json({ success: false, error: 'Forbidden' }, 403);
    const slug = c.get('slug');
    // Guard the original Project again when the response leaves the server.
    const respond = (
      projectId: string,
      data: FlowFleetAssignment | FlowFleetAssignment[],
    ) =>
      guardProjectResponse(
        c.json({ success: true, data }),
        async () =>
          fleet.enabled() &&
          fleet.owner(request) &&
          fleet.projectId(slug) === projectId,
      );
    return { fleet, request, slug, respond };
  }

  app.get('/assignments', async (c) => {
    const access = assignmentAccess(c);
    if (access instanceof Response) return access;
    const { fleet, slug, respond } = access;
    const projectId = c.req.query('localProjectId');
    if (!projectId || fleet.projectId(slug) !== projectId)
      return c.json({ success: false, error: 'Project changed.' }, 409);
    return respond(projectId, fleet.store().list(projectId));
  });

  app.post('/assignments', validate(assignment), async (c) => {
    const access = assignmentAccess(c);
    if (access instanceof Response) return access;
    const { fleet, request, slug, respond } = access;
    const action: FlowFleetAction = getBody(c);
    try {
      const data = await updateFlowAssignment(
        fleet,
        workItemProviderService,
        request,
        slug,
        c.get('cwd'),
        action,
      );
      return respond(data.localProjectId, data);
    } catch (error) {
      if (error instanceof AssignmentConflict)
        return c.json(
          {
            success: false,
            error:
              'Check the item and its current assignment before trying again.',
          },
          409,
        );
      return c.json(
        {
          success: false,
          error: 'Assignment status is unavailable. Refresh to check progress.',
        },
        503,
      );
    }
  });

  const trackerRoute = (manage: boolean) => async (c: Context<WorkItemEnv>) => {
    c.header('Cache-Control', 'no-store');
    const tracker = deps.tracker;
    if (hostedRequest(c.req.raw) || !tracker?.allowed(c.req.raw))
      return c.notFound();
    if (!/^application\/json(?:;|$)/i.test(c.req.header('content-type') ?? ''))
      return c.json({ success: false, error: 'Expected JSON.' }, 415);
    const raw = await readBoundedRequestBody(c.req.raw, 16 * 1024);
    if (raw.status === 'too-large')
      return c.json(
        { success: false, error: 'Tracker request too large.' },
        413,
      );
    let payload: unknown;
    if (raw.status === 'ok') {
      try {
        payload = JSON.parse(raw.body);
      } catch {
        return c.json({ success: false, error: 'Invalid JSON.' }, 400);
      }
    }
    const command = trackerCommand.safeParse(payload);
    if (!command.success)
      return c.json(
        { success: false, error: 'Check the tracker details and try again.' },
        400,
      );
    if (
      manage !==
      ['connect', 'configure', 'disconnect'].includes(command.data.op)
    )
      return c.notFound();
    try {
      const data = await tracker.run(c.get('slug'), c.req.raw, command.data);
      if (!tracker.allowed(c.req.raw)) return c.notFound();
      return c.json({ success: true, data });
    } catch (error) {
      return c.json(
        {
          success: false,
          error:
            error instanceof TrackerError
              ? error.publicMessage
              : 'Could not verify the tracker. Check the account, board, permissions and host keyring.',
        },
        422,
      );
    }
  };
  app.post('/tracker', trackerRoute(false));
  app.post('/tracker/account', trackerRoute(true));

  app.get('/', async (c) => {
    const search = c.req.query('githubIssues');
    if (search !== undefined) {
      if (hostedRequest(c.req.raw)) return c.notFound();
      const issues = await readProjectIssues(
        c,
        deps.githubIssueImport,
        c.get('slug'),
        search.trim(),
        Number(c.req.query('page') ?? '1'),
      );
      if (issues instanceof Response) return issues;
      return c.json({
        success: true,
        data: { providers: [], githubIssues: issues },
      });
    }
    // Local TaskGraph work items and the claim sidecar are global stores. The
    // provider aggregate cannot soundly remove only those rows, so hosted
    // callers receive an empty route family before any provider is queried.
    if (hostedRequest(c.req.raw)) {
      return c.json({ success: true, data: { providers: [] } });
    }
    try {
      const data = await workItemProviderService.listWorkItems({
        projectId: c.get('slug'),
        workingDirectory: c.get('cwd'),
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  /**
   * Generic AssignmentProvider claim read (roadmap archive#584, part of epic archive#580,
   * S4) — for a local task's `workItemRef` or a raw `ProviderWorkItem
   * .workItemRef` from any backend, since the claim is keyed by subject id,
   * not by which backend rendered the row. The caller derives "claimed by
   * me" by comparing `actor.sessionId` against a specific task's own
   * `sessionId`; this endpoint has no task context of its own.
   */
  app.get('/claim', async (c) => {
    if (hostedRequest(c.req.raw)) {
      return c.json({ success: false, error: 'Work item not found' }, 404);
    }
    const subjectId = c.req.query('subjectId');
    if (!subjectId) {
      return c.json({ success: false, error: 'subjectId is required' }, 400);
    }
    if (!deps.assignmentClaimService) {
      return c.json({
        success: true,
        data: {
          subjectId,
          state: 'unavailable',
          reason: 'assignment claim service not configured',
        },
      });
    }
    try {
      const artifactRoot = join(c.get('cwd'), '.kontourai', 'flow-agents');
      const result = await deps.assignmentClaimService.status({
        artifactRoot,
        subjectId,
      });
      if (result.outcome === 'unavailable') {
        return c.json({
          success: true,
          data: { subjectId, state: 'unavailable', reason: result.reason },
        });
      }
      if (result.outcome === 'free') {
        return c.json({ success: true, data: { subjectId, state: 'free' } });
      }
      return c.json({
        success: true,
        data: {
          subjectId,
          state: 'claimed',
          actor: {
            runtime: result.actor.runtime,
            sessionId: result.actor.session_id,
            host: result.actor.host,
            human: result.actor.human ?? null,
          },
        },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
