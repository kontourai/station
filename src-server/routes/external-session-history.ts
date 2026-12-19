import { EXTERNAL_SESSION_HISTORY_PROVIDERS } from '@kontourai/station-contracts/orchestration';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { isOperatorInPersonNotAgent } from '../security/coding-authority.js';
import { isBoundRuntimeOwner } from '../security/runtime-request-security.js';
import {
  type ArchiveAdmission,
  type AttachedSessionFollowService,
  ExternalSessionHistoryUnavailable,
} from '../services/orchestration/attached-session-follow-service.js';
import {
  ExternalSessionHistoryRefusedError,
  type ExternalSessionHistorySettingsStore,
} from '../services/orchestration/external-session-history-settings.js';

const listQuery = z.object({
  offset: z.coerce.number().int().min(0).max(4096).default(0),
  provider: z.enum(EXTERNAL_SESSION_HISTORY_PROVIDERS).optional(),
  search: z.string().max(120).default(''),
});
const archiveId = z.string().regex(/^[0-9a-f]{64}$/);
const archiveCursor = z.string().uuid().optional();
const importOperationId = z.string().regex(/^[0-9a-f]{32}$/);
const settingsUpdate = z
  .object({
    enabled: z.boolean().optional(),
    providers: z
      .object(
        Object.fromEntries(
          EXTERNAL_SESSION_HISTORY_PROVIDERS.map((provider) => [
            provider,
            z.boolean().optional(),
          ]),
        ) as Record<
          (typeof EXTERNAL_SESSION_HISTORY_PROVIDERS)[number],
          z.ZodOptional<z.ZodBoolean>
        >,
      )
      .strict()
      .optional(),
  })
  .strict();

export interface ExternalSessionHistoryRouteDeps {
  follow: Pick<
    AttachedSessionFollowService,
    'listArchive' | 'readArchive' | 'importArchive' | 'cancelArchiveImport'
  >;
  /** The setting and its per-provider consents, read at every check. */
  settings: ExternalSessionHistorySettingsStore;
}

export function createExternalSessionHistoryRoutes(
  options: ExternalSessionHistoryRouteDeps & {
    isOwnerCurrent: (request: Request) => boolean;
  },
) {
  const app = new Hono();
  function assertOwner(c: Context) {
    if (!isBoundRuntimeOwner(c.req.raw) || !options.isOwnerCurrent(c.req.raw)) {
      throw new ExternalArchiveAccessError();
    }
  }
  function assertCurrent(c: Context, provider?: string) {
    assertOwner(c);
    options.settings.assertAdmitted(provider);
    c.req.raw.signal.throwIfAborted();
  }

  function admit(c: Context): ArchiveAdmission {
    c.header('Cache-Control', 'no-store');
    assertCurrent(c);
    return (provider) => assertCurrent(c, provider);
  }

  app.onError((error, c) => {
    if (error instanceof ExternalSessionHistoryRefusedError)
      return c.json(error.refusal, 404);
    if (error instanceof ExternalArchiveAccessError)
      return c.json(
        { success: false, error: 'Station owner access required.' },
        403,
      );
    if (error instanceof z.ZodError)
      return c.json({ success: false, error: 'Invalid history request.' }, 400);
    if (c.req.raw.signal.aborted)
      return c.json(
        { success: false, error: 'History request canceled.' },
        409,
      );
    if (error instanceof ExternalSessionHistoryUnavailable)
      return c.json(
        { success: false, error: error.publicMessage, code: error.code },
        error.status,
      );
    return c.json(
      { success: false, error: 'Third-party history is unavailable.' },
      503,
    );
  });

  // The setting itself. Reading and changing it need the same owner
  // standing as browsing; a request that may be an agent's cannot change it.
  app.get('/settings', (c) => {
    c.header('Cache-Control', 'no-store');
    assertOwner(c);
    return c.json({ success: true, data: options.settings.read() });
  });
  app.put('/settings', async (c) => {
    c.header('Cache-Control', 'no-store');
    assertOwner(c);
    if (!isOperatorInPersonNotAgent(c.req.raw))
      throw new ExternalArchiveAccessError();
    const patch = settingsUpdate.parse(await c.req.json().catch(() => null));
    const data = await options.settings.update(patch);
    return c.json({ success: true, data });
  });

  app.get('/', async (c) => {
    const admitted = admit(c);
    const input = listQuery.parse(c.req.query());
    const assertAdmission: ArchiveAdmission = (provider) =>
      admitted(provider ?? input.provider);
    assertAdmission();
    // Without a provider, list only the consented ones, as of this request.
    const providers = input.provider
      ? undefined
      : options.settings.consentedProviders();
    if (providers?.length === 0)
      throw new ExternalSessionHistoryRefusedError('provider_not_consented');
    const data = await options.follow.listArchive(
      { ...input, providers },
      assertAdmission,
    );
    return c.json({ success: true, data });
  });
  app.get('/:id/transcript', async (c) => {
    const assertAdmission = admit(c);
    const data = await options.follow.readArchive(
      archiveId.parse(c.req.param('id')),
      archiveCursor.parse(c.req.query('cursor')),
      c.req.query('from') === 'start',
      assertAdmission,
    );
    return c.json({ success: true, data });
  });
  app.post('/:id/import', async (c) => {
    const assertAdmission = admit(c);
    const data = await options.follow.importArchive(
      archiveId.parse(c.req.param('id')),
      importOperationId.parse(c.req.query('operationId')),
      assertAdmission,
      c.req.raw.signal,
    );
    return c.json({ success: true, data });
  });
  app.delete('/:id/import/:operationId', async (c) => {
    const assertAdmission = admit(c);
    await options.follow.cancelArchiveImport(
      archiveId.parse(c.req.param('id')),
      importOperationId.parse(c.req.param('operationId')),
    );
    assertAdmission();
    return c.body(null, 204);
  });
  return app;
}

class ExternalArchiveAccessError extends Error {}
