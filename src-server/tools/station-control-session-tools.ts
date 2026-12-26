/**
 * #3160 (epic #3167): `send_to_session`, `interrupt_session` and
 * `wait_session`, the tools by which an agent waits on, messages and
 * interrupts another Session in its Project.
 *
 * Authority never comes from arguments. Each tool calls its own Station route
 * (`routes/orchestration/session-agent-control.ts`), which acts as the VERIFIED
 * calling session, holds the target to that session's scope, and keys every
 * mutation on a `requestKey` so a retry cannot deliver twice. The authority
 * table (`station-control-policy.ts`) makes the tool-side check an early,
 * typed answer.
 *
 * The input schemas are STRICT and carry no approval mode, model or
 * environment: a message sent here runs under the target Agent's saved
 * defaults, so nothing a caller passes can widen what the callee may do. An
 * unknown field is a validation error rather than a silently ignored one.
 *
 * Loaded by the stdio station-control child too, so it imports nothing from
 * Station's services: it speaks REST (`api`).
 */
import {
  PR_WAIT_EVENTS,
  PR_WAIT_GOALS,
} from '@kontourai/station-contracts/pull-request-watch';
import { z } from 'zod';

import { CHAT_INPUT_MAX_CHARS } from '../../src-shared/chat-input-limits.js';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

const SESSION_CONTROL_API = '/api/orchestration/session-control';

/** The longest a single `wait_session` call holds; the caller re-calls. */
const WAIT_SESSION_MAX_TIMEOUT_MS = 50_000;

const sessionId = z
  .string()
  .min(1)
  .max(512)
  .describe('Station sessionId or conversationId.');

const requestKey = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/)
  .describe('Unique per request. Retry identical arguments with the same key.');

export const sendToSessionInputSchema = z
  .object({
    sessionId,
    text: z
      .string()
      .trim()
      .min(1)
      .max(CHAT_INPUT_MAX_CHARS)
      .describe('Message text.'),
    mode: z
      .enum(['auto', 'start', 'steer'])
      .default('auto')
      .describe(
        'auto starts idle or steers running. start and steer require idle and running respectively.',
      ),
    requestKey,
    notifyOnSettle: z
      .boolean()
      .optional()
      .describe('Wake sender on settlement.'),
    notifyOnAttention: z
      .boolean()
      .optional()
      .describe('Also wake sender if human input is needed.'),
  })
  .strict();

export const interruptSessionInputSchema = z
  .object({
    sessionId,
    turnId: z
      .string()
      .min(1)
      .max(512)
      .optional()
      .describe('Refuse if this turn ended.'),
    requestKey,
  })
  .strict();

export const waitSessionInputSchema = z
  .object({
    sessionId: sessionId.describe('sessionId from send_to_session.'),
    until: z
      .enum(['turn-settled', 'idle'])
      .describe(
        'turn-settled waits for a turn after the cursor or the current turn. idle waits for no active turn.',
      ),
    timeoutMs: z
      .number()
      .int()
      .min(1)
      .max(WAIT_SESSION_MAX_TIMEOUT_MS)
      .default(30_000)
      .describe(`Timeout stops only this wait.`),
    afterEventCursor: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Pass eventCursor from send or wait to catch turns already settled.',
      ),
  })
  .strict();

const SEND_TO_SESSION_DESCRIPTION =
  'Message another Project Session under its own settings. Pass the returned sessionId and eventCursor to wait_session with until=turn-settled. For session_busy or no_active_turn, nothing was sent. Retry with the same requestKey to replay a result. Never retry indeterminate delivery with a new key.';

const INTERRUPT_SESSION_DESCRIPTION =
  'Interrupt another Project Session cooperatively, forcing a stop if needed. no-active-turn means no effect. Reuse the key only for retries.';

const WAIT_SESSION_DESCRIPTION = `Observe a readable Session for up to ${WAIT_SESSION_MAX_TIMEOUT_MS / 1000}s. On timedOut, wait again. After send use turn-settled and afterEventCursor since idle can precede startup. On waitingOnPerson tell the person. On superseded use currentSessionId. Limit 4 waits per session, 256 total.`;

type ToolBody = Record<string, unknown>;

/** The route's answer as a tool result; a transport failure reads as one. */
async function callRoute(
  path: string,
  init: { method: 'GET' | 'POST'; body?: ToolBody; signal?: AbortSignal },
) {
  try {
    return jsonToolResult(
      await api(path, {
        method: init.method,
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
      }),
    );
  } catch (error) {
    // `api` throws only when Station did not answer with JSON (it is down, or
    // the call was cancelled): nothing is known about the effect.
    return jsonToolResult({
      success: false,
      code: 'session_control_unavailable',
      error:
        error instanceof Error && error.name === 'AbortError'
          ? 'The call was cancelled.'
          : 'Station did not answer. If this was a send or an interrupt, repeat the call with the SAME requestKey to learn whether it took effect.',
    });
  }
}

export function registerSessionTools(registry: StationControlToolRegistry) {
  registry.toolWithSchema(
    'send_to_session',
    SEND_TO_SESSION_DESCRIPTION,
    sendToSessionInputSchema,
    async (input) =>
      callRoute(`${SESSION_CONTROL_API}/send`, {
        method: 'POST',
        body: input,
      }),
  );

  registry.toolWithSchema(
    'cancel_coordination_subscription',
    'Cancel this conversation’s Session or PR subscription. In-flight delivery can still arrive.',
    z.object({ subscriptionId: z.string().min(1).max(2048) }).strict(),
    async (input) =>
      callRoute(`${SESSION_CONTROL_API}/cancel-subscription`, {
        method: 'POST',
        body: input,
      }),
  );

  registry.toolWithSchema(
    'watch_pull_request_status',
    'Watch a linked Project PR with agent feedback preview. Set until and optional notifyOn. Read the baseline and end your turn. Cancel by subscription ID. Grants no fix or merge authority.',
    z
      .object({
        sessionId,
        ref: z
          .string()
          .regex(/^[1-9]\d*$/)
          .max(32)
          .describe('PR number linked to the Session.'),
        until: z.enum(PR_WAIT_GOALS).optional(),
        notifyOn: z
          .array(z.enum(PR_WAIT_EVENTS))
          .max(PR_WAIT_EVENTS.length)
          .optional(),
      })
      .strict(),
    async (input) =>
      callRoute(`${SESSION_CONTROL_API}/watch-pull-request`, {
        method: 'POST',
        body: input,
      }),
  );

  registry.toolWithSchema(
    'interrupt_session',
    INTERRUPT_SESSION_DESCRIPTION,
    interruptSessionInputSchema,
    async (input) =>
      callRoute(`${SESSION_CONTROL_API}/interrupt`, {
        method: 'POST',
        body: input,
      }),
  );

  registry.toolWithSchema(
    'wait_session',
    WAIT_SESSION_DESCRIPTION,
    waitSessionInputSchema,
    async (input, context) => {
      const query = new URLSearchParams({
        until: input.until,
        timeoutMs: String(input.timeoutMs),
        ...(input.afterEventCursor !== undefined
          ? { afterEventCursor: String(input.afterEventCursor) }
          : {}),
      });
      return callRoute(
        `${SESSION_CONTROL_API}/${encodeURIComponent(input.sessionId)}/wait?${query}`,
        { method: 'GET', signal: context.mcpReq.signal },
      );
    },
  );
}
