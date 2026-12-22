import {
  OPEN_FACTORY_RUN_PREVIEW_FORMAT,
  OPEN_FACTORY_RUN_VIEW_FORMAT,
  OPEN_FACTORY_RUNS_API_PATH,
  type OpenFactoryRunCancelRequest,
  type OpenFactoryRunDiagnostic,
  type OpenFactoryRunGrantRequest,
  type OpenFactoryRunGrantView,
  type OpenFactoryRunLaunchRequest,
  type OpenFactoryRunPreview,
  type OpenFactoryRunPreviewRequest,
  type OpenFactoryRunRefusalCode,
  type OpenFactoryRunResponseRequest,
  type OpenFactoryRunResumeRequest,
  type OpenFactoryRunSummary,
  type OpenFactoryRunView,
} from '@kontourai/station-contracts/open-factory-run';
import { mutateJson } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  getJson,
  StationRequestTimeoutError,
} from '@kontourai/station-sdk/client';

/** Views carry plans, prompts and change paths; bounded on the server. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Why a Factory run request did not succeed. `message` is safe to show.
 *
 * - `preview-off`: the `open-factory-runs` preview is off. Reads, grant
 *   revoke and cancel still work; nothing can start or move a run.
 * - `unsupported`: this Station has no such route (older or hosted Station).
 * - `refused`: a typed refusal; `code` says which.
 * - `unknown-outcome`: the request may have reached Station but no answer
 *   came back. Retry with the same request id or idempotency key.
 * - `unavailable`: anything else.
 */
export class OpenFactoryRunRequestError extends Error {
  constructor(
    readonly kind:
      | 'preview-off'
      | 'unsupported'
      | 'refused'
      | 'unknown-outcome'
      | 'unavailable',
    readonly description: string,
    readonly code: OpenFactoryRunRefusalCode | null = null,
    readonly extra: {
      revision?: number;
      diagnostics?: OpenFactoryRunDiagnostic[];
    } = {},
  ) {
    super(description);
    this.name = 'OpenFactoryRunRequestError';
  }
}

const PREVIEW_OFF_MESSAGE =
  'Factory runs are off. Turn them on in Settings › Advanced › Feature previews.';

/** Copy for refusals the operator can act on; server diagnostics never become UI copy. */
const REFUSAL_COPY: Record<OpenFactoryRunRefusalCode, string> = {
  open_factory_invalid_request: 'Check the request fields and try again.',
  open_factory_blocked:
    'The current blueprint or mapping cannot run on this Station.',
  open_factory_note_required:
    'Add the required note before recording your answer.',
  open_factory_answer_refused: 'Choose an answer from the reviewed list.',
  open_factory_operator_required:
    'Only the Station operator, in person, can use Factory runs.',
  open_factory_project_not_found: 'This Project is not on this Station.',
  open_factory_checkout_unavailable:
    'This Project has no readable git checkout on this Station.',
  open_factory_review_stale:
    'The blueprint or checkout changed since your review. Review it again.',
  open_factory_grant_not_found: 'That access grant no longer exists.',
  open_factory_grant_unusable:
    'The access for this run was revoked or expired. The run can only be canceled.',
  open_factory_idempotency_conflict:
    'That request was already used for something else. Start again.',
  open_factory_run_not_found: 'This run no longer exists.',
  open_factory_task_not_permitted: 'You need access to this run’s Task.',
  open_factory_stale:
    'The run changed before your request arrived. Check its current state.',
  open_factory_definition_changed:
    'The blueprint, checkout or host changed since access was granted. The run stays paused.',
  open_factory_terminal: 'This run has already ended.',
  open_factory_unavailable:
    'Station could not complete this request. Try again.',
};

