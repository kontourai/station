import type {
  PullRequestCheckDetails,
  PullRequestCheckQuery,
  PullRequestMergeInput,
  PullRequestMergeResult,
  PullRequestResult,
  PullRequestReviewInput,
  PullRequestReviewOutcome,
  PullRequestReviewPart,
  PullRequestReviewSnapshot,
} from '@kontourai/station-contracts/pull-request-provider';
import type { PullRequestReviewGuideResult } from '@kontourai/station-contracts/pull-request-review-guide';
import { envelopeError, StationHttpError } from './api-error-message';
import {
  type ClientRequestOptions,
  getJson,
  mutateJson,
  readJsonBody,
} from './http';

export interface PullRequestReviewTarget {
  provider: string;
  host: string;
  owner: string;
  repository: string;
  ref: string;
  project: string;
  thread?: string;
  /** Forwarded as a server-side repository-selection hint; never read locally. */
  repositoryRootHint?: string;
}
function path(apiBase: string, target: PullRequestReviewTarget) {
  const identity = [
    target.provider,
    target.host,
    target.owner,
    target.repository,
    target.ref,
  ];
  if (identity.some((value) => !value) || !target.project)
    throw Error('An exact pull request and project are required.');
  const query = new URLSearchParams({ project: target.project });
  if (target.thread) query.set('thread', target.thread);
  if (target.repositoryRootHint)
    query.set('workingDirectory', target.repositoryRootHint);
  return `${apiBase}/api/pull-requests/${identity.map(encodeURIComponent).join('/')}/review?${query}`;
}
async function read<T>(response: Response): Promise<PullRequestResult<T>> {
  // A refusal whose body is not JSON keeps its status (#2708).
  const value = (await readJsonBody(response)) as
    | { success?: unknown; data?: { available?: unknown } }
    | undefined;
  if (
    !response.ok ||
    value?.success !== true ||
    typeof value.data?.available !== 'boolean'
  ) {
    // The server's refusal names its cause (a checkout it cannot resolve, a
    // pull request from another repository); Refresh fixes none of those, so
    // saying only "refresh" sent the reader in a loop.
    const refusal = envelopeError(response, value, '');
    const reason = response.ok
      ? ''
      : refusal.message.trim().replace(/\.$/, '').slice(0, 300);
    throw new StationHttpError(
      refusal.status,
      reason
        ? `Pull request review unavailable: ${reason}.`
        : 'Pull request review unavailable. Refresh to inspect current provider state.',
      refusal,
    );
  }
  return value.data as PullRequestResult<T>;
}
/** Forges compare owner and repository names case-insensitively. */
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export async function getPullRequestReview(
  apiBase: string,
  target: PullRequestReviewTarget,
  options?: ClientRequestOptions,
  part?: PullRequestReviewPart,
): Promise<PullRequestResult<PullRequestReviewSnapshot>> {
  const url = path(apiBase, target);
  const result = await read<PullRequestReviewSnapshot>(
    await getJson(
      part ? `${url}&part=${encodeURIComponent(part)}` : url,
      options,
    ),
  );
  if (!result.available) return result;
  const snapshot = result.data;
  const pr = snapshot?.pullRequest;
  if (
    !pr ||
    pr.provider !== target.provider ||
    pr.host !== target.host ||
    !sameName(pr.repository.owner, target.owner) ||
    !sameName(pr.repository.name, target.repository) ||
    pr.ref !== target.ref ||
    !snapshot ||
    !/^[a-f0-9]{40,64}$/i.test(snapshot.headSha) ||
    !/^[a-f0-9]{40,64}$/i.test(snapshot.baseSha) ||
    (snapshot.part !== undefined && snapshot.part !== part) ||
    !Array.isArray(snapshot.discussion) ||
    !snapshot.diff ||
    !['available', 'unavailable'].includes(snapshot.diff.state)
  )
    throw Error(
      'The provider returned a review for a different or incomplete target.',
    );
  return result;
}
export async function getPullRequestCheckDetails(
  apiBase: string,
  target: PullRequestReviewTarget,
  query: PullRequestCheckQuery,
  options?: ClientRequestOptions,
) {
  const params = new URLSearchParams({
    part: 'checks',
    job: query.jobId,
    head: query.headSha,
    page: String(query.page),
  });
  const result = await read<PullRequestCheckDetails>(
    await getJson(`${path(apiBase, target)}&${params}`, options),
  );
  const data = result.data;
  if (
    !result.available ||
    !data ||
    data.headSha !== query.headSha ||
    data.jobId !== query.jobId ||
    data.page !== query.page ||
    !Array.isArray(data.failedSteps) ||
    !data.failedSteps.every((step) => typeof step === 'string') ||
    (data.needs !== undefined &&
      (!Array.isArray(data.needs) ||
        !data.needs.every((step) => typeof step === 'string'))) ||
    (data.log !== undefined && typeof data.log !== 'string') ||
    typeof data.earlier !== 'boolean'
  )
    throw Error('Job details unavailable for this commit.');
  return data;
}
export async function submitPullRequestReview(
  apiBase: string,
  target: PullRequestReviewTarget,
  input: PullRequestReviewInput,
  options?: ClientRequestOptions,
): Promise<PullRequestResult<PullRequestReviewOutcome>> {
  const result = await read<PullRequestReviewOutcome>(
    await mutateJson(path(apiBase, target), 'POST', options, input),
  );
  if (result.available) {
    const outcome = result.data;
    if (
      !outcome ||
      !['confirmed', 'refused', 'indeterminate'].includes(outcome.status) ||
      (outcome.status === 'confirmed' &&
        (!outcome.nativeId ||
          !outcome.actor ||
          (input.action === 'approve' &&
            outcome.headSha !== input.expectedHeadSha)))
    )
      throw Error(
        'The review acknowledgement could not be verified. Inspect the provider before trying again.',
      );
  }
  return result;
}

