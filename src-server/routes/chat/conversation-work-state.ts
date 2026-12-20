import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod/v3';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  conversationAcknowledgementKey,
  type IsOwnerDevice,
} from '../../services/orchestration/conversation-acknowledgement-store.js';
import type { ConversationWorkStateStore } from '../../services/orchestration/conversation-work-state-store.js';

const change = z.union([
  z.object({ settled: z.boolean() }).strict(),
  z
    .object({
      snoozeUntil: z
        .number()
        .int()
        .refine((until) => {
          const now = Date.now();
          return until > now && until <= now + 30 * 86_400_000;
        })
        .nullable(),
      expectedRevision: z.number().int().nonnegative().safe(),
      snapshot: z.number().int().nonnegative().safe(),
    })
    .strict(),
]);
const hiding = z.object({ hidden: z.boolean() }).strict();
/**
 * Preview-only personal inbox resolution; every write rechecks conversation
 * admission. A third-party Session is not settled but hidden, by its thread
 * id, behind the same person key and Session read check.
 *
 * One optional addition behind its own preview: `autoSettled` (#5105),
 * absent unless `deps.autoSettled` is given and says so at the moment of the
 * request. Without it every route here answers as it does on a Station that
 * does not have it.
 */
export function createConversationWorkStateRoutes(deps: {
  store: Pick<
    ConversationWorkStateStore,
    | 'read'
    | 'set'
    | 'readSnoozes'
    | 'snoozeSnapshot'
    | 'setSnooze'
    | 'readHidden'
    | 'setHidden'
    | 'readAutoSettled'
  >;
  preview: FeaturePreviewSelector;
  authorityFor(request: Request): SessionReadAuthority;
  isOwnerDevice: IsOwnerDevice;
  canRead(
    conversationId: string,
    authority: SessionReadAuthority,
  ): Promise<boolean>;
  canReadSession(sessionId: string, authority: SessionReadAuthority): boolean;
  current(request: Request): boolean;
  /**
   * #5105: whether the read names the chats settled because their pull
   * requests merged: both of its previews on, on a self-hosted Station.
   */
  autoSettled?(): boolean;
}) {
  const app = new Hono();
  const enabled = () =>
    deps.preview.select({
      enabled: () => true,
      disabled: () => false,
    });
  const disabled = (c: Context) =>
    c.json(
      {
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'conversation-resolution',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
        error:
          'Enable Open and Settled inbox in Settings → Advanced → Feature previews.',
      },
      404,
    );
  const guard: MiddlewareHandler = async (c, next) => {
    if (!enabled()) return disabled(c);
    if (!deps.current(c.req.raw))
      return c.json(
        { success: false, error: 'Request authority expired' },
        403,
      );
    return next();
  };
  app.use('/work-state', guard);
  app.use('/:id/work-state', guard);
  app.use('/:id/inbox-hidden', guard);
  const person = (request: Request) =>
    conversationAcknowledgementKey(
      deps.authorityFor(request),
      deps.isOwnerDevice,
    );
  app.get('/work-state', (c) => {
    const key = person(c.req.raw);
    if (!key)
      return c.json(
        { success: false, error: 'A person credential is required' },
        403,
      );
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      success: true,
      data: {
        settled: deps.store.read(key),
        hidden: deps.store.readHidden(key),
        snoozes: deps.store.readSnoozes(key),
        snoozeSnapshot: deps.store.snoozeSnapshot(),
        ...(deps.autoSettled?.()
          ? { autoSettled: deps.store.readAutoSettled(key) }
          : {}),
      },
    });
  });
  app.put('/:id/work-state', async (c) => {
    const key = person(c.req.raw);
    if (!key)
      return c.json(
        { success: false, error: 'A person credential is required' },
        403,
      );
    const id = c.req.param('id');
    if (!id || id.length > 512)
      return c.json(
        { success: false, error: 'Invalid conversation identity' },
        400,
      );
    const parsed = change.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        { success: false, error: 'Invalid settlement or snooze change' },
        400,
      );
    if (!(await deps.canRead(id, deps.authorityFor(c.req.raw))))
      return c.json({ success: false, error: 'Conversation not found' }, 404);
    // The preview may have been turned off while the body and access read.
    if (!enabled()) return disabled(c);
    if (!deps.current(c.req.raw) || c.req.raw.signal.aborted)
      return c.json(
        { success: false, error: 'Request authority expired' },
        403,
      );
    if ('snoozeUntil' in parsed.data) {
      if (
        !deps.store.setSnooze(
          key,
          id,
          parsed.data.snoozeUntil,
          parsed.data.expectedRevision,
          parsed.data.snapshot,
        )
      )
        return c.json(
          { success: false, error: 'Snooze changed on Station' },
          409,
        );
    } else
      deps.store.set(key, id, parsed.data.settled, new Date().toISOString());
    return c.json({ success: true });
  });
  app.put('/:id/inbox-hidden', async (c) => {
    const key = person(c.req.raw);
    if (!key)
      return c.json(
        { success: false, error: 'A person credential is required' },
        403,
      );
    const id = c.req.param('id');
    if (!id || id.length > 512)
      return c.json({ success: false, error: 'Invalid session identity' }, 400);
    const parsed = hiding.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ success: false, error: 'hidden must be a boolean' }, 400);
    if (!deps.canReadSession(id, deps.authorityFor(c.req.raw)))
      return c.json({ success: false, error: 'Session not found' }, 404);
    if (!enabled()) return disabled(c);
    if (!deps.current(c.req.raw) || c.req.raw.signal.aborted)
      return c.json(
        { success: false, error: 'Request authority expired' },
        403,
      );
    deps.store.setHidden(key, id, parsed.data.hidden, new Date().toISOString());
    return c.json({ success: true });
  });
  return app;
}
