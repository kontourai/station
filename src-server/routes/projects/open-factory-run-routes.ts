/**
 * #6584: `/api/open-factory-runs`, behind the off-by-default
 * `open-factory-runs` Feature Preview, on personal Stations only.
 *
 * Every leaf requires the Station operator in person and not an agent
 * (`operator`, the automation operator proof: `isOperatorInPersonNotAgent`,
 * a current principal and Project membership operator standing), whatever
 * the credential's pairing scope. Run leaves also require current Task read
 * and execution authority (`mayUseTask`). Authority is re-read before every
 * write (`assertCurrent`), and the preview choice is re-selected there too,
 * so turning the preview off mid-request stops the write.
 *
 * Off: preview, grant, launch, respond and resume answer the typed Feature
 * Preview 404 before any feature work. Reading runs, revoking a grant and
 * canceling a run stay available as retained execution maintenance
 * (docs/guides/feature-previews.md), so turning the preview off never
 * strands a paused run; none of them can start or advance one.
 */
import {
  InvalidOpenFactoryRunRequestError,
  OPEN_FACTORY_RUN_REQUEST_MAX_BYTES,
  OPEN_FACTORY_RUNS_PREVIEW_ID,
  parseOpenFactoryPolicyRequest,
  parseOpenFactoryRunCancelRequest,
  parseOpenFactoryRunGrantRequest,
  parseOpenFactoryRunLaunchRequest,
  parseOpenFactoryRunPreviewRequest,
  parseOpenFactoryRunResponseRequest,
  parseOpenFactoryRunResumeRequest,
} from '@kontourai/station-contracts/open-factory-run';
import { type Context, Hono } from 'hono';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import { OpenFactoryRunRefusalError } from '../../services/open-factory/open-factory-run-refusal.js';
import type {
  OpenFactoryRunActor,
  OpenFactoryRunService,
  OpenFactoryTaskRecord,
} from '../../services/open-factory/open-factory-run-service.js';
import type { Logger } from '../../utils/logger.js';

const OPEN_FACTORY_RUNS_PREVIEW_LABEL = 'Open Factory runs';

export interface OpenFactoryRunRouteDeps {
  service(): Promise<OpenFactoryRunService>;
  /** The `open-factory-runs` preview's live choice, read per call. */
  enabled(): boolean;
  previewGeneration(): number;
  principalCurrent(request: Request): boolean;
  /** The operator in person, not an agent; rejects otherwise. */
  operator(
    request: Request,
  ): Promise<{ id: string; assertCurrent(): Promise<void> }>;
  /** Current Task read + execution authority for the operator. Synchronous. */
  mayUseTask(
    request: Request,
    operatorId: string,
    task: OpenFactoryTaskRecord,
  ): boolean;
  logger: Pick<Logger, 'warn'>;
}

type Action = (
  service: OpenFactoryRunService,
  c: Context,
  actor: OpenFactoryRunActor,
  body: () => Promise<unknown>,
) => Promise<{ data: unknown; status?: 200 | 201 }>;

const INVALID_REQUEST = 'Check the Open Factory request fields and try again.';

const OPERATOR_REQUIRED = {
  success: false as const,
  code: 'open_factory_operator_required' as const,
  error: 'The Station operator, in person, is required.',
};

/** A path parameter; Hono always binds declared ones, so `''` cannot match a record. */
function param(c: Context, name: string): string {
  return c.req.param(name) ?? '';
}

