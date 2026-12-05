/**
 * Which request formats an address answers.
 *
 * Claude Code speaks Anthropic Messages and Codex speaks OpenAI Responses, and
 * Station does no translation, so routing an engine through a proxy only works
 * when the proxy answers that engine's own format. This asks, once per format,
 * without spending anything: each request carries an empty body to the format's
 * route, so no model is ever invoked. A server that has the route refuses the
 * empty body (400, 415 or 422). A server that has no such route says so (404,
 * 405 or 501).
 *
 * The answer is read off the HTTP status alone. The response body is never read
 * and nothing the server sends is passed on: a status becomes one of three
 * enumerated answers. Anything that does not settle the question (the key was
 * refused, the server was limiting requests or failing, a request that never
 * finished) is `unknown`, which is never read as either answer.
 *
 * Every request goes through the check's destination policy
 * (`provider-check-destination.ts`) and is handed the caller's `fetch`, which
 * is `createProviderCheckFetch()`: link-local and cloud metadata addresses are
 * refused and a redirect is never followed.
 */
import type {
  ProviderApiFormat,
  ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';
import { ProviderCheckDestinationError } from './provider-check-destination.js';

type FormatAnswers = Record<ProviderApiFormat, ProviderFormatAnswer>;

/** What a request with no body is answered with by a route that exists. */
const ROUTE_EXISTS_STATUSES: ReadonlySet<number> = new Set([400, 415, 422]);
/** What a request is answered with by a route that does not exist. */
const NO_ROUTE_STATUSES: ReadonlySet<number> = new Set([404, 405, 501]);

function answerFor(status: number): ProviderFormatAnswer {
  if (ROUTE_EXISTS_STATUSES.has(status)) return 'answers';
  if (NO_ROUTE_STATUSES.has(status)) return 'does-not-answer';
  return 'unknown';
}

/** The route each format is served on, from the address a person typed. */
function formatRoute(format: ProviderApiFormat, address: string): string {
  const base = address.trim().replace(/\/+$/, '');
  switch (format) {
    case 'openai-chat':
      return `${base}/chat/completions`;
    case 'openai-responses':
      return `${base}/responses`;
    case 'anthropic-messages':
      // Claude Code is given the address without `/v1` and adds `/v1/messages`.
      return `${base.replace(/\/v1$/, '')}/v1/messages`;
  }
}

/** One format's request may take this long; a server that does not answer is unknown. */
const PROBE_DEADLINE_MS = 8_000;

async function probe(
  format: ProviderApiFormat,
  input: { address: string; apiKey?: string; fetch: typeof fetch },
  callerSignal: AbortSignal,
): Promise<ProviderFormatAnswer> {
  const signal = AbortSignal.any([
    callerSignal,
    AbortSignal.timeout(PROBE_DEADLINE_MS),
  ]);
  try {
    const response = await input.fetch(formatRoute(format, input.address), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(input.apiKey
          ? {
              authorization: `Bearer ${input.apiKey}`,
              'x-api-key': input.apiKey,
            }
          : {}),
        ...(format === 'anthropic-messages'
          ? { 'anthropic-version': '2023-06-01' }
          : {}),
      },
      body: '{}',
      signal,
    });
    await response.body?.cancel().catch(() => undefined);
    return answerFor(response.status);
  } catch (error) {
    // A destination the policy refuses is the policy speaking, not a server
    // that failed to answer: it keeps its own fixed sentence. A redirect on one
    // route only says that route did not settle the question; the check never
    // follows it.
    if (
      error instanceof ProviderCheckDestinationError &&
      error.reason !== 'redirect'
    ) {
      throw error;
    }
    return 'unknown';
  }
}

const FORMATS: readonly ProviderApiFormat[] = [
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
];

/**
 * Ask an address which request formats it answers. Never rejects except for a
 * refused destination; any other failure is an `unknown` answer for that format.
 */
export async function detectProviderFormats(
  input: { address: string; apiKey?: string; fetch: typeof fetch },
  signal: AbortSignal,
): Promise<FormatAnswers> {
  const answers = await Promise.all(
    FORMATS.map((format) => probe(format, input, signal)),
  );
  return {
    'openai-chat': answers[0] ?? 'unknown',
    'openai-responses': answers[1] ?? 'unknown',
    'anthropic-messages': answers[2] ?? 'unknown',
  };
}
