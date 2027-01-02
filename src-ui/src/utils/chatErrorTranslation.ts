import { CLAUDE_PROXY_VERSION_FAILURE } from '@kontourai/station-contracts/connection';
import { connectionFailureKind } from '@kontourai/station-contracts/connection-recovery';
import {
  AGENTS_REFRESHING_CODE,
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
  ENGINE_NO_ANSWER_CODE,
  ENGINE_NOT_READY_CODE,
  EXECUTION_CREDENTIAL_CHANGED_CODE,
  EXECUTION_ENGINE_CHANGED_CODE,
} from '@kontourai/station-contracts/execution-target';
import {
  AGENT_CONFIGURATION_CHANGED_CODE,
  AGENT_START_CANCELLED_CODE,
  MODEL_PROVIDER_AMBIGUOUS_CODE,
  MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
} from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE,
  CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE,
  SESSION_CONFIGURATION_REPLACED_CODE,
  TURN_START_BUSY_CODE,
  TURN_START_HELD_CODE,
  TURN_START_HELD_UNTIL_RESTART_CODE,
} from '@kontourai/station-contracts/orchestration';
import { PRINCIPAL_UNRESOLVED_CODE } from '@kontourai/station-contracts/principal';
import {
  ACP_APPROVAL_GOVERNANCE_REFUSED_CODE,
  ATTACHMENT_DISK_LOW_CODE,
  ATTACHMENT_INPUT_UNSUPPORTED_CODE,
  ATTACHMENT_LIMIT_REACHED_CODE,
  ENGINE_MEMORY_EXHAUSTED_CODE,
  ENGINE_SESSION_BINDING_DEAD_CODE,
  ENGINE_SIGN_IN_REQUIRED_CODE,
  ENGINE_TURN_FAILED_CODE,
  MODEL_NOT_ADVERTISED_CODE,
  MUSE_TURN_IDLE_TIMEOUT_CODE,
  MUSE_TURN_TOTAL_TIMEOUT_CODE,
} from '@kontourai/station-contracts/provider';
import {
  MCP_SIGN_IN_REQUIRED_CODE,
  RESOURCE_ENGINE_START_CAPACITY_CODE,
  SESSION_START_INDETERMINATE_CODE,
  WORKTREE_UNAVAILABLE_CODE,
} from '@kontourai/station-contracts/provider-failure';
import { SESSION_ENDED_REJECTION_CODE } from '@kontourai/station-contracts/session-lifecycle';
import { modelInMessage } from '@kontourai/station-shared/model-label';
import { modelRouteFailureLabel } from './modelRouteFailure';

/**
 * Client-side translation layer for chat/provider-connection failures — archive#191
 *Turns raw, developer-shaped error text (an HTTP status + a server or
 * SDK message string) into targeted, actionable copy for the three named
 * first-run failure classes, with an honest fallback for everything else.
 *
 * This is the *fallback net* behind the pre-send readiness guard
 * (`ChatEmptyState.tsx` / `onboardingGateUtils.ts`, archive#191) — it exists for
 * failures the guard doesn't cover: a dismissed setup banner, a
 * mid-conversation connection failure, or a model-override failure.
 *
 * Deliberately pattern-matched, not exact-string-matched: the real AWS
 * Bedrock "model not enabled" exception text has not been captured live (no
 * repo precedent, no live AWS call performed). archive#196 is where the live
 * text gets confirmed against these patterns; until then these are
 * documented as fixture-based.
 *
 * Consumed by both the pre-stream fetch-error path
 * (`useActiveChatSessionMessaging.ts`, via the SDK's `ChatHttpError`) and the
 * mid-stream runtime-error path (`hooks/orchestration/turnHandlers.ts`, for a
 * `runtime.error` event that carries an engine-binding or turn-failure code)
 * — this module is the single source of classification for both.
 */

export interface ChatErrorTranslation {
  /** Short, human-readable summary of what went wrong. */
  title: string;
  /** One or two sentences explaining the failure in plain language. */
  body: string;
  /** Optional actionable next step. Always present on the unknown fallback. */
  hint?: string;
  /**
   * archive#1827: true when this classification's underlying failure is a
   * permanently unusable conversation binding — either the native engine
   * session is gone or its workspace binding is unsafe to resume. Retrying
   * the same turn cannot help; callers must offer a fresh chat instead.
   */
  terminalSession?: boolean;
  /**
   * When false, the marker must not offer "Send again": retrying the same
   * turn cannot help until the user does something else (sign in, pair,
   * switch agent). Unset means retry is an honest affordance.
   */
  retryable?: boolean;
  /** The engine refused its login: signing in to it is the next step. */
  signIn?: boolean;
  /** A current failure can be dismissed at the composer without erasing its record. */
  incident?: 'provider' | 'engine' | 'tool';
  /**
   * Set when a separate copy is what could not be made. It replaces `hint`
   * where the caller can start the same message in the folder itself: only
   * a person who chose the copy for this chat may choose again there.
   */
  checkoutHint?: string;
  /**
   * The hints a RESTRICTED caller may see, declared per kind: `noSend` when
   * the server's open read refused it a send here (`continue === false`),
   * `noNewChat` when it refused it a new chat (`startChat === false`),
   * `neither` when both. A string is a hand-written hint for that kind;
   * `true` declares `hint` itself safe for it; `null` or no entry means no
   * hint. Default-deny: a hint nobody declared safe for a kind is never shown
   * to that kind. Full access is unaffected. Read through
   * {@link chatErrorHintFor}, never directly.
   */
  callerHints?: {
    noSend?: string | true | null;
    noNewChat?: string | true | null;
    neither?: string | true | null;
  };
  /**
   * True when the raw engine message should be available behind a Details
   * control, never as the card body. Callers that still inline markdown
   * (formatChatErrorDisplay) must not dump it there.
   */
  disclosureRaw?: boolean;
}

interface ChatErrorInput {
  /** HTTP status code, when known (pre-stream fetch failures, 401s). */
  status?: number;
  /**
   * The raw underlying message. Callers should pass whichever of
   * `errorText` / `error` / `message` the wire shape actually populated.
   */
  message: string;
  /**
   * archive#1827: the originating `RuntimeErrorEvent.code`, when the caller
   * has one (the live orchestration event path does; the persisted
   * `[SYSTEM_EVENT] [CHAT_ERROR]` marker embeds it too — see
   * `ChatDockBody.tsx`). Structured classification checked BEFORE any
   * prose pattern below: unlike every other case in this file (client-only
   * display copy with no repo precedent to test against — see the module
   * doc comment), this one has an unambiguous backend-authoritative signal,
   * so using it is strictly better than pattern-matching the same failure's
   * English a second time.
   */
  code?: string;
  /** What the person calls the engine, when the caller knows it. */
  engineName?: string;
  engineId?: string;
  /** What the person calls the provider that went away, when known. */
  providerName?: string;
}