export function createOpenFactoryRunRoutes(deps: OpenFactoryRunRouteDeps) {
  const app = new Hono();
  const previewRefusal = () =>
    new FeaturePreviewDisabledError(
      OPEN_FACTORY_RUNS_PREVIEW_ID,
      OPEN_FACTORY_RUNS_PREVIEW_LABEL,
    );

  const handle =
    (needsPreview: boolean, action: Action) => async (c: Context) => {
      c.header('Cache-Control', 'private, no-store');
      const generation = deps.previewGeneration();
      const previewCurrent = () =>
        deps.enabled() && deps.previewGeneration() === generation;
      let operator: { id: string; assertCurrent(): Promise<void> };
      try {
        operator = await deps.operator(c.req.raw);
      } catch {
        return c.json(OPERATOR_REQUIRED, 403);
      }
      if (needsPreview && !previewCurrent())
        return c.json(previewRefusal().refusal, 404);
      const request = c.req.raw;
      const actor: OpenFactoryRunActor = {
        id: operator.id,
        signal: request.signal,
        assertCurrent: async () => {
          request.signal.throwIfAborted();
          await operator.assertCurrent();
          if (needsPreview && !previewCurrent()) throw previewRefusal();
        },
        assertLaunchCurrent: () => {
          request.signal.throwIfAborted();
          if (!previewCurrent()) throw previewRefusal();
          if (!deps.principalCurrent(request))
            throw new OpenFactoryRunRefusalError(
              'open_factory_operator_required',
              'Operator access required.',
              403,
            );
        },
        mayUseTask: (task) => deps.mayUseTask(request, operator.id, task),
      };
      const body = async () => {
        const read = await readBoundedRequestBody(
          request,
          OPEN_FACTORY_RUN_REQUEST_MAX_BYTES,
        );
        if (read.status === 'too-large')
          throw new InvalidOpenFactoryRunRequestError(
            'The request body exceeds the byte limit.',
          );
        if (read.status !== 'ok')
          throw new InvalidOpenFactoryRunRequestError(
            'Expected a JSON request body.',
          );
        try {
          return JSON.parse(read.body) as unknown;
        } catch {
          throw new InvalidOpenFactoryRunRequestError(
            'Expected a JSON request body.',
          );
        }
      };
      try {
        const service = await deps.service();
        await actor.assertCurrent();
        const result = await action(service, c, actor, body);
        return c.json(
          { success: true, data: result.data },
          result.status ?? 200,
        );
      } catch (error) {
        if (error instanceof FeaturePreviewDisabledError)
          return c.json(error.refusal, 404);
        if (error instanceof InvalidOpenFactoryRunRequestError)
          return c.json(
            {
              success: false,
              code: 'open_factory_invalid_request',
              error: INVALID_REQUEST,
            },
            400,
          );
        if (error instanceof OpenFactoryRunRefusalError)
          return c.json(
            {
              success: false,
              code: error.code,
              error:
                error.code === 'open_factory_invalid_request'
                  ? INVALID_REQUEST
                  : 'Station refused the Open Factory run operation.',
              revision: error.extra.revision,
              diagnostics: error.extra.diagnostics,
            },
            error.status,
          );
        try {
          await operator.assertCurrent();
        } catch {
          return c.json(OPERATOR_REQUIRED, 403);
        }
        deps.logger.warn('Open Factory run request failed', { error });
        return c.json(
          {
            success: false,
            code: 'open_factory_unavailable',
            error: 'The Open Factory run operation is unavailable.',
          },
          503,
        );
      }
    };

  app.get(
    '/policy',
    handle(false, async (service, c) => ({
      data: { runId: service.projectPolicy(c.req.query('projectId') ?? '') },
    })),
  );
  app.post(
    '/policy',
    handle(false, async (service, _c, actor, body) => ({
      data: await service.setProjectPolicy(
        parseOpenFactoryPolicyRequest(await body()),
        actor,
      ),
    })),
  );
  app.post(
    '/preview',
    handle(true, async (service, _c, actor, body) => ({
      data: await service.preview(
        parseOpenFactoryRunPreviewRequest(await body()),
        actor,
      ),
    })),
  );
  app.post(
    '/grants',
    handle(true, async (service, _c, actor, body) => ({
      data: await service.grant(
        parseOpenFactoryRunGrantRequest(await body()),
        actor,
      ),
      status: 201,
    })),
  );
  app.post(
    '/grants/:grantId/revoke',
    handle(false, async (service, c, actor) => ({
      data: await service.revokeGrant(param(c, 'grantId'), actor),
    })),
  );
  app.post(
    '/runs',
    handle(true, async (service, _c, actor, body) => {
      const { run, replayed } = await service.launch(
        parseOpenFactoryRunLaunchRequest(await body()),
        actor,
      );
      return { data: { run, replayed }, status: replayed ? 200 : 201 };
    }),
  );
  app.get(
    '/runs',
    handle(false, async (service, c, actor) => ({
      data: service.list(c.req.query('projectId') || undefined, actor),
    })),
  );
  app.get(
    '/runs/:runId',
    handle(false, async (service, c, actor) => ({
      data: service.readRun(param(c, 'runId'), actor),
    })),
  );
  app.post(
    '/runs/:runId/responses',
    handle(true, async (service, c, actor, body) => ({
      data: await service.respond(
        param(c, 'runId'),
        parseOpenFactoryRunResponseRequest(await body()),
        actor,
      ),
    })),
  );
  app.post(
    '/runs/:runId/resume',
    handle(true, async (service, c, actor, body) => ({
      data: await service.resume(
        param(c, 'runId'),
        parseOpenFactoryRunResumeRequest(await body()),
        actor,
      ),
    })),
  );
  app.post(
    '/runs/:runId/cancel',
    handle(false, async (service, c, actor, body) => ({
      data: await service.cancel(
        param(c, 'runId'),
        parseOpenFactoryRunCancelRequest(await body()),
        actor,
      ),
    })),
  );
  return app;
}