export async function mergeReviewedPullRequest(
  apiBase: string,
  target: PullRequestReviewTarget,
  input: PullRequestMergeInput & { expectedHeadSha: string },
  options?: ClientRequestOptions,
): Promise<PullRequestResult<PullRequestMergeResult>> {
  const result = await read<PullRequestMergeResult>(
    await mutateJson(
      path(apiBase, target).replace('/review?', '/merge?'),
      'POST',
      options,
      input,
    ),
  );
  if (
    result.available &&
    (!result.data ||
      !['merged', 'queued-auto-merge', 'refused', 'indeterminate'].includes(
        result.data.status,
      ))
  )
    throw Error(
      'The merge acknowledgement could not be verified. Inspect the provider before trying again.',
    );
  return result;
}

/** Shared server guide; obsolete anchors are removed by the server. */
export async function getPullRequestGuide(
  apiBase: string,
  target: PullRequestReviewTarget,
  options?: ClientRequestOptions,
): Promise<
  ({ enabled: true } & PullRequestReviewGuideResult) | { enabled: false }
> {
  return readGuideResponse(
    await getJson(
      path(apiBase, target).replace('/review?', '/guide?'),
      options,
    ),
  );
}
/** Poll process-local run status without reading the forge review snapshot. */
export async function getPullRequestGuideStatus(
  apiBase: string,
  target: PullRequestReviewTarget,
  options?: ClientRequestOptions,
): Promise<
  | ({ enabled: true } & Pick<PullRequestReviewGuideResult, 'run'>)
  | { enabled: false }
> {
  return readGuideResponse(
    await getJson(
      `${path(apiBase, target).replace('/review?', '/guide?')}&status=1`,
      options,
    ),
  );
}
export async function writePullRequestGuide(
  apiBase: string,
  target: PullRequestReviewTarget,
  options?: ClientRequestOptions,
  input: { force?: boolean } = {},
): Promise<
  ({ enabled: true } & PullRequestReviewGuideResult) | { enabled: false }
> {
  return readGuideResponse(
    await mutateJson(
      path(apiBase, target).replace('/review?', '/guide?'),
      'POST',
      options,
      input,
    ),
  );
}
async function readGuideResponse(
  response: Response,
): Promise<
  ({ enabled: true } & PullRequestReviewGuideResult) | { enabled: false }
> {
  const value = (await readJsonBody(response)) as
    | {
        success?: boolean;
        data?:
          | ({ enabled: true } & PullRequestReviewGuideResult)
          | { enabled: false };
      }
    | undefined;
  if (
    !response.ok ||
    value?.success !== true ||
    typeof value.data?.enabled !== 'boolean'
  )
    throw envelopeError(response, value, 'Pull request guide unavailable');
  return value.data;
}