async function settle<T>(
  send: () => Promise<Response>,
  accept: (data: unknown) => data is T,
  kind: 'read' | 'write' = 'write',
): Promise<T> {
  let response: Response;
  try {
    response = await send();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError')
      throw error;
    if (kind === 'read')
      throw new OpenFactoryRunRequestError(
        'unavailable',
        'Couldn’t reach Station. Try again.',
      );
    // The request may have reached Station; only a retry with the same
    // request id or idempotency key can tell.
    throw new OpenFactoryRunRequestError(
      'unknown-outcome',
      error instanceof StationRequestTimeoutError
        ? 'Station took too long to answer. Retry to find out whether it went through.'
        : 'No answer from Station. Retry to find out whether it went through.',
    );
  }
  const body = (await response.json().catch(() => undefined)) as
    | {
        success?: unknown;
        data?: unknown;
        code?: unknown;
        revision?: unknown;
        diagnostics?: unknown;
      }
    | undefined;
  if (response.status === 404 && body?.code === 'feature_preview_disabled')
    throw new OpenFactoryRunRequestError('preview-off', PREVIEW_OFF_MESSAGE);
  if (body?.success === false && typeof body.code === 'string') {
    const code = body.code as OpenFactoryRunRefusalCode;
    throw new OpenFactoryRunRequestError(
      'refused',
      Object.hasOwn(REFUSAL_COPY, code)
        ? REFUSAL_COPY[code]
        : 'Station refused this request.',
      code,
      {
        ...(typeof body.revision === 'number'
          ? { revision: body.revision }
          : {}),
        ...(Array.isArray(body.diagnostics)
          ? { diagnostics: body.diagnostics as OpenFactoryRunDiagnostic[] }
          : {}),
      },
    );
  }
  if (response.status === 404 || response.status === 405)
    throw new OpenFactoryRunRequestError(
      'unsupported',
      'This Station doesn’t offer factory runs.',
    );
  if (!response.ok || body?.success !== true || !accept(body.data))
    throw new OpenFactoryRunRequestError(
      'unavailable',
      'Station answered with something other than a factory run.',
    );
  return body.data;
}

