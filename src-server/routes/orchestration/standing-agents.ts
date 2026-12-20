import { isInboundWebhookTokenId } from '@kontourai/station-contracts/inbound-webhook';
import {
  isOrbitDashboard,
  ORBIT_PATCHES,
  type OrbitDashboard,
  STANDING_AGENT_PREVIEW,
} from '@kontourai/station-contracts/standing-agents';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  StandingAgentError,
  type StandingAgentsService,
} from '../../services/orchestration/standing-agents-service.js';
import { GrantsStoreUnavailableError } from '../../services/plugins/grants-file-store.js';
import type { Logger } from '../../utils/logger.js';
import type { AgentSchedulePerson } from './agent-schedule.js';

const name = z.string().trim().min(1).max(100);
const id = z.string().trim().min(1).max(512);
const instructions = z.string().trim().max(12_000);
const create = z.strictObject({
  name,
  patch: z.enum(ORBIT_PATCHES).optional(),
  agentSlug: z.string().trim().min(1).max(200),
  instructions,
  host: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('local') }),
    z.strictObject({ kind: z.literal('peer'), stationId: id }),
  ]),
  conversationId: id.optional(),
  createRequestId: z.uuid().optional(),
});
const update = z.strictObject({
  dashboard: z.custom<OrbitDashboard>(isOrbitDashboard).optional(),
  name: name.optional(),
  patch: z.enum(ORBIT_PATCHES).optional(),
  instructions: instructions.optional(),
  memory: z
    .array(z.strictObject({ id, text: z.string().trim().min(1).max(8000) }))
    .max(16)
    .refine(
      (notes) => new Set(notes.map((note) => note.id)).size === notes.length,
    )
    .optional(),
});
const channel = z.strictObject({ kind: name, id });
const routineFields = {
  name,
  prompt: instructions.min(1),
};
const routine = z.union([
  z.strictObject({
    ...routineFields,
    cron: z.string().trim().min(1).max(200),
    timezone: z.string().trim().min(1).max(100).optional(),
  }),
  z.strictObject({
    ...routineFields,
    eventTrigger: z.strictObject({
      kind: z.literal('inbound-webhook'),
      tokenId: z.string().refine(isInboundWebhookTokenId),
    }),
  }),
]);
const action = z.enum(['enable', 'disable', 'run', 'delete']);

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const raw = await readBoundedRequestBody(c.req.raw, 600_000);
  if (raw.status !== 'ok')
    throw new StandingAgentError(400, 'Invalid Orbit request body.');
  let value: unknown;
  try {
    value = JSON.parse(raw.body);
  } catch {
    throw new StandingAgentError(400, 'Invalid JSON.');
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new StandingAgentError(400, 'Invalid Orbit agent fields.');
  return parsed.data;
}