/**
 * A stream the *client* ended — a closed tab, a lost connection, or the stop
 * button — surfaced by `StreamPipeline`'s abort check as "Stream aborted by
 * client". Distinct from every pattern below: nothing about the Model
 * connection is wrong, so the connection-settings hint is actively
 * misleading (archive#797).
 *
 * Deliberately narrowed to the one string this stack actually throws. A bare
 * `AbortError` alternative was dropped in review: `errorMessage` reads only
 * `.message`, where a DOM abort carries its name in `.name`, so it would not
 * have matched a real client abort — while it *would* have matched an
 * unrelated internal abort (a tool-call timeout, say) and told the user
 * nothing was wrong with their connection.
 */
const ABORTED_PATTERN = /\bStream aborted by client\b/i;

/**
 * archive#1207: matches BOTH stall-watchdog shapes, not just the direct
 * chat path — 2 caught that the original pattern
 * (`/connection to Station stalled/i`) only matched
 * `ChatStreamStallError`'s own message (`chatRuntimeStream.ts`). Under
 * `managed-chat-orchestration` (the exact config this rework targets), a
 * stalled turn instead arrives as the station-agent bridge's
 * `runtime.error`, whose message is `turnRejectionMessage`-wrapped:
 * `Station agent did not accept the task turn: station-agent chat bridge
 * stalled — no response for 45s` (`station-agent-adapter.ts`). That prefix
 * would have fallen through to the generic fallback and told the user to
 * "check your Model connection settings" — defeating half the fix. Both
 * messages share the literal substring "stalled — no response for
 * <N>s", so matching on that (rather than either message's own prefix)
 * classifies both without needing to enumerate each wrapper shape.
 *
 * Distinct from `ABORTED_PATTERN`: nothing *stopped* the response on
 * purpose, it just never came back, so the copy says "stalled" rather than
 * "stopped" and still offers Retry.
 */
const STALLED_PATTERN = /stalled — no response for \d+s/i;

const CREDENTIALS_PATTERN =
  /accessKeyId|secretAccessKey|UnrecognizedClientException|InvalidSignatureException|ExpiredToken/i;

/**
 * Host CLI/OAuth expiry observed live on a paired phone: the engine code is
 * still `engine-turn-failed`, so the structured-code branch used to swallow
 * this before CREDENTIALS_PATTERN could run, and the card dumped the
 * Windows stderr as "raw engine message for bug reports".
 */
const ENGINE_AUTH_PATTERN =
  /OAuth session expired|could not be refreshed|login (reached its time limit|expired)|token revoked|authentication (failed|expired)|not logged in|please (log|sign) in|please run \/login/i;
/** A login that worked once, not one that was never made. */
const ENGINE_LOGIN_ENDED_PATTERN =
  /expired|could not be refreshed|reached its time limit|revoked/i;

function engineAuthTranslation(
  text: string,
  engineName?: string,
): ChatErrorTranslation | null {
  if (!ENGINE_AUTH_PATTERN.test(text)) return null;
  return engineSignInTranslation(text, engineName);
}

/**
 * The same refusal once the engine is signed in again. `movedOn`: the chat
 * went on after it, so the message isn't offered a second time. `begun`: the
 * refusal came in the middle of the work.
 */
export function signedInAgainTranslation(
  engineName: string | undefined,
  movedOn: boolean,
  begun = false,
): ChatErrorTranslation {
  if (movedOn)
    return {
      // Without the engine's name: a reloaded chat doesn't have it, and the
      // line must not change under the reader.
      title: 'A new sign-in was needed',
      body: 'The answer stopped here.',
      signIn: true,
      retryable: false,
      disclosureRaw: true,
    };
  return {
    title: `Signed in to ${engineName ?? 'the engine'}`,
    body: begun
      ? 'The agent stopped halfway.'
      : 'This message didn’t get an answer yet.',
    hint: begun ? 'Continue goes on from there.' : 'Send it again here.',
    callerHints: { noSend: null, noNewChat: true, neither: null },
    signIn: true,
    disclosureRaw: true,
  };
}

/** Who can help when this device may not sign the engine in. */
export const SIGN_IN_ELSEWHERE =
  'This device may not sign engines in. Whoever runs this Station can.';

/** A refused sign-in on a device that may not sign the engine in. */
export function signInNeedsSomebodyElse(
  translation: ChatErrorTranslation,
): ChatErrorTranslation {
  return {
    ...translation,
    hint: SIGN_IN_ELSEWHERE,
    callerHints: {
      noSend: SIGN_IN_ELSEWHERE,
      noNewChat: true,
      neither: SIGN_IN_ELSEWHERE,
    },
  };
}

/** A refused sign-in in the middle of the work: nothing is sent again. */
export function signInStoppedWork(
  translation: ChatErrorTranslation,
): ChatErrorTranslation {
  return {
    ...translation,
    body: 'The agent stopped halfway.',
    hint: 'Sign in, then continue here.',
  };
}

/** An ACP engine's refusal names the engine. */
export function engineNamedInRefusal(text: string): string | undefined {
  return /^(.{1,80}?) needs you to sign in before/.exec(text)?.[1];
}

function engineSignInTranslation(
  text: string,
  engineName = engineNamedInRefusal(text) ?? 'This engine',
): ChatErrorTranslation {
  return {
    title: ENGINE_LOGIN_ENDED_PATTERN.test(text)
      ? `${engineName}’s sign-in has expired`
      : `${engineName} needs you to sign in`,
    body: 'Your message didn’t get an answer.',
    hint: 'Sign in, then send it again here.',
    callerHints: {
      noSend: 'It answers again once somebody signs it in.',
      noNewChat: true,
      neither: 'It answers again once somebody signs it in.',
    },
    signIn: true,
    retryable: false,
    disclosureRaw: true,
  };
}

