import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import {
  WorkFactsChanged,
  workFactsQuery,
} from '../../services/projects/project-work-facts.js';
import {
  WorkEditError,
  type WorkFollowUp,
  workEdit,
} from '../../services/projects/work-follow-up.js';
import { saveReviewDraft } from '../../services/projects/work-review-draft.js';

export function createWorkFollowUpRoutes(work: WorkFollowUp) {
  const app = new Hono();
  // Only digests survive the request. Each delta carries the entire current key set,
  // so removal and access changes also evict rows on the client.
  let previous: { revision: string; hashes: Map<string, string> } | undefined;
  app.on(['GET', 'POST'], ['/', '/review-draft'], async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    if (!work.enabled())
      return c.json(
        {
          success: false,
          code: 'feature_preview_disabled',
          previewId: 'work-follow-up',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
          error: 'Enable Work map in Settings → Advanced → Feature previews.',
        },
        404,
      );
    if (!work.allowed(c.req.raw))
      return c.json(
        {
          success: false,
          error: 'Work map is available to the Station owner.',
        },
        403,
      );
    await next();
  });
  app.onError((error, c) =>
    error instanceof WorkEditError
      ? c.json({ success: false, error: error.publicMessage }, 409)
      : c.json(
          {
            success: false,
            error: 'Work map unavailable. Check Station storage and retry.',
          },
          503,
        ),
  );
  app.get('/review-draft', (c) => {
    const data = work.drafts.read(c.req.raw);
    if (!data) return c.json({ success: false, error: 'Access changed.' }, 403);
    return c.json({ success: true, data });
  });
  app.post('/review-draft', async (c) => {
    const body = await readBoundedRequestBody(c.req.raw, 2048);
    let raw: unknown;
    try {
      if (body.status === 'ok') raw = JSON.parse(body.body);
    } catch {
      return c.json({ success: false, error: 'Invalid JSON.' }, 400);
    }
    const edit = saveReviewDraft.safeParse(raw);
    if (!edit.success)
      return c.json(
        { success: false, error: 'Check the review choices.' },
        400,
      );
    const data = await work.drafts.save(c.req.raw, edit.data);
    if (!data || !work.allowed(c.req.raw))
      return c.json({ success: false, error: 'Access changed.' }, 403);
    if (data === 'conflict')
      return c.json(
        { success: false, error: 'Review the latest draft before saving.' },
        409,
      );
    return c.json({ success: true, data });
  });
  app.get('/', async (c) => {
    if (c.req.query('projection') === 'review-selection') {
      const data = work.reviewSelection(c.req.raw);
      if (!work.allowed(c.req.raw))
        return c.json({ success: false, error: 'Access changed.' }, 403);
      return c.json({ success: true, data });
    }
    if (c.req.query('projection') === 'work-facts') {
      const projectId = c.req.query('projectId');
      const query = workFactsQuery(c.req.query());
      if (!projectId || !query)
        return c.json(
          { success: false, error: 'Invalid Project or page.' },
          400,
        );
      try {
        const data = await work.workFacts(c.req.raw, projectId, query);
        if (!work.allowed(c.req.raw))
          return c.json({ success: false, error: 'Access changed.' }, 403);
        return c.json({ success: true, data });
      } catch (error) {
        if (error instanceof WorkFactsChanged)
          return c.json(
            { success: false, error: 'Work changed. Refresh the first page.' },
            409,
          );
        throw error;
      }
    }
    const data = work.read(c.req.raw);
    const hashes = new Map(
      data.items.map((i) => [
        i.key,
        createHash('sha256').update(JSON.stringify(i)).digest('hex'),
      ]),
    );
    const revision = createHash('sha256')
      .update(JSON.stringify([...hashes]))
      .digest('hex');
    const prior =
      previous && c.req.query('since') === previous.revision
        ? previous.hashes
        : undefined;
    previous = { revision, hashes };
    if (!work.allowed(c.req.raw))
      return c.json({ success: false, error: 'Access changed.' }, 403);
    return c.json({
      success: true,
      data: {
        ...data,
        revision,
        ...(prior
          ? {
              keys: [...hashes.keys()],
              items: data.items.filter(
                (i) => hashes.get(i.key) !== prior.get(i.key),
              ),
            }
          : {}),
      },
    });
  });
  app.post('/', async (c) => {
    const body = await readBoundedRequestBody(c.req.raw, 12_288);
    if (body.status !== 'ok')
      return c.json({ success: false, error: 'Invalid follow-up.' }, 400);
    let raw: unknown;
    try {
      raw = JSON.parse(body.body);
    } catch {
      return c.json({ success: false, error: 'Invalid JSON.' }, 400);
    }
    const result = workEdit.safeParse(raw);
    if (!result.success)
      return c.json(
        { success: false, error: 'Check the follow-up fields.' },
        400,
      );
    await work.save(c.req.raw, result.data);
    return c.json({ success: true, data: { saved: true } });
  });
  return app;
}