export function createStandingAgentRoutes(deps: {
  preview: FeaturePreviewSelector;
  service?: StandingAgentsService;
  person(c: Context): AgentSchedulePerson | undefined;
  operator(request: Request): boolean;
  logger: Logger;
}) {
  const app = new Hono();
  const checkPreview = () =>
    requireFeaturePreview(deps.preview, STANDING_AGENT_PREVIEW, 'Orbit');
  const route =
    (
      operation: (
        c: Context,
        service: StandingAgentsService,
        person: NonNullable<ReturnType<typeof deps.person>> & {
          recheck(): void;
          operator(): boolean;
        },
      ) => unknown,
      status: 200 | 201 = 200,
    ) =>
    async (c: Context) => {
      c.header('Cache-Control', 'private, no-store');
      try {
        checkPreview();
        if (!deps.service)
          throw new StandingAgentError(
            503,
            'Orbit is unavailable on this Station.',
          );
        const person = deps.person(c);
        if (!person || requestMayBeAnAgent(c.req.raw))
          throw new StandingAgentError(
            403,
            'Sign in as a person to manage Orbit.',
          );
        const recheck = () => {
          checkPreview();
          if (deps.person(c)?.userId !== person.userId)
            throw new StandingAgentError(
              403,
              'Your Station access has changed.',
            );
        };
        return c.json(
          {
            success: true,
            data: await operation(c, deps.service, {
              ...person,
              recheck,
              operator: () => deps.operator(c.req.raw),
            }),
          },
          status,
        );
      } catch (error) {
        if (error instanceof FeaturePreviewDisabledError)
          return c.json(error.refusal, 404);
        if (error instanceof StandingAgentError)
          return c.json(
            { success: false, error: error.publicMessage, code: error.code },
            error.status,
          );
        if (!(error instanceof GrantsStoreUnavailableError))
          deps.logger.warn('Standing Agent request failed', {
            errorClass: error instanceof Error ? error.name : 'Unknown',
          });
        return c.json(
          {
            success: false,
            error:
              'Orbit is unavailable. Check the selected Agent, conversation and Station, then try again.',
          },
          503,
        );
      }
    };
  const operator = (c: Context) => {
    if (!deps.operator(c.req.raw))
      throw new StandingAgentError(
        403,
        'Only the Station operator can use a saved peer Station.',
      );
  };

  app.get(
    '/',
    route((c, service, person) =>
      service.inventory(person.userId, deps.operator(c.req.raw)),
    ),
  );
  app.get(
    '/agenda',
    route((_c, service, person) => service.agenda(person)),
  );
  app.get(
    '/:id/routines/:name/receipts/:logId',
    route((c, service, person) =>
      service.receipt(
        person,
        c.req.param('id') ?? '',
        c.req.param('name') ?? '',
        c.req.param('logId') ?? '',
      ),
    ),
  );
  app.get(
    '/:id',
    route((c, service, person) =>
      service.read(person.userId, c.req.param('id') ?? ''),
    ),
  );
  app.post(
    '/',
    route(async (c, service, person) => {
      const input = await body(c, create);
      if (input.host.kind === 'peer') operator(c);
      return service.create(person, input);
    }, 201),
  );
  app.patch(
    '/:id',
    route(async (c, service, person) =>
      service.update(person, c.req.param('id') ?? '', await body(c, update)),
    ),
  );
  app.delete(
    '/:id',
    route(async (c, service, person) => {
      await service.delete(person, c.req.param('id') ?? '');
      return null;
    }),
  );
  app.post(
    '/:id/start',
    route((c, service, person) => {
      const id = c.req.param('id') ?? '';
      if (service.read(person.userId, id).host.kind === 'peer') operator(c);
      return service.start(person, id);
    }),
  );
  app.get(
    '/:id/routines',
    route((c, service, person) =>
      service.routines(person, c.req.param('id') ?? ''),
    ),
  );
  app.get(
    '/:id/placement',
    route((c, service, person) =>
      service.placement(person, c.req.param('id') ?? ''),
    ),
  );
  app.get(
    '/:id/event-sources',
    route((c, service, person) => {
      service.read(person.userId, c.req.param('id') ?? '');
      return service.webhookSources(person);
    }),
  );
  app.get(
    '/:id/channels',
    route((c, service, person) =>
      service.channels(person, c.req.param('id') ?? ''),
    ),
  );
  const changeChannel = (bind: boolean) =>
    route(async (c, service, person) => {
      await service.changeChannel(
        person,
        c.req.param('id') ?? '',
        await body(c, channel),
        bind,
      );
      return null;
    });
  app.post('/:id/channels', changeChannel(true));
  app.delete('/:id/channels', changeChannel(false));
  app.post(
    '/:id/routines',
    route(async (c, service, person) => {
      await service.createRoutine(
        person,
        c.req.param('id') ?? '',
        await body(c, routine),
      );
      return null;
    }, 201),
  );
  app.post(
    '/:id/routines/:name/:action',
    route(async (c, service, person) => {
      const parsed = action.safeParse(c.req.param('action'));
      if (!parsed.success)
        throw new StandingAgentError(404, 'Routine action not found.');
      return (
        (await service.actOnRoutine(
          person,
          c.req.param('id') ?? '',
          c.req.param('name') ?? '',
          parsed.data,
        )) ?? null
      );
    }),
  );
  return app;
}
