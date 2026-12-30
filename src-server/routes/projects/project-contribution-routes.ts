import { MAX_RUNNER_CONCURRENCY } from '@kontourai/station-contracts/contribution';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import {
  FileStorageConflictError,
  FileStorageNotFoundError,
} from '../../domain/project-file-transactions.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { RunnerCapacityStore } from '../../services/orchestration/runner-capacity.js';
import {
  type ProjectContributionService,
  ReceiverExecutionRefusal,
} from '../../services/projects/project-contribution-service.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import { getBody, validate } from '../schemas/schemas.js';

const capacitySchema = z
  .object({
    expectedRevision: z.number().int().nonnegative().safe(),
    maxConcurrent: z
      .number()
      .int()
      .min(1)
      .max(MAX_RUNNER_CONCURRENCY)
      .nullable(),
    draining: z.boolean(),
  })
  .strict();

const querySchema = z
  .object({
    portableProjectId: z.string().min(1),
    resourceId: z.string().min(1),
  })
  .strict();
const offerSchema = z
  .object({
    portableProjectId: z.string().min(1),
    localProjectId: z.string().min(1),
    resourceId: z.string().min(1),
    expected: z.record(z.string(), z.unknown()).nullable(),
    enabled: z.boolean(),
    expectedFolder: z.string().min(1).optional(),
  })
  .strict();

export function delegationContributionQueryAuthorized(
  request: Request,
  deps: {
    current(request: Request): boolean;
    identify(credential: string): { id: string; kind: string } | null;
  },
): boolean {
  const principal = getRuntimeAuthenticatedRequestPrincipal(request);
  if (
    principal?.authority !== 'device-credential' ||
    !principal.deviceId ||
    !deps.current(request)
  )
    return false;
  const device = deps.identify(principal.credential);
  return device?.id === principal.deviceId && device.kind === 'delegation';
}

