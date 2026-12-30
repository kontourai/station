import { Hono } from 'hono';
import { readBoundedRequestBody } from '../security/bounded-request-body.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../services/feature-previews/feature-preview-registry.js';
import type { MediaToolsAcquisition } from '../services/media-tools/media-tools-acquisition.js';
import type { MediaToolComponent } from '../services/media-tools/media-tools-pins.js';

const operatorRequired = {
  success: false,
  code: 'operator-required',
  persisted: false,
  error: 'Only the Station operator can start a download.',
};

export function createMediaToolsRoutes(deps: {
  tools: Pick<MediaToolsAcquisition, 'status' | 'startDownload'>;
  preview: FeaturePreviewSelector;
  authorizeOperator(request: Request): Promise<boolean>;
  isRequestPrincipalCurrent(request: Request): boolean;
}) {
  const app = new Hono();
  app.on(['GET', 'POST'], '*', async (c, next) => {
    if (
      !deps.isRequestPrincipalCurrent(c.req.raw) ||
      !(await deps.authorizeOperator(c.req.raw))
    )
      return c.json(
        c.req.method === 'POST'
          ? operatorRequired
          : { success: false, code: 'operator-required' },
        403,
      );
    await next();
  });
  app.on(['GET', 'POST'], '*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    try {
      requireFeaturePreview(
        deps.preview,
        'walkthroughs',
        'Walkthroughs or Local speech',
      );
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(
          {
            ...error.refusal,
            ...(c.req.method === 'POST' ? { persisted: false } : {}),
          },
          404,
        );
      throw error;
    }
    await next();
  });
  app.get('/status', async (c) =>
    c.json({ success: true, data: await deps.tools.status() }),
  );
  app.post('/download', async (c) => {
    const refuse = (code: string, error: string) =>
      c.json({ success: false, persisted: false, code, error }, 400);
    const body = await readBoundedRequestBody(c.req.raw, 4096);
    if (body.status !== 'ok')
      return refuse(
        body.status,
        'Station could not read the download request.',
      );
    let input: unknown;
    try {
      input = JSON.parse(body.body);
    } catch {
      return refuse('invalid-input', 'The download request is invalid.');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return refuse('invalid-input', 'The download request is invalid.');
    const value = input as Record<string, unknown>;
    if (value.consent !== true)
      return refuse('consent-required', 'Confirm the download first.');
    if (
      Object.keys(value).some(
        (key) => !['consent', 'components'].includes(key),
      ) ||
      (value.components !== undefined &&
        (!Array.isArray(value.components) ||
          value.components.length === 0 ||
          value.components.some(
            (v: unknown) =>
              typeof v !== 'string' ||
              !['ffmpeg', 'speech-runtime', 'speech-model'].includes(v),
          )))
    )
      return refuse(
        'invalid-components',
        'Choose the speech files to download.',
      );
    if (!deps.isRequestPrincipalCurrent(c.req.raw))
      return c.json(operatorRequired, 403);
    try {
      requireFeaturePreview(
        deps.preview,
        'walkthroughs',
        'Walkthroughs or Local speech',
      );
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json({ ...error.refusal, persisted: false }, 404);
      throw error;
    }
    const { status } = await deps.tools.startDownload({
      consent: true,
      components: value.components as MediaToolComponent[] | undefined,
    });
    return c.json({ success: true, data: status }, 202);
  });
  return app;
}
