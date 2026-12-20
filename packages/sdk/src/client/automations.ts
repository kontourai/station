/**
 * Canonical React-free client for the Automation operator surface
 * (`AUTOMATION_OPERATOR_SURFACE`, epic kontourai/station#3439, S5 #4513).
 * One function per operation. Mutations are refused by the server unless a
 * person makes them in person; they take the `configurationFingerprint`
 * from `listAutomationRules`/`listAutomationSources` where the server
 * requires one.
 */

import type {
  AutomationChatHold,
  AutomationDeliveryPage,
  AutomationDispatchRuleInput,
  AutomationEpisodeList,
  AutomationEpisodeRetry,
  AutomationPollSourceInput,
  AutomationRule,
  AutomationRuleList,
  AutomationSourceList,
  AutomationSourceProjection,
  AutomationStepAnswerResult,
  GitHubNewItemResource,
} from '@kontourai/station-contracts/automation';
import { envelopeError } from './api-error-message';
import { type ClientRequestOptions, getJson, mutateJson } from './http';
import { unwrapOrchestrationResponse } from './orchestration-envelope';
import { rethrowDeadline } from './request-deadline';

interface AutomationEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
}

async function unwrapAutomationResponse<T>(response: Response): Promise<T> {
  const fallback = `Automations API error: ${response.status}`;
  let result: AutomationEnvelope<T> | null = null;
  try {
    result = (await response.json()) as AutomationEnvelope<T>;
  } catch (error) {
    rethrowDeadline(error);
    throw envelopeError(response, undefined, fallback);
  }
  // An older host answers a path it does not know with 404, so every 404 is
  // "not supported" except the two this surface answers on purpose.
  if (
    response.status === 404 &&
    result?.code !== 'feature_preview_disabled' &&
    result?.code !== 'automation_not_found'
  )
    throw envelopeError(
      response,
      undefined,
      'This Automation operation is not supported on this Station. A compatible host is required.',
    );
  if (!response.ok || !result?.success) {
    throw envelopeError(response, result, fallback);
  }
  return result.data as T;
}

const segment = (value: string) => encodeURIComponent(value);
const limitQuery = (limit: number | undefined) =>
  limit === undefined ? '' : `?limit=${encodeURIComponent(limit)}`;

/**
 * `GET /automations/deliveries` — the newest recorded deliveries, newest
 * first. The server refuses a `limit` outside 1–200; omitted means 50.
 */
export async function listAutomationDeliveries(
  apiBase: string,
  query: Readonly<{ limit?: number }> = {},
  opts?: ClientRequestOptions,
): Promise<AutomationDeliveryPage> {
  return unwrapAutomationResponse<AutomationDeliveryPage>(
    await getJson(
      `${apiBase}/automations/deliveries${limitQuery(query.limit)}`,
      opts,
    ),
  );
}

/** `GET /automations/sources` — sources without webhook secrets. */
export async function listAutomationSources(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<AutomationSourceList> {
  return unwrapAutomationResponse<AutomationSourceList>(
    await getJson(`${apiBase}/automations/sources`, opts),
  );
}

/** `POST /automations/sources` — a disabled `github-poll` source. */
export async function createAutomationSource(
  apiBase: string,
  input: AutomationPollSourceInput,
  opts?: ClientRequestOptions,
): Promise<{ source: AutomationSourceProjection }> {
  return unwrapAutomationResponse<{ source: AutomationSourceProjection }>(
    await mutateJson(`${apiBase}/automations/sources`, 'POST', opts, input),
  );
}

/** `PUT /automations/sources/:target/enable` at an expected fingerprint. */
export async function enableAutomationSource(
  apiBase: string,
  target: string,
  expectedFingerprint: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/sources/${segment(target)}/enable`,
      'PUT',
      opts,
      { expectedFingerprint },
    ),
  );
}

/** `PUT /automations/sources/:target/disable`. */
export async function disableAutomationSource(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/sources/${segment(target)}/disable`,
      'PUT',
      opts,
      {},
    ),
  );
}

/** `DELETE /automations/sources/:target` — only a source no rule names. */
export async function deleteAutomationSource(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/sources/${segment(target)}`,
      'DELETE',
      opts,
    ),
  );
}

/** `GET /automations/rules` — every rule, with the configuration fingerprint. */
export async function listAutomationRules(
  apiBase: string,
  opts?: ClientRequestOptions,
): Promise<AutomationRuleList> {
  return unwrapAutomationResponse<AutomationRuleList>(
    await getJson(`${apiBase}/automations/rules`, opts),
  );
}

/** `POST /automations/rules` — a `dispatch-task` rule, created in `observe`. */
export async function createAutomationRule(
  apiBase: string,
  input: AutomationDispatchRuleInput & Readonly<{ sourceId: string }>,
  opts?: ClientRequestOptions,
): Promise<AutomationRule> {
  return unwrapAutomationResponse<AutomationRule>(
    await mutateJson(`${apiBase}/automations/rules`, 'POST', opts, input),
  );
}

/** `PUT /automations/rules/:target` — replace a `dispatch-task` rule's fields. */
export async function updateAutomationRule(
  apiBase: string,
  target: string,
  input: AutomationDispatchRuleInput &
    Readonly<{ expectedFingerprint: string }>,
  opts?: ClientRequestOptions,
): Promise<AutomationRule> {
  return unwrapAutomationResponse<AutomationRule>(
    await mutateJson(
      `${apiBase}/automations/rules/${segment(target)}`,
      'PUT',
      opts,
      input,
    ),
  );
}

/** `PUT /automations/rules/:target/enable` — set `live` at an expected fingerprint. */
export async function enableAutomationRule(
  apiBase: string,
  target: string,
  expectedFingerprint: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/rules/${segment(target)}/enable`,
      'PUT',
      opts,
      { expectedFingerprint },
    ),
  );
}

