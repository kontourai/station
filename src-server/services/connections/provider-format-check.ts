/**
 * Which request formats an address answers.
 *
 * Claude Code speaks Anthropic Messages and Codex speaks OpenAI Responses, and
 * Station does no translation, so routing an engine through a proxy only works
 * when the proxy answers that engine's own format. This asks, once per format,
 * without spending anything: each request carries an empty body to the route
 * the engine itself will use, so no model is ever invoked.
 *
 * A status alone does not say a route exists: a gateway or a content validator
 * can refuse an empty body before it looks at the route, and a 404 can come
 * from a routing or authentication policy that hides routes. So every format is
 * asked twice, and a pass needs evidence that belongs to that route:
 *
 * - the same empty request goes to a control path that cannot exist. A route
 *   passes only when the control is plainly missing (404, 405 or 501); an
 *   address that answers the control any other way, a validation error or a
 *   401 or 403 included, has said nothing about the route (`unknown`);
 * - the answer must be the protocol's own validation error: OpenAI-style
 *   `{ "error": { … } }`, or Anthropic's `{ "type": "error", "error": { "type": … } }`;
 * - "does not answer" is said only when the address demonstrably tells routes
 *   apart, which is when another route of the same address did answer, and the
 *   control path is missing in the same way.
 *
 * Everything else is `unknown`, which is never read as either answer. Station
 * reads at most a few kilobytes of each response, through the guarded bounded
 * reader, only to look at its shape. It never keeps the text and nothing the
 * server sends is passed on: the result is one of three enumerated answers.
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
import { readBoundedRequestBodyBytes } from '../../security/bounded-request-body.js';
import { engineFormatRouteUrl } from './engine-proxy-routing.js';
import { ProviderCheckDestinationError } from './provider-check-destination.js';

type FormatAnswers = Record<ProviderApiFormat, ProviderFormatAnswer>;

/** What a request with no body is answered with by a route that exists. */
const VALIDATION_STATUSES: ReadonlySet<number> = new Set([400, 415, 422]);
/** What a request is answered with by a route that does not exist. */
const NO_ROUTE_STATUSES: ReadonlySet<number> = new Set([404, 405, 501]);

/** How much of a response Station looks at, only to tell its shape. */
const SHAPE_READ_BYTES = 8 * 1024;

/** The last path segment of the control request: it names nothing a server could serve. */
const CONTROL_SEGMENT = 'station-probe-7f3c9a1e';

/** The route each format is served on, from the address a person typed. */
function formatRoute(format: ProviderApiFormat, address: string): string {
  switch (format) {
    case 'openai-chat':
      return `${address.trim().replace(/\/+$/, '')}/chat/completions`;
    // The two engine formats are built by the functions engine launch uses to
    // give the engine its base, never separately.
    case 'openai-responses':
      return engineFormatRouteUrl('codex', address);
    case 'anthropic-messages':
      return engineFormatRouteUrl('claude', address);
  }
}

/** The same route with its last segment replaced by one that cannot exist. */
function controlRoute(route: string): string {
  return `${route.replace(/\/[^/]*$/, '')}/${CONTROL_SEGMENT}`;
}

/** OpenAI-style: `{ "error": { … } }`. */
function isOpenAiError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const error = (value as { error?: unknown }).error;
  return !!error && typeof error === 'object' && !Array.isArray(error);
}

/** Anthropic: `{ "type": "error", "error": { "type": … } }`. */
function isAnthropicError(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { type, error } = value as { type?: unknown; error?: unknown };
  return (
    type === 'error' &&
    !!error &&
    typeof error === 'object' &&
    typeof (error as { type?: unknown }).type === 'string'
  );
}

interface Seen {
  status: number;
  /** The body is this protocol's validation-error shape. */
  protocolError: boolean;
}

async function send(
  format: ProviderApiFormat,
  url: string,
  input: { apiKey?: string; fetch: typeof fetch },
  signal: AbortSignal,
): Promise<Seen | undefined> {
  try {
    const response = await input.fetch(url, {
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
    let protocolError = false;
    if (VALIDATION_STATUSES.has(response.status)) {
      const read = await readBoundedRequestBodyBytes(
        response,
        SHAPE_READ_BYTES,
        signal,
      );
      if (read.status === 'ok') {
        try {
          const parsed: unknown = JSON.parse(
            new TextDecoder().decode(read.bytes),
          );
          protocolError =
            format === 'anthropic-messages'
              ? isAnthropicError(parsed)
              : isOpenAiError(parsed);
        } catch {
          // Not JSON: not the protocol's own error.
        }
      } else {
        await response.body?.cancel().catch(() => undefined);
      }
    } else {
      await response.body?.cancel().catch(() => undefined);
    }
    return { status: response.status, protocolError };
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
    return undefined;
  }
}

type Reading = 'answers' | 'no-route' | 'unknown';

/** What one format's request and its control request together say. */
async function read(
  format: ProviderApiFormat,
  input: { address: string; apiKey?: string; fetch: typeof fetch },
  callerSignal: AbortSignal,
): Promise<Reading> {
  const signal = AbortSignal.any([
    callerSignal,
    AbortSignal.timeout(PROBE_DEADLINE_MS),
  ]);
  const route = formatRoute(format, input.address);
  const [asked, control] = await Promise.all([
    send(format, route, input, signal),
    send(format, controlRoute(route), input, signal),
  ]);
  if (!asked || !control) return 'unknown';
  // The route answers when its own protocol error is paired with a control
  // path that is plainly missing. A control that is refused (401, 403), limited,
  // redirected or answered in any other way is the address's policy speaking:
  // a gateway can validate a body on one path and refuse another, so the
  // difference between the two says nothing about whether the route exists.
  if (
    VALIDATION_STATUSES.has(asked.status) &&
    asked.protocolError &&
    NO_ROUTE_STATUSES.has(control.status)
  ) {
    return 'answers';
  }
  if (
    NO_ROUTE_STATUSES.has(asked.status) &&
    NO_ROUTE_STATUSES.has(control.status)
  ) {
    return 'no-route';
  }
  return 'unknown';
}

/** One format's request may take this long; a server that does not answer is unknown. */
const PROBE_DEADLINE_MS = 8_000;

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
  const readings = await Promise.all(
    FORMATS.map((format) => read(format, input, signal)),
  );
  // A missing route is a finding only about a server that is seen to tell its
  // routes apart: a gateway that hides every route behind a policy would say
  // the same of a route it serves.
  const tellsRoutesApart = readings.includes('answers');
  const answer = (reading: Reading | undefined): ProviderFormatAnswer =>
    reading === 'answers'
      ? 'answers'
      : reading === 'no-route' && tellsRoutesApart
        ? 'does-not-answer'
        : 'unknown';
  return {
    'openai-chat': answer(readings[0]),
    'openai-responses': answer(readings[1]),
    'anthropic-messages': answer(readings[2]),
  };
}
