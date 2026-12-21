/**
 * `GET /api/projects/:slug/open-factory` (#6582): what the Project's
 * `factory.yaml` declares, read on request.
 *
 * The caller must be the current Project operator; anyone else, like an unknown Project, gets the
 * same 404, because the answer describes the host checkout. The route reads
 * and returns; nothing is written, fetched or run.
 */
import type { ProjectOpenFactoryView } from '@kontourai/station-contracts/project-open-factory';
import { type Context, Hono } from 'hono';
import { ProjectOpenFactoryUnavailableError } from '../../services/projects/project-open-factory.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger({ name: 'project-open-factory-routes' });
const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;
/** Fixed sentences: an inspector failure's own words never leave the host. */
const UNAVAILABLE: Record<
  ProjectOpenFactoryUnavailableError['reason'],
  string
> = {
  'timed-out': 'Reading the factory took too long. Try again.',
  'inspector-failed': 'Open Factory inspection is unavailable on this Station.',
};

export interface ProjectOpenFactoryAdmission {
  projectId: string;
  /** Still the same Project and the same current operator. */
  isCurrent(): boolean | Promise<boolean>;
}

export interface ProjectOpenFactoryRouteDeps {
  /** The current Project operator's admission; `undefined` refuses as not found. */
  authorize(
    request: Request,
    slug: string,
  ): Promise<ProjectOpenFactoryAdmission | undefined>;
  /** The Project's verified checkout root, or `undefined` when it has none. */
  resolveCheckoutRoot(slug: string): Promise<string | undefined>;
  read(
    projectId: string,
    root: string | undefined,
  ): Promise<ProjectOpenFactoryView>;
}

/** 503 in fixed words; an unexpected failure is logged without its detail reaching the caller. */
function readFailure(c: Context, error: unknown) {
  const known = error instanceof ProjectOpenFactoryUnavailableError;
  if (!known) logger.error('Open Factory read failed');
  return c.json(
    {
      success: false,
      error: known
        ? UNAVAILABLE[error.reason]
        : 'Station could not read this Project’s factory. Try again.',
    },
    503,
    NO_STORE,
  );
}

export function createProjectOpenFactoryRoutes(
  deps: ProjectOpenFactoryRouteDeps,
) {
  const app = new Hono();
  const notFound = (c: Context) =>
    c.json({ success: false, error: 'Project not found' }, 404, NO_STORE);

  app.get('/:slug/open-factory', async (c) => {
    const slug = c.req.param('slug');
    if (!slug) return notFound(c);
    const admission = await deps.authorize(c.req.raw, slug);
    const isCurrent = async () =>
      admission !== undefined &&
      (await admission.isCurrent()) &&
      !c.req.raw.signal.aborted;
    if (!admission || !(await isCurrent())) return notFound(c);
    try {
      const root = await deps.resolveCheckoutRoot(slug);
      if (!(await isCurrent())) return notFound(c);
      const view = await deps.read(admission.projectId, root);
      if (view.projectId !== admission.projectId) return notFound(c);
      return guardProjectResponse(
        c.json({ success: true, data: view }, 200, NO_STORE),
        isCurrent,
      );
    } catch (error) {
      return readFailure(c, error);
    }
  });

  return app;
}