/** The refusal names every prerequisite with its id: "… (codex-auth) is missing". */
function lacksOnlySignIn(refusal: string): boolean {
  const lacks = [
    ...refusal.matchAll(/\(([\w-]+)\) is (?:missing|failing)\b/g),
  ].map(([, id]) => id);
  return (
    lacks.length > 0 && lacks.every((id) => /-auth(entication)?$/.test(id))
  );
}

const BEDROCK_ACCESS_PATTERN =
  /AccessDeniedException|isn't authorized to invoke|don't have access to the model|ValidationException.*on-demand throughput/i;

const UNREACHABLE_PATTERN =
  /ECONNREFUSED|fetch failed|ECONNRESET|EHOSTUNREACH|Cannot connect/i;

const OLLAMA_PATTERN = /ollama/i;

/**
 * The agent exists on disk but failed to register because its configured
 * model couldn't resolve against the live provider catalog (e.g. a Bedrock
 * model ID on an Ollama-only connection). Distinct from a connection
 * problem: the connection is fine, the agent's model is wrong. The generic
 * fallback's former Model-connection hint was actively misleading here
 * (#chat).
 */
const NOT_LAUNCHABLE_PATTERN = /not (currently )?launchable/i;

/**
 * The code `station-agent-adapter.ts` publishes on the `runtime.error` it
 * emits when the inner `/chat` stream reports `type: 'error'`
 * (`mapStationAgentStreamEvent`). Unlike `ENGINE_TURN_FAILED_CODE`, the
 * message never carries provider text — the inner chunk's `errorText` is the
 * outward-safe generic (`writeSSEError` in `stream-orchestrator.ts`). It is
 * either the fixed "The response stream failed." or a sentence the adapter
 * composed from the provider's HTTP status (see
 * `STATION_AGENT_CLASSIFIED_REASON`). The event IS marked `retriable: true`,
 * which is what lets the hint below promise a retry honestly.
 */
export const STATION_AGENT_TURN_FAILED_CODE = 'station_agent_turn_failed';

/**
 * The only non-generic messages the adapter publishes under that code: a
 * sentence it composed from the model provider's HTTP status alone
 * (`model-provider-failure.ts`), e.g. "The model provider returned an error
 * (HTTP 500).", or the unnumbered "The model provider rejected the
 * credentials." for a refusal Station inferred without a status. Matched
 * whole and anchored against that fixed vocabulary, so the card quotes that
 * sentence and nothing else; any other text under the code keeps the
 * generic copy rather than being shown.
 */
const STATION_AGENT_CLASSIFIED_REASON =
  /^The model provider (stopped answering|rejected the credentials|could not find the model|timed out|rate-limited the request|returned an error|refused the request)(?: \(HTTP [45]\d\d\))?\.$/;

/**
 * archive#3299: the stream ended without a well-formed body — the client
 * opened a response stream and got a short, non-parseable body instead of a
 * reply (observed live: the server was answering 401 and the SSE machinery
 * surfaced `Failed to execute 'close' on 'ReadableStreamDefaultController':
 * Unexpected end of JSON input`). Both tokens are internals naming a JS API
 * or a parser state, not anything the user did or can act on; neither may
 * be the headline. Checked AFTER the status/credential branches so a known
 * HTTP condition (e.g. that 401) always wins over this shape, and the hint
 * deliberately does not assert that retrying helps — in the observed
 * instance (a stale credential, archive#3297) it would not have.
 */
const STREAM_BODY_ENDED_PATTERN =
  /ReadableStream|Unexpected end of JSON input/i;

/**
 * The one translation for that shape — a named constant because two exports
 * consume it: the `translateChatError` branch below, and
 * `describeInternalStreamFailure`, the deliberately narrow entry point for
 * surfaces (the session failure banner) whose contract is to quote recorded
 * causes VERBATIM and may rewrite only text with no user-meaningful content.
 */
const STREAM_BODY_ENDED_TRANSLATION: ChatErrorTranslation = {
  title: 'The reply ended early',
  body: 'The response ended before the reply finished, so nothing more arrived for this turn.',
  hint: 'This can be temporary. If it keeps happening, check this device’s connection to this Station.',
  callerHints: { noSend: true, noNewChat: true, neither: true },
  disclosureRaw: true,
};

/**
 * archive#3299, banner-side: returns product copy ONLY when the text's
 * entire information content is a browser/parser internal (the stream-ended
 * shape above), else `null` so the caller quotes the recorded cause
 * verbatim. Deliberately NOT the full `translateChatError` table: a session
 * failure cause like `Engine transport failed: ECONNREFUSED <host> while
 * resolving <path>` carries real diagnostic content, and rewriting it to a
 * pattern-guessed cause ("local model server is unreachable") would
 * attribute a meaning its producer never stated — the same defect class
 * this ticket fixes, in the opposite direction.
 */
export function describeInternalStreamFailure(text: string): string | null {
  return STREAM_BODY_ENDED_PATTERN.test(text)
    ? STREAM_BODY_ENDED_TRANSLATION.body
    : null;
}

/**
 * archive#1827 fallback net: only consulted when no `code` was supplied
 * (see `ChatErrorInput.code`'s doc comment) — a caller that persisted the
 * marker before this field existed, or an older client build. Narrowed to
 * the shape Claude's CLI actually emits ("No conversation found with
 * session ID:...") rather than a broad "not found", so it cannot swallow
 * an unrelated 404-shaped message.
 */
const TERMINAL_SESSION_PATTERN = /no conversation found with session id/i;

const CONTINUATION_WORKSPACE_CODES: ReadonlySet<string> = new Set(
  CONTINUATION_WORKSPACE_REFUSAL_CODES,
);