/** `PUT /automations/rules/:target/disable` — set `off`. */
export async function disableAutomationRule(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/rules/${segment(target)}/disable`,
      'PUT',
      opts,
      {},
    ),
  );
}

/** `DELETE /automations/rules/:target` — a `dispatch-task` rule. */
export async function deleteAutomationRule(
  apiBase: string,
  target: string,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/rules/${segment(target)}`,
      'DELETE',
      opts,
    ),
  );
}

/** `GET /automations/episodes` — unclosed episodes, newest first. */
export async function listAutomationEpisodes(
  apiBase: string,
  query: Readonly<{ limit?: number }> = {},
  opts?: ClientRequestOptions,
): Promise<AutomationEpisodeList> {
  return unwrapAutomationResponse<AutomationEpisodeList>(
    await getJson(
      `${apiBase}/automations/episodes${limitQuery(query.limit)}`,
      opts,
    ),
  );
}

/**
 * `POST /automations/episodes/:ruleId:episodeId/retry` — one more attempt
 * for an exhausted episode, under the rule's current policy.
 */
export async function retryAutomationEpisode(
  apiBase: string,
  episode: Readonly<{ ruleId: string; episodeId: string }>,
  opts?: ClientRequestOptions,
): Promise<AutomationEpisodeRetry> {
  return unwrapAutomationResponse<AutomationEpisodeRetry>(
    await mutateJson(
      `${apiBase}/automations/episodes/${segment(`${episode.ruleId}:${episode.episodeId}`)}/retry`,
      'POST',
      opts,
      {},
    ),
  );
}

/**
 * `POST /automations/sources/:id/streams/:stream/reset` (#5869): start a
 * stopped new item stream (`invalid_cursor`, `repository_changed`) again
 * from now. Its next look takes a new baseline, so items opened while it
 * was stopped never start runs. The operator in person only; a stream that
 * has not stopped is refused (409 `automation_stream_not_stopped`).
 */
export async function resetAutomationPollStream(
  apiBase: string,
  stream: Readonly<{ sourceId: string; stream: GitHubNewItemResource }>,
  opts?: ClientRequestOptions,
): Promise<void> {
  await unwrapAutomationResponse<unknown>(
    await mutateJson(
      `${apiBase}/automations/sources/${segment(stream.sourceId)}/streams/${segment(stream.stream)}/reset`,
      'POST',
      opts,
      {},
    ),
  );
}

/**
 * `POST /automations/runs/:runId/answer` — a person's choice at a stepped
 * run's open question (#5869). The server records it only for the operator
 * in person; it is what lets the run's next step start. `waitId` names the
 * question being answered (the Task's `automation.steps.question.waitId`):
 * an answer for a question that is no longer the open one is refused.
 */
export async function answerAutomationStep(
  apiBase: string,
  answer: Readonly<{ runId: string; waitId: string; choiceId: string }>,
  opts?: ClientRequestOptions,
): Promise<AutomationStepAnswerResult> {
  return unwrapAutomationResponse<AutomationStepAnswerResult>(
    await mutateJson(
      `${apiBase}/automations/runs/${segment(answer.runId)}/answer`,
      'POST',
      opts,
      { waitId: answer.waitId, choiceId: answer.choiceId },
    ),
  );
}

/**
 * `GET /api/orchestration/sessions/:threadId/automation-hold` (#5869):
 * whether the chat is held, because an automation rule started it or a held
 * chat's Agent delegated to it. A held chat is not forked, opened as a side
 * chat, resent from an edit, turned into a new chat or Task, added to
 * another Task, saved to a Project, or shared by link. A host from before
 * this read answers 404; read that as "not held".
 */
export async function readSessionAutomationHold(
  apiBase: string,
  threadId: string,
  request: ClientRequestOptions,
): Promise<AutomationChatHold> {
  const response = await getJson(
    `${apiBase}/api/orchestration/sessions/${encodeURIComponent(threadId)}/automation-hold`,
    request,
  );
  if (response.status === 404) return { held: false };
  return unwrapOrchestrationResponse<AutomationChatHold>(response);
}
