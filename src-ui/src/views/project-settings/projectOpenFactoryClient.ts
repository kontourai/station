import {
  PROJECT_OPEN_FACTORY_VERSION,
  type ProjectOpenFactoryView,
} from '@kontourai/station-contracts/project-open-factory';
import { type ApiRequestScope, getJson } from '@kontourai/station-sdk/client';

/** The answer is bounded on the server; this only stops a runaway body. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const READ_ERRORS = {
  'preview-off':
    'This preview is off. Turn it on in Settings → Advanced → Feature previews.',
  'not-found':
    'Only this Project’s operator can inspect its factory, on a Station that supports it.',
  unavailable: 'Station could not read this Project’s factory. Try again.',
};

export class ProjectOpenFactoryReadError extends Error {
  constructor(readonly kind: keyof typeof READ_ERRORS) {
    super(READ_ERRORS[kind]);
    this.name = 'ProjectOpenFactoryReadError';
  }
}

export function factoryReadFailure(error: unknown) {
  return READ_ERRORS[
    error instanceof ProjectOpenFactoryReadError ? error.kind : 'unavailable'
  ];
}

/**
 * `GET /api/projects/:slug/open-factory`. Asked only when a person chooses
 * to inspect; the view is checked to belong to `projectId` before it is shown.
 */
export async function fetchProjectOpenFactory(
  authority: ApiRequestScope,
  slug: string,
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectOpenFactoryView> {
  const response = await getJson(
    `${authority.apiBase}/api/projects/${encodeURIComponent(slug)}/open-factory`,
    { requestScope: authority, signal, maxResponseBytes: MAX_RESPONSE_BYTES },
  );
  const body = (await response.json().catch(() => undefined)) as
    | { success?: unknown; data?: unknown; code?: unknown }
    | undefined;
  if (response.status === 404 && body?.code === 'feature_preview_disabled')
    throw new ProjectOpenFactoryReadError('preview-off');
  if (response.status === 404 || response.status === 501)
    throw new ProjectOpenFactoryReadError('not-found');
  if (!response.ok) throw new ProjectOpenFactoryReadError('unavailable');
  const view = body?.data as ProjectOpenFactoryView | undefined;
  if (
    body?.success !== true ||
    !view ||
    view.version !== PROJECT_OPEN_FACTORY_VERSION ||
    view.projectId !== projectId
  )
    throw new ProjectOpenFactoryReadError('unavailable');
  return view;
}