/**
 * Translates a raw chat/provider error into targeted, non-raw copy.
 *
 * Classification order (first match wins). archive#3120: every structured
 * `code` check now runs BEFORE every prose-pattern check, genuinely, not
 * just in the numbering below — moved here from further down in the
 * function so a future prose pattern can never preempt a backend-supplied
 * `code` by accident, not just "review confirmed none of today's prose
 * patterns collide."
 *   -4. `code` is a Muse deadline code (#2269: `MUSE_TURN_IDLE_TIMEOUT_CODE`
 *       / `MUSE_TURN_TOTAL_TIMEOUT_CODE`) -> Station stopped the turn at an
 *       idle window or a declared budget; not an engine or connection
 *       failure, so no retry hint. Checked right after the session-ended
 *       refusal.
 *   -3. `code === PRINCIPAL_UNRESOLVED_CODE` (archive#4518) -> the request's
 *       caller could not be resolved to a principal — a deterministic authz
 *       failure, never a temporary one, so the hint never claims retrying
 *       may help.
 *   -2. `code` identifies a continuation workspace refusal -> the binding is
 *       unsafe to resume.
 *   -1. `code` identifies a terminal engine binding (archive#1827) -> this
 *       specific native session is gone; retrying cannot help. When `code`
 *       is absent, falls back to matching the engine's own English
 *       (`TERMINAL_SESSION_PATTERN`) as a last resort — still evaluated at
 *       this same point, not lower in the function.
 *   -1b. `code` is the station-agent adapter's retriable turn failure
 *       (`station_agent_turn_failed`) -> the body is the adapter's
 *       status-derived sentence when the message is exactly one, else the
 *       generic copy; no other text under this code is quoted. The hint
 *       promises a retry because the event carries `retriable: true`
 *       (credentials first for a 401/403).
 *   0. Native `transport_*` codes (the FFI contract — see the `switch`).
 *   1. Client-abort-shaped message (prose) -> the response was stopped, not
 *      failed.
 *   2. Stall-watchdog-shaped message (prose) -> the connection went silent
 *      mid-turn (archive#1207) — a dropped/crashed transport, not a stopped
 *      response.
 *   3. 401 / credential-shaped message -> invalid Model connection credentials.
 *   4. Bedrock access-denied / on-demand-throughput-shaped message -> model
 *      not enabled for this account/region.
 *   5. Connection-refused / fetch-failed-shaped message -> local model
 *      server unreachable (Ollama-flavored when the message names Ollama).
 *   6. Agent-not-launchable-shaped message -> the agent's model isn't
 *      available on the configured connection; the user should pick a
 *      different model, not check their connection.
 *   7. Stream-ended-without-a-parseable-body-shaped message (archive#3299)
 *      -> the response stream closed on an incomplete body. Last of the
 *      shapes on purpose: it describes HOW the failure surfaced, not why,
 *      so every recognized cause above outranks it.
 *   8. Fallback -> the raw message plus a hedged retry hint that asserts
 *      nothing about the cause. Never a silent swallow or an unsupported
 *      assertion (archive#3299: "Retry your request." was such an
 *      assertion — a stale credential does not improve on retry).
 */
/** `SessionStartIndeterminateError`'s code (src-server session-turn-boundary). */
export { SESSION_START_INDETERMINATE_CODE };

const SESSION_START_INDETERMINATE_SUFFIX =
  /\s*Provider session creation may have completed\. Inspect the session before retrying\.\s*$/;