const base = (scope: ApiRequestScope) =>
  `${scope.apiBase}${OPEN_FACTORY_RUNS_API_PATH}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isPreviewFor(projectId: string) {
  return (value: unknown): value is OpenFactoryRunPreview =>
    isRecord(value) &&
    value.format === OPEN_FACTORY_RUN_PREVIEW_FORMAT &&
    isRecord(value.project) &&
    value.project.id === projectId;
}

function isRunView(value: unknown): value is OpenFactoryRunView {
  return (
    isRecord(value) &&
    value.format === OPEN_FACTORY_RUN_VIEW_FORMAT &&
    typeof value.id === 'string' &&
    typeof value.revision === 'number'
  );
}

function isGrantFor(projectId: string) {
  return (value: unknown): value is OpenFactoryRunGrantView =>
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.projectId === projectId;
}

const isRunResult = (
  value: unknown,
): value is { run: OpenFactoryRunView; replayed: boolean } =>
  isRecord(value) &&
  isRunView(value.run) &&
  typeof value.replayed === 'boolean';

const write = (
  scope: ApiRequestScope,
  path: string,
  body: unknown,
  signal?: AbortSignal,
) =>
  mutateJson(
    `${base(scope)}${path}`,
    'POST',
    {
      requestScope: scope,
      maxResponseBytes: MAX_RESPONSE_BYTES,
      // A stage can take up to two minutes. The host bounds a grant to 30 minutes.
      ...(path === '/runs' ||
      path.endsWith('/resume') ||
      path.endsWith('/responses')
        ? { timeoutMs: 30 * 60 * 1000 }
        : {}),
      ...(signal ? { signal } : {}),
    },
    body,
  );

/** `POST /preview`. Read-only; a preview is never permission. */
export function previewOpenFactoryRun(
  scope: ApiRequestScope,
  request: OpenFactoryRunPreviewRequest,
  signal?: AbortSignal,
) {
  return settle(
    () => write(scope, '/preview', request, signal),
    isPreviewFor(request.projectId),
    'read',
  );
}

/** `POST /grants`: the request must match the preview the operator read. */
export function grantOpenFactoryRun(
  scope: ApiRequestScope,
  request: OpenFactoryRunGrantRequest,
) {
  return settle(
    () => write(scope, '/grants', request),
    isGrantFor(request.projectId),
  );
}

/** `POST /grants/:id/revoke`. Works with the preview off. */
export function revokeOpenFactoryGrant(
  scope: ApiRequestScope,
  grantId: string,
  projectId: string,
) {
  return settle(
    () =>
      write(scope, `/grants/${encodeURIComponent(grantId)}/revoke`, undefined),
    isGrantFor(projectId),
  );
}

/** `POST /runs`. Retry with the same key after an unknown outcome. */
export function launchOpenFactoryRun(
  scope: ApiRequestScope,
  request: OpenFactoryRunLaunchRequest,
) {
  return settle(() => write(scope, '/runs', request), isRunResult);
}

/** `GET /runs?projectId=`. Runs whose Task you can't use are left out. */
export function listOpenFactoryRuns(
  scope: ApiRequestScope,
  projectId: string,
  signal?: AbortSignal,
) {
  return settle(
    () =>
      getJson(`${base(scope)}/runs?${new URLSearchParams({ projectId })}`, {
        requestScope: scope,
        maxResponseBytes: MAX_RESPONSE_BYTES,
        ...(signal ? { signal } : {}),
      }),
    (value): value is OpenFactoryRunSummary[] =>
      Array.isArray(value) &&
      value.every(
        (entry) =>
          isRecord(entry) &&
          typeof entry.id === 'string' &&
          entry.projectId === projectId,
      ),
    'read',
  );
}

/** `GET /runs/:id`. */
export function readOpenFactoryRun(
  scope: ApiRequestScope,
  runId: string,
  signal?: AbortSignal,
) {
  return settle(
    () =>
      getJson(`${base(scope)}/runs/${encodeURIComponent(runId)}`, {
        requestScope: scope,
        maxResponseBytes: MAX_RESPONSE_BYTES,
        ...(signal ? { signal } : {}),
      }),
    (value): value is OpenFactoryRunView =>
      isRunView(value) && value.id === runId,
    'read',
  );
}

/** `POST /runs/:id/responses`. A replay with the same id and body is safe. */
export function respondToOpenFactoryGate(
  scope: ApiRequestScope,
  runId: string,
  request: OpenFactoryRunResponseRequest,
) {
  return settle(
    () => write(scope, `/runs/${encodeURIComponent(runId)}/responses`, request),
    isRunResult,
  );
}

/** `POST /runs/:id/resume`. */
export function resumeOpenFactoryRun(
  scope: ApiRequestScope,
  runId: string,
  request: OpenFactoryRunResumeRequest,
) {
  return settle(
    () => write(scope, `/runs/${encodeURIComponent(runId)}/resume`, request),
    (value): value is OpenFactoryRunView =>
      isRunView(value) && value.id === runId,
  );
}

/** `POST /runs/:id/cancel`. Works with the preview off. */
export function cancelOpenFactoryRun(
  scope: ApiRequestScope,
  runId: string,
  request: OpenFactoryRunCancelRequest,
) {
  return settle(
    () => write(scope, `/runs/${encodeURIComponent(runId)}/cancel`, request),
    isRunResult,
  );
}

/**
 * A client-chosen request id or idempotency key (8–128 of `[A-Za-z0-9_-]`).
 * `getRandomValues`, not `randomUUID`: a Station opened over plain HTTP on a
 * LAN address is not a secure context, where `randomUUID` is absent.
 */
export function newOpenFactoryRequestKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

function policyResult(value: unknown): value is { runId: string | null } {
  return (
    isRecord(value) && (value.runId === null || typeof value.runId === 'string')
  );
}
export function readFactoryPolicy(
  scope: ApiRequestScope,
  projectId: string,
  signal: AbortSignal,
) {
  return settle(
    () =>
      getJson(
        `${base(scope)}/policy?projectId=${encodeURIComponent(projectId)}`,
        { requestScope: scope, signal },
      ),
    policyResult,
    'read',
  );
}
export function updateFactoryPolicy(
  scope: ApiRequestScope,
  projectId: string,
  runId: string | null,
  expectedRunId: string | null,
) {
  return settle(
    () => write(scope, '/policy', { projectId, runId, expectedRunId }),
    policyResult,
  );
}
export const openFactoryRunKeys = {
  list: (scope: ApiRequestScope, projectId: string) =>
    [
      'open-factory-runs',
      scope.apiBase,
      scope.authorityKey,
      'list',
      projectId,
    ] as const,
  run: (scope: ApiRequestScope, runId: string) =>
    [
      'open-factory-runs',
      scope.apiBase,
      scope.authorityKey,
      'run',
      runId,
    ] as const,
};