export function createProjectContributionRoutes(
  service: ProjectContributionService,
  authority: {
    reviewEnabled?(): boolean;
    canManage(request: Request): boolean;
    canQuery(request: Request): boolean;
    capacity?(): RunnerCapacityStore | undefined;
  },
) {
  const app = new Hono();
  const manageCapacity = async (c: Context) => {
    const refusal = c.req.method === 'PUT' ? { persisted: false } : {};
    const capacity = authority.capacity?.();
    if (!capacity)
      return c.json(
        {
          success: false,
          ...refusal,
          error: 'Runner capacity is unavailable.',
        },
        404,
      );
    if (!authority.canManage(c.req.raw))
      return c.json({ success: false, ...refusal, error: 'Forbidden' }, 403);
    const current = () =>
      authority.canManage(c.req.raw) && authority.capacity?.() === capacity;
    try {
      const data =
        c.req.method === 'PUT'
          ? capacity.update(getBody(c), current)
          : capacity.read();
      if (data === 'forbidden')
        return c.json({ success: false, ...refusal, error: 'Forbidden' }, 403);
      if (data === 'conflict')
        return c.json(
          {
            success: false,
            ...refusal,
            error: 'Runner settings changed. Refresh and try again.',
          },
          409,
        );
      return guardProjectResponse(c.json({ success: true, data }), async () =>
        current(),
      );
    } catch {
      return c.json(
        { success: false, error: 'Could not verify runner capacity.' },
        503,
      );
    }
  };
  app.get('/capacity', manageCapacity);
  app.put(
    '/capacity',
    validate(capacitySchema, { writeRefusal: true }),
    manageCapacity,
  );
  const reviewDisabled = (c: Context) =>
    c.json(
      new FeaturePreviewDisabledError(
        'station-fleet-dashboard',
        'Station Fleet',
      ).refusal,
      404,
    );
  // Owner check without a Project is used before attaching the first copy.
  // A configured Project additionally needs its exact two ids.
  app.get('/offer', async (c) => {
    if (!authority.reviewEnabled?.()) return reviewDisabled(c);
    if (!authority.canManage(c.req.raw))
      return c.json({ success: false, error: 'Forbidden' }, 403);
    const current = async () =>
      Boolean(authority.reviewEnabled?.() && authority.canManage(c.req.raw));
    const input = c.req.query();
    if (!Object.keys(input).length)
      return guardProjectResponse(
        c.json({ success: true, data: { canManage: true } }),
        current,
      );
    const parsed = offerSchema
      .pick({ portableProjectId: true, localProjectId: true })
      .safeParse(input);
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Both Project ids are required.' },
        400,
      );
    try {
      const data = await service.reviewExecutionOffer(parsed.data);
      return guardProjectResponse(c.json({ success: true, data }), current);
    } catch (error) {
      if (error instanceof FileStorageNotFoundError)
        return c.json(
          { success: false, error: 'Project association changed.' },
          404,
        );
      return c.json(
        { success: false, error: 'Task access could not be verified.' },
        503,
      );
    }
  });
  app.put('/offer', validate(offerSchema), async (c) => {
    const fromPreview = c.req.query('reviewed') === '1';
    if (fromPreview && !authority.reviewEnabled?.()) return reviewDisabled(c);
    const current = () =>
      (!fromPreview || authority.reviewEnabled?.() === true) &&
      authority.canManage(c.req.raw);
    if (!current()) return c.json({ success: false, error: 'Forbidden' }, 403);
    const input: z.infer<typeof offerSchema> = getBody(c);
    if ((fromPreview && input.enabled) !== (input.expectedFolder !== undefined))
      return c.json(
        { success: false, error: 'Review the folder before offering it.' },
        400,
      );
    try {
      const data = await service.setExecutionOffer(input, current);
      return guardProjectResponse(c.json({ success: true, data }), async () =>
        current(),
      );
    } catch (error) {
      if (error instanceof FileStorageConflictError)
        return c.json(
          { success: false, error: 'Project execution offer changed.' },
          409,
        );
      if (error instanceof FileStorageNotFoundError)
        return c.json(
          { success: false, error: 'Project contribution is unavailable.' },
          404,
        );
      throw error;
    }
  });
  app.post('/query', validate(querySchema), async (c) => {
    if (!authority.canQuery(c.req.raw))
      return c.json({ success: false, error: 'Forbidden' }, 403);
    try {
      const requested: z.infer<typeof querySchema> = getBody(c);
      const projection = await service.query(requested, () =>
        authority.canQuery(c.req.raw),
      );
      // Older peers require the exact original key set. Even an opted-in
      // peer must have a currently usable offer for this exact resource.
      const capacity =
        c.req.query('includeRunnerCapacity') === '1' &&
        projection.participation === 'contributing' &&
        projection.scope.kind === 'project' &&
        projection.scope.projectId === requested.portableProjectId &&
        projection.execution.some(
          (entry) => entry.bound && entry.repoId === requested.resourceId,
        )
          ? authority.capacity?.()
          : undefined;
      // The projection is released through the EXISTING project-response
      // guard, the same boundary every other Project-family read uses: it
      // rechecks the current delegation credential BEFORE the first byte
      // and before every queued chunk, and forces `Cache-Control: no-store`.
      // The service's own post-resolver check is an admission decision, not
      // the release boundary — a credential revoked while the projection sat
      // ready must not reach the wire through ANY outcome branch
      // (contributing, contributed-unavailable, disabled,
      // nothing-contributed).
      return guardProjectResponse(
        c.json({
          success: true,
          data: capacity
            ? { ...projection, runnerCapacity: capacity.read() }
            : projection,
        }),
        async () =>
          authority.canQuery(c.req.raw) &&
          (!capacity || authority.capacity?.() === capacity),
      );
    } catch (error) {
      if (error instanceof ReceiverExecutionRefusal)
        return c.json(
          { success: false, error: 'Could not verify runner capacity.' },
          503,
        );
      if (error instanceof FileStorageConflictError)
        return c.json(
          { success: false, error: 'Query authority changed.' },
          403,
        );
      throw error;
    }
  });
  return app;
}