export function translateChatError(
  input: ChatErrorInput,
): ChatErrorTranslation {
  const { status, message, code, engineName, providerName } = input;
  const text = message || '';

  if (text === 'The requested conversation is unavailable.') {
    return {
      title: 'This chat couldn’t be resumed',
      body: 'Station couldn’t open the saved session for this chat.',
      hint: 'Sending again won’t fix this. If a message may not have been delivered, use Refresh delivery before sending a copy.',
      retryable: false,
    };
  }

  // The server wraps EVERY failed engine start in this code
  // (`runSessionStartWithBoundary`): an expired login and a Codex "thread …
  // already has an active writer" arrive alike, the engine's text followed by
  // the boundary's own sentence. Translate the engine's text as usual — its
  // specific copy is the useful part — and replace only the hint: the start
  // may have taken effect, so "retrying may help" is the one claim this
  // failure cannot make. The caller withholds its Retry for the same reason.
  if (code === SESSION_START_INDETERMINATE_CODE) {
    const cause = text
      .replace(SESSION_START_INDETERMINATE_SUFFIX, '')
      .replace(/[\s.]+$/, '')
      .trim();
    // An engine whose login lapsed fails at START as readily as mid-turn.
    // No cause: the provider call returned but Station could not record the
    // start, so "an unknown error" would understate what is known.
    const translated = cause
      ? (engineAuthTranslation(cause) ??
        translateChatError({ status, message: cause }))
      : {
          title: "The chat's start wasn't confirmed",
          body: 'The engine answered, but Station couldn’t record that this chat started.',
        };
    return {
      ...translated,
      title:
        translated.title === 'Error'
          ? "The chat didn't start"
          : translated.title,
      hint: 'Station may already have started this session. Check it before sending again.',
      // Its own declaration, replacing the inner cause's: the warning is the
      // point of this branch and is never traded for a resend suggestion. A
      // caller who may not send keeps the fact without "before sending".
      callerHints: {
        noNewChat: true,
        noSend: 'Station may already have started this session.',
        neither: 'Station may already have started this session.',
      },
    };
  }

  // A send refused because an earlier start on this Session blocks it.
  // Nothing was sent, and "try again in a moment" would be wrong: each code
  // says what actually clears it, and only that (the engine decides whether
  // Station can see it stop).
  if (
    code === TURN_START_HELD_CODE ||
    code === TURN_START_HELD_UNTIL_RESTART_CODE
  )
    return {
      title: 'Your earlier message may still be running',
      body: 'Station cannot tell whether your earlier message reached the agent, so this one was not sent.',
      hint:
        code === TURN_START_HELD_CODE
          ? 'Wait for that turn to finish. If the agent has stopped, send again: the earlier turn is then recorded as interrupted.'
          : 'This agent does not report when it stops. To send now, restart Station (quit and reopen the app): the earlier turn is then interrupted.',
      retryable: false,
    };
  if (code === CONVERSATION_PREDECESSOR_ENGINE_LIVE_CODE)
    return {
      title: 'The previous agent is still stopping',
      body: 'This chat’s agent failed, and its process has not stopped yet, so Station did not start a new one beside it. This message was not sent.',
      hint: 'Send again in a moment. If this keeps happening, restart Station (quit and reopen the app), which stops that process.',
      retryable: false,
    };
  if (code === AGENTS_REFRESHING_CODE)
    return {
      title: 'Your agents aren’t ready yet',
      body: 'Station has been reading them again for longer than usual, so this message was not sent.',
      hint: 'Retry sends it.',
    };
  // The server's sentence names the engine and what is missing.
  if (code === ENGINE_NO_ANSWER_CODE)
    return {
      title: 'The engine hasn’t answered yet',
      body:
        text || 'Station asked the engine and got no answer. Nothing was sent.',
      hint: 'Retry sends it.',
    };
  if (code === ENGINE_NOT_READY_CODE)
    return lacksOnlySignIn(text)
      ? engineSignInTranslation(
          text,
          engineName ?? /^(.+?) is not ready\./.exec(text)?.[1],
        )
      : {
          title: 'The engine can’t start yet',
          body:
            text || 'The engine answered that it can’t run. Nothing was sent.',
          hint: 'Once that is put right, Retry sends it.',
        };
  if (code === TURN_START_BUSY_CODE)
    return {
      title: 'Another start is still in progress',
      body: 'Another message or the agent’s own start has not finished on this chat, so this one was not sent.',
      hint: 'Send again once it has finished.',
      retryable: false,
    };

  // A dispatch refused because the session's lifecycle already ended — a
  // Station-side refusal, not an agent failure. The server's message is
  // already user-readable, but the structured code is what lets this branch
  // claim "ended" honestly instead of pattern-matching lifecycle prose.
  if (code === SESSION_ENDED_REJECTION_CODE) {
    return {
      title: 'This chat has ended',
      body:
        text ||
        'This session has already ended, so it cannot take another message.',
      hint: 'Start a new chat to continue.',
      callerHints: { noSend: true, noNewChat: null, neither: null },
      terminalSession: true,
    };
  }

  // The agent's configuration (its Agent, tool servers or engine connection)
  // changed under this chat's engine. Nothing was sent. Either the engine is
  // still running work it started before the change (that work can no longer
  // use tools, so it ends; sending again after it restarts the engine in
  // place), or the engine cannot resume (sending again starts a new session
  // from this conversation). The server's text says which; the hint is true
  // of both.
  if (code === SESSION_CONFIGURATION_REPLACED_CODE) {
    return {
      title: "This agent's settings changed",
      // The server's text already says what to do; the hint stands in only
      // when it sent none.
      body: text || '',
      ...(text
        ? {}
        : {
            hint: 'Send your message again once any work still running has finished: the chat continues this conversation with the new settings.',
          }),
      // A caller that may not send here has nothing true to be told.
      callerHints: { noNewChat: true, noSend: null, neither: null },
    };
  }

  // The engine cannot take the attachments, refused before anything reached
  // it. Deterministic: sending the same attachments again is refused again,
  // so this carries no "temporary" hint and callers withhold Retry
  // (`retryable: false`). The server's sentence names what the engine did not
  // advertise; the hint names the two things that actually change the answer.
  if (code === ATTACHMENT_INPUT_UNSUPPORTED_CODE) {
    return {
      title: "This engine can't take these attachments",
      body: `${text || 'This engine cannot take the attached files.'} Nothing was sent.`,
      hint: 'Remove the attachments to send your text, or switch to an engine or model that accepts them.',
      retryable: false,
    };
  }

  // Refused before anything was sent, until somebody frees space or raises the
  // limit: the server's sentence says which.
  if (
    code === ATTACHMENT_DISK_LOW_CODE ||
    code === ATTACHMENT_LIMIT_REACHED_CODE
  ) {
    return {
      title:
        code === ATTACHMENT_DISK_LOW_CODE
          ? 'Not enough free space'
          : 'File limit reached',
      body: `${text} Nothing was sent.`,
      hint: 'To send your text now, remove the file.',
      retryable: false,
    };
  }

  // #3290: Station could not apply its approval mode to OpenCode (the
  // user's or an organisation's configuration overrides it, or the chat runs
  // an agent Station does not govern). The server's sentence names the
  // setting; sending again is refused again until it changes, so this
  // carries no "temporary" hint and callers withhold Retry.
  if (code === ACP_APPROVAL_GOVERNANCE_REFUSED_CODE) {
    return {
      title: "Station's approval mode wasn't applied",
      body: /not (sent|started)/.test(text)
        ? text
        : `${text || "Station couldn't apply its approval mode to this engine."} Nothing was sent.`,
      // What Default would do depends on the chat (a configured default,
      // or Station's earlier takeover, makes Default apply a mode too), so
      // the server's sentence says it; this hint claims nothing about it.
      hint: 'Change the OpenCode setting or mode named above.',
      retryable: false,
    };
  }

  // The Agent now runs on a different engine than the one the composer showed
  // when this chat was started: refused before anything ran. The client has
  // re-read the Agent, so the chips now show the engine it is on; resending
  // blindly would run there without the user having looked, so there is no
  // Retry and the hint asks for the look. Not a terminal chat: nothing started.
  // The account this chat would run on is not the one that was signed in to
  // for it: refused before anything ran, with the message kept. A resend would
  // run on whichever account it is now, so there is no Retry; the hint asks for
  // the look.
  if (code === EXECUTION_CREDENTIAL_CHANGED_CODE) {
    return {
      title: 'This would run on a different account',
      // The server's sentence already says nothing was sent ("Nothing was
      // sent." or "not sent"): shown once.
      body: /(nothing was (sent|started)|not (sent|started))/i.test(text)
        ? text
        : `${text || 'The account this chat would use is not the one you signed in to.'} Nothing was sent.`,
      hint: 'Check which account is in use under Customize › Engines, then send again.',
      retryable: false,
    };
  }

  if (code === EXECUTION_ENGINE_CHANGED_CODE) {
    return {
      title: 'This Agent now runs somewhere else',
      body: `${text || "The Agent's engine changed after it was shown."} Nothing was sent.`,
      hint: 'Station has re-read the Agent. Check the engine and model shown, then send again.',
      retryable: false,
    };
  }

  // The engine this chat resolved to refused the model the composer showed.
  // The adapter ended the refused session (with this as its cause), and the
  // conversation continues in a successor session on the next send (the
  // continuation seam starts it with the model then requested), so this is not
  // a terminal chat: the user picks another model and sends again. Deterministic (the same model is refused
  // again), so no "temporary" hint and no Retry. This is also what a composer
  // working from a stale snapshot looks like once the engine behind an Agent
  // changed; the client re-reads those snapshots.
  if (code === MODEL_NOT_ADVERTISED_CODE) {
    // Only the quoted selector belongs to the model. Other refusals carry
    // the same code and may have no model in their message.
    const reason = text.replace(
      /did not advertise '([^']+)' for this session\.$/,
      (_, id: string) =>
        `did not advertise '${modelInMessage(id)}' for this session.`,
    );
    return {
      title: "This engine doesn't offer that model",
      body: `${reason || 'The engine did not offer the selected model.'} Nothing was sent.`,
      hint: 'Choose a model this engine offers and send again.',
      retryable: false,
    };
  }

  // #1796: full access refused before anything ran. Canned words only: the
  // server's prose is not rendered here (this surface is Markdown), and
  // nothing about it is temporary. The foreground send renders a structured
  // card instead (`FullAccessRefusalCard`); this is the queued-dispatch path.
  if (code === APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE) {
    return {
      title: 'Full access was not applied',
      body: "Only this Station's operator can allow full access for this device, so the message was not sent. Pick another approval mode to send it.",
    };
  }

  // The engine's workload scope was killed for exhausting its memory budget.
  // The server's sentence is Station's own (budget and peak, no engine
  // prose), so it is the body. Resending the original prompt would restart
  // the same concurrent work from scratch: the card offers Continue, whose
  // next turn carries Station's recovery note (see
  // `memory-exhaustion-recovery.ts`), instead of Send again.
  if (code === ENGINE_MEMORY_EXHAUSTED_CODE) {
    return {
      title: 'The engine ran out of memory',
      body: text,
      hint: 'Continue picks the task up where it stopped.',
      callerHints: { noNewChat: true, noSend: null, neither: null },
      retryable: false,
    };
  }

  // #2269: a Station-owned deadline ended the turn. Neither code is an
  // engine or connection failure, so the fallback's "Retrying may help if
  // this was a temporary failure" would misstate the cause. The raw message
  // (with the window/budget in ms) stays behind Details.
  if (code === MUSE_TURN_IDLE_TIMEOUT_CODE) {
    return {
      title: 'Turn stopped after going quiet',
      body: 'Station stopped this turn after a full idle window with no output and no tool reported running.',
      disclosureRaw: true,
    };
  }
  if (code === MUSE_TURN_TOTAL_TIMEOUT_CODE) {
    return {
      title: 'Turn stopped at its time budget',
      body: 'Station stopped this turn when it reached the time budget declared for it.',
      disclosureRaw: true,
    };
  }

  // archive#4518: the request's caller could not be resolved to a principal
  // (`PrincipalUnresolvedError`, `principal-resolver.ts`) — a deterministic
  // authz failure (no verified identity, no home-possession/tenant authority
  // fact for this request), never a transient one. The generic fallback's
  // "Retrying may help if this was a temporary failure" hint would be false
  // here: the SAME request, same credential, fails the SAME way every time.
  if (code === PRINCIPAL_UNRESOLVED_CODE) {
    // (archive#4518): the body must be a short, human CANNED
    // string, never the raw server message — `text` here is
    // `PrincipalUnresolvedError`'s engineering-shaped
    // "Unable to resolve a principal: <reason>", which is exactly the
    // archive#3120-class defect this file documents elsewhere (carrying an internal
    // string faithfully into a human headline). A body that fell back to
    // `text` when present (which it always was) meant it WAS the headline.
    //
    // deliberately NO `disclosureRaw` here.
    // This error's only delivery path is the pre-stream `/chat` 400 handled
    // by `useActiveChatSessionMessaging`, which builds its ephemeral bubble
    // straight from this translation and never calls
    // `formatChatErrorDisplay` (the only reader of `disclosureRaw`) — and
    // the SSE `[SYSTEM_EVENT] [CHAT_ERROR]` marker path that DOES call it
    // can't emit this code either, because a turn that never started (this
    // IS "never started" — resolution fails before dispatch) never reaches
    // the marker-writing settle path. `disclosureRaw: true` was therefore a
    // flag nothing derives — always inert for this branch, not "still
    // carries the raw text somewhere for bug reports": it never does. The
    // canned body above is the whole delivery.
    return {
      title: "This Station couldn't verify who's asking",
      body: "This device isn't authorized to chat on this Station yet. It needs to be paired and approved before it can send messages.",
      hint: 'Retrying won’t fix this. Connect this device, then try again.',
    };
  }

  if (
    code === WORKTREE_UNAVAILABLE_CODE &&
    /^(?:worktree_unavailable: )?Station could not resolve worktree base HEAD to a Git commit\.$/.test(
      text,
    )
  ) {
    return {
      title: 'Chat could not start',
      body: 'Station couldn’t make a separate copy for this chat.',
      hint: 'Make a commit on the current branch, or choose “Work in the folder” in the Project’s settings.',
      checkoutHint:
        'Make a commit on the current branch, or start without a separate copy.',
      disclosureRaw: true,
    };
  }

  // The refusal lists the files too; those stay in Details.
  const uncommitted =
    code === WORKTREE_UNAVAILABLE_CODE &&
    /: the Project folder has (\d+ uncommitted changes?) \(/.exec(text)?.[1];
  if (uncommitted) {
    const those = uncommitted.startsWith('1 ') ? 'it' : 'them';
    return {
      title: 'Chat could not start',
      body: `A separate copy starts from the last commit, and this folder has ${uncommitted}.`,
      hint: `Commit or discard ${those}, or choose “Work in the folder” in the Project’s settings.`,
      checkoutHint: `Commit or discard ${those}, or start without a separate copy.`,
      disclosureRaw: true,
    };
  }

  if (
    code === WORKTREE_UNAVAILABLE_CODE &&
    text.includes('This repository uses jj')
  ) {
    return {
      title: 'Chat could not start',
      body: 'This repository uses jj, and separate copies don’t work with jj yet.',
      hint: 'Choose “Work in the folder” in the Project’s settings.',
      checkoutHint: 'This chat can work in the folder itself.',
      disclosureRaw: true,
    };
  }

  if (code && CONTINUATION_WORKSPACE_CODES.has(code)) {
    return {
      title: 'This chat can’t continue',
      body: text || 'This chat’s workspace isn’t safe to continue in.',
      hint: 'Start a new chat.',
      callerHints: { noSend: true, noNewChat: null, neither: null },
      terminalSession: true,
    };
  }

  const openCode =
    input.engineId === 'opencode' || /^The OpenCode turn failed:/i.test(text);
  // Station's own refusal (sign-in, a rate limit) is never the provider's.
  const stationRefused =
    /^Station refused the request\b/.test(text) ||
    /(?:^|_)(?:re)?authentication_required$/.test(code ?? '');
  const kind = stationRefused
    ? 'unknown'
    : connectionFailureKind({
        message: text,
        code: status === 401 || status === 429 ? String(status) : code,
      });
  if (
    (code === ENGINE_TURN_FAILED_CODE ||
      !code ||
      /^(?:429|usage_limit_reached|rate_limit_error|rate_limited|too_many_requests|insufficient_quota)$/i.test(
        code,
      ) ||
      (openCode && code !== MCP_SIGN_IN_REQUIRED_CODE)) &&
    !STATION_AGENT_CLASSIFIED_REASON.test(text.trim())
  ) {
    if (kind === 'quota' || kind === 'rate-limit')
      return {
        title: modelRouteFailureLabel('limit'),
        body: 'The provider could not serve this model.',
        hint: 'Wait for the limit to reset or choose another model, then try again.',
        callerHints: { noNewChat: true },
        disclosureRaw: true,
        incident: 'provider',
      };
    if (openCode && kind === 'transport')
      return {
        title: 'OpenCode connection failed',
        body: 'Station could not reach the OpenCode server or the server refused the request.',
        hint: 'Ask the operator to check the OpenCode server, then try again.',
        callerHints: { noNewChat: true },
        disclosureRaw: true,
        incident: 'engine',
      };
    if (
      kind === 'authentication' &&
      (openCode ||
        (/(?:api[ _-]?key|model provider)/i.test(text) &&
          code === ENGINE_TURN_FAILED_CODE))
    )
      return {
        title: modelRouteFailureLabel('authentication'),
        body: openCode
          ? 'OpenCode manages this model’s provider.'
          : 'The provider refused access to this model.',
        hint: openCode
          ? 'Ask its administrator to check provider access in OpenCode, then try again.'
          : 'Ask the operator to check provider access, then try again.',
        callerHints: { noNewChat: true },
        disclosureRaw: true,
        incident: 'provider',
      };
  }

  if (code === ENGINE_TURN_FAILED_CODE) {
    if (text === CLAUDE_PROXY_VERSION_FAILURE) {
      return {
        title: 'This turn did not complete',
        body: text,
      };
    }
    const auth = openCode ? null : engineAuthTranslation(text, engineName);
    if (auth) return auth;
    return {
      title: 'This turn did not complete',
      body: 'The engine reported an error for this turn.',
      hint: 'Open Details to see the engine’s message.',
      callerHints: { noSend: true, noNewChat: true, neither: true },
      disclosureRaw: true,
    };
  }

  // The same status-derived sentence also arrives UNCODED: the failed-turn
  // marker a direct /chat turn persists (`[CHAT_ERROR] <sentence>`) carries
  // no code after a reload. Exact match only, so it reads the same either way.
  const classifiedReason =
    code === STATION_AGENT_TURN_FAILED_CODE || code === undefined
      ? STATION_AGENT_CLASSIFIED_REASON.exec(text.trim())
      : null;
  if (classifiedReason?.[1] === 'stopped answering') {
    // Messages that wait go by themselves once it is back; this one doesn't.
    return {
      title: 'This answer was cut off',
      body: `${providerName ?? 'The model provider'} stopped answering.`,
      hint: 'Send again asks the same question once more.',
      callerHints: { noNewChat: true, noSend: null, neither: null },
    };
  }
  if (classifiedReason) {
    return {
      title: 'This turn did not complete',
      body: classifiedReason[0],
      hint:
        classifiedReason[1] === 'rejected the credentials'
          ? "Check the provider's credentials, then send your message again."
          : 'Your message was kept. Send it again to retry.',
      callerHints:
        classifiedReason[1] === 'rejected the credentials'
          ? {
              noNewChat: true,
              noSend: "The provider's credentials need checking.",
              neither: "The provider's credentials need checking.",
            }
          : { noNewChat: true, noSend: null, neither: null },
    };
  }

  // The engine itself answered that it needs a sign-in. The server's text
  // names the engine; nothing is temporary until the user signs in.
  if (code === MCP_SIGN_IN_REQUIRED_CODE)
    return {
      title: 'Sign in to this tool integration',
      incident: 'tool',
      body: text,
      // "→" matches the server's own sign-in body this hint sits under.
      hint: 'Open Customize › Tools, sign in to the integration, then try again.',
      retryable: false,
    };

  if (code === AGENT_START_CANCELLED_CODE)
    return {
      title: 'Not sent',
      body: 'You stopped this message before it was sent.',
      retryable: false,
    };

  if (code === AGENT_CONFIGURATION_CHANGED_CODE)
    return {
      title: 'Not sent',
      body: "Your agents changed just now, so this wasn't sent. Send it again.",
      retryable: false,
    };

  if (code === MODEL_PROVIDER_AMBIGUOUS_CODE) {
    return {
      title: 'Station can’t choose a provider',
      body: MODEL_PROVIDER_AMBIGUOUS_SUMMARY,
      retryable: false,
      disclosureRaw: true,
    };
  }

  if (code === ENGINE_SIGN_IN_REQUIRED_CODE)
    return engineSignInTranslation(text, engineName);

  if (code === STATION_AGENT_TURN_FAILED_CODE) {
    return {
      title: 'This turn did not complete',
      body: 'The Station agent could not finish this turn.',
      hint: 'Your message was kept. Send it again to retry.',
      callerHints: { noNewChat: true, noSend: null, neither: null },
    };
  }

  if (
    code === ENGINE_SESSION_BINDING_DEAD_CODE ||
    (code === undefined && TERMINAL_SESSION_PATTERN.test(text))
  ) {
    // #765 A1: no longer `terminalSession` — the CONVERSATION survives this
    // failure. Only the engine-native session binding is dead; the server's
    // continuation seam reserves a fresh child session for the next turn and
    // refuses to re-present a cursor a dead binding already disproved
    // (`conversation-lineage.ts`), carrying the transcript forward as a seed
    // when no trustworthy cursor exists. So "send it again" is a true claim
    // now, where the pre-#765 copy could only honestly offer a new chat.
    return {
      title: 'This chat’s engine session was lost',
      body: 'The engine couldn’t reopen its session for this chat, so this turn failed.',
      hint: 'Send your message again to continue in a new engine session, or start a new chat.',
      callerHints: {
        noSend: null,
        noNewChat:
          'Send your message again to continue in a new engine session.',
        neither: null,
      },
      disclosureRaw: true,
    };
  }

  // Native transport codes are the FFI contract. `message` is display-only:
  // never infer the class from its wording, because Rust may reword it.
  switch (code) {
    case 'transport_capacity':
      return {
        title: 'Station connection is busy',
        body: text || 'This Station has too many concurrent requests.',
        hint: 'Wait for current requests to finish, then Retry.',
      };
    case 'transport_timeout':
      return {
        title: 'Connection to this Station timed out',
        body: text || 'The connection timed out.',
        hint: 'Check that Station is reachable, then Retry.',
      };
    case 'transport_tls':
      return {
        title: 'Secure connection to this Station failed',
        body: text || 'The secure connection failed.',
        hint: 'Check its address, certificate, and device clock, then Retry.',
      };
    case 'network_changed':
    case 'transport_reset':
      return {
        title: 'Connection to this Station was interrupted',
        body: text || 'The connection was interrupted.',
        hint: 'Retry to reconnect and resend your saved message.',
      };
    case 'transport_dns':
      return {
        title: 'Station address could not be resolved',
        body: text || 'The Station address could not be resolved.',
        hint: 'Check the selected Station address, then Retry.',
      };
    case 'transport_refused':
    case 'transport_unreachable':
    case 'transport':
      return {
        title: 'Station is unreachable',
        body: text || 'The connection to this Station failed.',
        hint: 'Check that Station is running at the selected address, then Retry.',
      };
  }

  if (code === RESOURCE_ENGINE_START_CAPACITY_CODE) {
    return {
      title: 'Another engine is starting',
      body: text || 'Another engine start still owns the start slot.',
      hint: 'Retry after that start settles.',
    };
  }

  if (ABORTED_PATTERN.test(text)) {
    return {
      title: 'Response stopped before it finished',
      body: 'The connection to this Station ended mid-response. Your provider is fine.',
      hint: 'Your message was kept. Send it again to retry.',
    };
  }

  if (STALLED_PATTERN.test(text)) {
    return {
      title: 'Station stopped responding',
      body: 'No response arrived for a while, likely a dropped connection or Station restart. Your provider is fine.',
      hint: 'Your message was kept. Retry to reconnect and resend it.',
    };
  }

  if (
    status === 401 ||
    kind === 'authentication' ||
    CREDENTIALS_PATTERN.test(text)
  ) {
    return {
      title: 'Provider credentials were rejected',
      body: 'The credentials for this Provider are invalid or have expired.',
      hint: 'Open Customize › Providers, update the access key, secret, or token for this connection, then retry.',
    };
  }

  if (BEDROCK_ACCESS_PATTERN.test(text)) {
    return {
      title: 'Model is not enabled for this account/region',
      body: "This model isn't enabled for your AWS account in the selected region yet.",
      hint: 'In the AWS Bedrock console for this region, request or verify model access and retry, or choose a different provider.',
    };
  }

  if (UNREACHABLE_PATTERN.test(text)) {
    const isOllama = OLLAMA_PATTERN.test(text);
    return {
      title: isOllama
        ? 'Ollama server is unreachable'
        : 'Local model server is unreachable',
      body: isOllama
        ? 'Station could not reach the local Ollama server.'
        : 'Station could not reach the configured local model server.',
      hint: isOllama
        ? 'Make sure Ollama is running and reachable at its configured URL, then retry.'
        : 'Check that the server is running and reachable, then retry.',
    };
  }

  if (NOT_LAUNCHABLE_PATTERN.test(text)) {
    return {
      title: 'Agent model is not available',
      body: "This agent's configured model isn't available on the current connection, so it couldn't start.",
      hint: 'Select a different model from the model picker above, or update the agent\u2019s model setting to one the connection provides.',
    };
  }

  // archive#3299: see STREAM_BODY_ENDED_PATTERN. Placed after every
  // status/credential/transport branch on purpose \u2014 this is the shape of the
  // failure, not its cause, so any recognized cause outranks it.
  if (STREAM_BODY_ENDED_PATTERN.test(text)) {
    return STREAM_BODY_ENDED_TRANSLATION;
  }

  return {
    title: 'Error',
    body: 'Station couldn’t complete this request.',
    disclosureRaw: true,
    // archive#3299: the fallback classified nothing, so it must not assert
    // that retrying helps \u2014 that is a claim about a cause it does not know.
    hint: 'Retrying may help if this was a temporary failure.',
    callerHints: { noNewChat: true, noSend: null, neither: null },
  };
}

