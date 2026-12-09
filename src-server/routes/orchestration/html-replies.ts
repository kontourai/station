import type {
  HtmlReplyActionTargets,
  HtmlReplyReference,
  PreparedHtmlReply,
} from '@kontourai/station-contracts/html-reply';
import {
  HTML_REPLY_CHOICES_PREVIEW_ID,
  HTML_REPLY_LIMITS,
} from '@kontourai/station-contracts/html-reply';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger({ name: 'html-replies' });

import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  htmlReplyChoicesSchema,
  prepareHtmlReply,
} from '../../services/html-replies.js';
import { HtmlReplyRefusal } from '../../services/html-reply-errors.js';
import type { createHtmlReplyPages } from '../../services/orchestration/html-reply-pages.js';
import type { StationControlCaller } from '../../tools/station-control-shared.js';

const htmlReplyInput = z
  .object({
    html: z.string().max(HTML_REPLY_LIMITS.sourceBytes),
    height: z.number().int().min(100).max(2000).default(500),
    width: z.number().int().min(320).max(1920).default(1024),
    theme: z.enum(['light', 'dark']).default('dark'),
  })
  .strict();
const htmlReplyPublishInput = htmlReplyInput.extend({
  choices: htmlReplyChoicesSchema.optional(),
});

export function createHtmlReplyRoutes(deps: {
  pages: ReturnType<typeof createHtmlReplyPages>;
  choicesPreview?: FeaturePreviewSelector;
  actions?(
    sessionId: string,
    request: Request,
  ): HtmlReplyActionTargets | undefined;
  isInternalRequest(request: Request): boolean;
  resolveCaller(request: Request): StationControlCaller | null;
  sessionContext(
    sessionId: string,
  ): { conversationId: string; cwd: string } | undefined;
  capturePublisher?(
    sessionId: string,
  ):
    | ((conversationId: string, page: PreparedHtmlReply) => HtmlReplyReference)
    | null
    | undefined;
  /** The frame origin, only when this request's client can reach it. */
  frameOrigin?(c: Context): string | undefined;
  canReadSession(sessionId: string, request: Request): boolean;
  preview(
    page: { html: string; height: number },
    width: number,
    theme: 'light' | 'dark',
  ): Promise<unknown>;
}) {
  const app = new Hono();
  const choicesEnabled = () =>
    deps.choicesPreview?.select({
      enabled: () => true,
      disabled: () => false,
    }) ?? false;
  const disabled = () =>
    new FeaturePreviewDisabledError(
      HTML_REPLY_CHOICES_PREVIEW_ID,
      'Visual reply actions',
    ).refusal;
  const run = (operation: 'render' | 'preview') => async (c: Context) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    if (!deps.isInternalRequest(c.req.raw))
      return c.json({ success: false, error: 'Not found' }, 404);
    const caller = deps.resolveCaller(c.req.raw);
    const owner = caller && deps.sessionContext(caller.sessionId);
    if (!caller || !owner)
      return c.json(
        {
          success: false,
          error: 'A live conversation-bound caller is required',
        },
        403,
      );
    const publish =
      operation === 'render'
        ? deps.capturePublisher?.(caller.sessionId)
        : undefined;
    if (publish === null)
      return c.json(
        { success: false, error: 'A visual reply needs an active turn.' },
        409,
      );
    const body = await readBoundedRequestBody(
      c.req.raw,
      HTML_REPLY_LIMITS.sourceBytes * 6 +
        4096 +
        HTML_REPLY_LIMITS.choicesBytes * 6,
    );
    if (body.status !== 'ok')
      return c.json(
        {
          success: false,
          error: 'HTML reply body exceeds its limit or is invalid',
        },
        413,
      );
    try {
      const input = (
        operation === 'render' ? htmlReplyPublishInput : htmlReplyInput
      ).parse(JSON.parse(body.body));
      if (
        'choices' in input &&
        input.choices !== undefined &&
        !choicesEnabled()
      )
        return c.json(disabled(), 404);
      const page = await prepareHtmlReply(input, owner.cwd);
      if (
        !deps.resolveCaller(c.req.raw) ||
        !deps.sessionContext(caller.sessionId)
      )
        return c.json(
          { success: false, error: 'HTML reply caller is no longer current' },
          403,
        );
      if (operation === 'preview')
        return c.json({
          success: true,
          data: await deps.preview(page, input.width, input.theme),
        });
      if (page.choices && !choicesEnabled()) return c.json(disabled(), 404);
      return c.json({
        success: true,
        htmlReply: publish
          ? publish(owner.conversationId, page)
          : deps.pages.publish(caller.sessionId, owner.conversationId, page),
      });
    } catch (error) {
      logger.warn('HTML reply preparation or rendering failed', { error });
      return c.json(
        {
          success: false,
          error:
            error instanceof HtmlReplyRefusal
              ? error.reason
              : error instanceof z.ZodError || error instanceof SyntaxError
                ? 'Invalid HTML reply input'
                : 'HTML reply could not be prepared or rendered. Check workspace images and Chromium availability.',
        },
        400,
      );
    }
  };
  app.post('/render', run('render'));
  app.post('/preview', run('preview'));
  app.get('/:sessionId/:pageId', (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    const sessionId = c.req.param('sessionId');
    const pageId = c.req.param('pageId');
    if (
      !z.string().uuid().safeParse(pageId).success ||
      !deps.canReadSession(sessionId, c.req.raw)
    )
      return c.json({ success: false, error: 'Page not found' }, 404);
    const reference: HtmlReplyReference = { version: 1, sessionId, pageId };
    const page = deps.pages.read(reference);
    const interactive = choicesEnabled();
    return page
      ? c.json({
          success: true,
          data: interactive ? page : { ...page, choices: undefined },
          ...(interactive ? { interactive: true } : {}),
          actions: interactive
            ? deps.actions?.(sessionId, c.req.raw)
            : undefined,
          frameOrigin: deps.frameOrigin?.(c),
        })
      : c.json({ success: false, error: 'Page not found' }, 404);
  });
  return app;
}