/** Strip the projection's ⚠️ prefix so Details can show the engine text. */
export function projectedRuntimeErrorRaw(text: string): string {
  const match = /^⚠️ ([\s\S]*?)( \(repeated \d+×\))?$/.exec(text);
  return match?.[1] ?? text;
}

/** The memory-kill card once Station has continued on its own. */
export const MEMORY_EXHAUSTION_CONTINUING_DISPLAY =
  '**The engine ran out of memory and was restarted. Continuing.**\n\nStation started it again with a note of the commands that were interrupted.';

/** What the Continue action sends after a memory kill; Station adds the rest. */
export const MEMORY_EXHAUSTION_CONTINUE_TEXT =
  'Continue the task from where it stopped.';

/**
 * The hint to show THIS caller. One rule for every chat error copy surface
 * (the error card, the reply bubble live and reloaded, the send-failure
 * notice). Full access (no answer, or both halves allowed) sees `hint`. A
 * caller the server's open read refused a send (`continue === false`) or a
 * new chat (`startChat === false`) sees ONLY what the translation declares
 * for its kind in `callerHints`; anything undeclared shows no hint.
 */
export function chatErrorHintFor(
  translation: ChatErrorTranslation,
  callerAccess?: { continue?: boolean; startChat?: boolean },
): string | undefined {
  const noSend = callerAccess?.continue === false;
  const noNewChat = callerAccess?.startChat === false;
  if (!noSend && !noNewChat) return translation.hint;
  const declared =
    translation.callerHints?.[
      noSend && noNewChat ? 'neither' : noSend ? 'noSend' : 'noNewChat'
    ];
  if (declared === true) return translation.hint;
  return declared ?? undefined;
}

/**
 * Renders a `ChatErrorTranslation` as the markdown chat copy shown to the
 * user. Raw engine text is not inlined — `disclosureRaw` is a Details control.
 */
export function formatChatErrorDisplay(
  translation: ChatErrorTranslation,
  callerAccess?: { continue?: boolean; startChat?: boolean },
): string {
  const lines = [`**${translation.title}**`, '', translation.body];
  const hint = chatErrorHintFor(translation, callerAccess);
  if (hint) {
    lines.push('', hint);
  }
  return lines.join('\n');
}
