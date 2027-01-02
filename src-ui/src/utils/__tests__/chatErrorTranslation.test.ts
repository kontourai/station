import { translateProjectedRuntimeError } from '../historyChatError';
// @vitest-environment jsdom

import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';
import { PRINCIPAL_UNRESOLVED_CODE } from '@kontourai/station-contracts/principal';
import {
  MUSE_TURN_IDLE_TIMEOUT_CODE,
  MUSE_TURN_TOTAL_TIMEOUT_CODE,
} from '@kontourai/station-contracts/provider';
import { describe, expect, it, test } from 'vitest';
import {
  formatChatErrorDisplay,
  SESSION_START_INDETERMINATE_CODE,
  translateChatError,
} from '../chatErrorTranslation';
import { describeProviderDefaultFailure } from '../providerDefaultFailure';

// Fixture-based per the plan's Stop-short risks: the real AWS Bedrock
// "model not enabled" exception text could not be captured live in
// planning, so these are representative, pattern-matched fixtures —
// (archive#196) is where the live text gets confirmed against these patterns.
describe('translateChatError', () => {
  it('an unconfirmed start with no engine cause says what is known, not "unknown"', () => {
    const translation = translateChatError({
      status: 400,
      code: SESSION_START_INDETERMINATE_CODE,
      message:
        'Provider session creation may have completed. Inspect the session before retrying.',
    });
    expect(translation.title).toBe("The chat's start wasn't confirmed");
    expect(translation.body).not.toMatch(/unknown/i);
    expect(translation.hint).toBe(
      'Station may already have started this session. Check it before sending again.',
    );
  });

  // #2269: a Station-owned deadline is not a transient engine failure, so
  // the fallback's retry hint must not appear, and the headline names the
  // deadline rather than a generic "Error". The codes come from the same
  // contract the Muse adapter publishes them from.
  it.each([
    [
      MUSE_TURN_IDLE_TIMEOUT_CODE,
      'Muse turn was idle for 1800000ms with no verified protocol activity and no tool running (last activity at 2026-09-22T18:05:05.000Z), so Station stopped it.',
      /going quiet/i,
    ],
    [
      MUSE_TURN_TOTAL_TIMEOUT_CODE,
      'Muse did not finish the turn within the 3600000ms turn budget declared for it, so Station stopped it.',
      /time budget/i,
    ],
  ])('names a %s deadline without a retry claim', (code, message, title) => {
    const result = translateChatError({ code, message });
    expect(result.title).toMatch(title);
    expect(result.hint).toBeUndefined();
    expect(formatChatErrorDisplay(result)).not.toMatch(/retrying may help/i);
    expect(result.disclosureRaw).toBe(true);
    // The same message without the code still reaches the honest fallback.
    expect(translateChatError({ message }).hint).toMatch(/retrying may help/i);
  });

  it('does not suggest retrying an unavailable conversation', () => {
    const result = translateChatError({
      message: 'The requested conversation is unavailable.',
    });
    expect(result.retryable).toBe(false);
    expect(result.title).toMatch(/couldn’t be resumed/);
    expect(formatChatErrorDisplay(result)).not.toMatch(/retrying may help/i);
  });

  it.each([
    "This agent's settings changed while the chat was still working. That work can no longer use tools. When it finishes, send your message again: the chat continues this conversation with the new settings.",
    "This agent's settings changed and this chat's engine can't pick up where it left off. Send your message again: the chat continues this conversation in a new session with the new settings.",
    "This agent's settings changed again before your message was sent, so nothing was sent. Send it again: the chat continues with the new settings.",
  ])(
    'shows a replaced-configuration refusal as the server wrote it, with no hint repeating it: %s',
    (message) => {
      const result = translateChatError({
        status: 409,
        code: 'session_configuration_replaced',
        message,
      });
      expect(result.title).toBe("This agent's settings changed");
      expect(result.body).toBe(message);
      expect(result.hint).toBeUndefined();
      expect(formatChatErrorDisplay(result)).not.toMatch(/retrying may help/i);
      expect(result.title).not.toBe('Error');
    },
  );

  it('falls back to a one-sentence hint when the server sent no text for a replaced configuration', () => {
    const result = translateChatError({
      status: 409,
      code: 'session_configuration_replaced',
      message: '',
    });
    expect(result.title).toBe("This agent's settings changed");
    expect(result.body).toBe('');
    expect(result.hint).toBe(
      'Send your message again once any work still running has finished: the chat continues this conversation with the new settings.',
    );
  });

  it('classifies an ended-session refusal by backend code as a Station-side end, not an error', () => {
    const result = translateChatError({
      code: 'session_ended',
      message:
        'This session has already ended, so it cannot take another message. Start a new chat to continue.',
    });

    expect(result.title).toBe('This chat has ended');
    expect(result.body).toMatch(/already ended/i);
    expect(result.hint).toMatch(/new chat/i);
    expect(result.terminalSession).toBe(true);
    // The internal lifecycle vocabulary must not be the classification basis
    // or the headline.
    expect(result.title).not.toMatch(/terminal/i);
  });

  // archive#4518: a device session's chat request that could not be
  // resolved to a principal (`PrincipalUnresolvedError`,
  // `principal-resolver.ts`) is a deterministic authz failure, never a
  // transient one — the generic fallback's "Retrying may help if this was a
  // temporary failure" hint would be actively false here.
  //
  // imports `PRINCIPAL_UNRESOLVED_CODE` from the SAME
  // contract the server stamps `PrincipalUnresolvedError.code` from and the
  // client module matches against — a rename on either side reds this test
  // instead of the two silently drifting apart. The body must be a CANNED
  // human string, never the raw server message forwarded verbatim (the
  // discriminating assertion below).
  //
  //NO `disclosureRaw` pin here — this
  // error's only delivery path (the pre-stream `/chat` 400 handled by
  // `useActiveChatSessionMessaging`) never calls `formatChatErrorDisplay`,
  // the only reader of that flag, so setting it here would be inert: a flag
  // nothing derives. The canned body is the whole delivery.
  it('classifies a principal-resolution refusal by backend code as non-retryable, with a canned body — never the raw server message', () => {
    const rawServerMessage =
      'Unable to resolve a principal: personal-mode request carries no verified identity and no home-possession authority fact';
    const result = translateChatError({
      code: PRINCIPAL_UNRESOLVED_CODE,
      message: rawServerMessage,
    });

    expect(result.title).not.toBe('Error');
    expect(result.hint).toBeDefined();
    expect(result.hint).not.toMatch(/retrying may help/i);
    expect(result.hint).not.toMatch(/temporary failure/i);
    // The discriminating assertion: the body is canned copy, not the raw
    // engineering string forwarded verbatim.
    expect(result.body.startsWith('Unable to resolve a principal:')).toBe(
      false,
    );
    expect(result.body).not.toBe(rawServerMessage);
    expect(result.body).toMatch(/authorized|paired|approved/i);
  });

  it('classifies a continuation workspace refusal by backend code, not its message', () => {
    const result = translateChatError({
      code: 'continuation_workspace_worktree_gone',
      message: 'Synthetic provider failure',
    });

    expect(result.title).toBe('This chat can’t continue');
    expect(result.body).toBe('Synthetic provider failure');
    expect(result.hint).not.toMatch(/Provider settings/i);
  });

  it('explains the missing HEAD commit and keeps Details and Send again', () => {
    const result = translateChatError({
      status: 409,
      code: 'worktree_unavailable',
      message:
        'worktree_unavailable: Station could not resolve worktree base HEAD to a Git commit.',
    });
    expect(result).toMatchObject({
      body: 'Station couldn’t make a separate copy for this chat.',
      hint: 'Make a commit on the current branch, or choose “Work in the folder” in the Project’s settings.',
      checkoutHint:
        'Make a commit on the current branch, or start without a separate copy.',
      disclosureRaw: true,
    });
    expect(result.retryable).not.toBe(false);
  });

  it('says what a dirty folder means, and keeps Details and Send again', () => {
    const message =
      'worktree_unavailable: Cannot provision isolated worktree from a dirty repository: the Project folder has 1 uncommitted change (draft.txt).';
    const result = translateChatError({
      status: 409,
      message,
      code: 'worktree_unavailable',
    });
    expect(result).toMatchObject({
      body: 'A separate copy starts from the last commit, and this folder has 1 uncommitted change.',
      hint: 'Commit or discard it, or choose “Work in the folder” in the Project’s settings.',
      checkoutHint: 'Commit or discard it, or start without a separate copy.',
    });
    expect(result.disclosureRaw && message).toContain('draft.txt');
    expect(result.retryable).not.toBe(false);
    expect(result.hint).not.toMatch(/make a commit/i);
    expect(
      translateChatError({
        status: 409,
        message: message.replace(
          '1 uncommitted change',
          '2 uncommitted changes',
        ),
        code: 'worktree_unavailable',
      }).hint,
    ).toContain('Commit or discard them, or');
  });

  it('says that a jj repository has no separate copies, and where to work instead', () => {
    expect(
      translateChatError({
        status: 409,
        code: 'worktree_unavailable',
        message:
          'worktree_unavailable: This repository uses jj, and separate copies don’t work with jj yet. Start without a separate copy.',
      }),
    ).toMatchObject({
      body: 'This repository uses jj, and separate copies don’t work with jj yet.',
      hint: 'Choose “Work in the folder” in the Project’s settings.',
      checkoutHint: 'This chat can work in the folder itself.',
    });
  });

  it.each([
    [
      'The OpenCode turn failed: Invalid API key',
      'Provider access rejected',
      /access in OpenCode/,
    ],
    [
      'The OpenCode turn failed: OpenCode server returned 401',
      'OpenCode connection failed',
      /OpenCode server/,
    ],
    [
      'The OpenCode turn failed: 429. Login expired',
      'Provider limit reached',
      /limit to reset/,
    ],
  ] as const)('offers the relevant repair for %s', (message, title, hint) => {
    const error = translateChatError({ message, code: 'engine-turn-failed' });
    expect(error.title).toBe(title);
    expect(error.hint).toMatch(hint);
    expect(error.signIn).toBeUndefined();
  });

  it.each([
    ['authentication_required', 'authentication_required'],
    ['account_authentication_required', 'account_authentication_required'],
    [
      'authentication_required',
      'Station refused the request: authentication_required (HTTP 401)',
    ],
    ['http_401', 'Station refused the request (HTTP 401)'],
    ['rate_limited', 'Station refused the request: rate_limited (HTTP 429)'],
  ])(
    'does not blame a provider for a refusal by Station (%s, %s)',
    (code, message) => {
      const error = translateChatError({ code, message });
      expect(error.title).not.toMatch(/^Provider/);
      expect(error.incident).toBeUndefined();
    },
  );

  it('honors an explicit usage limit even when the message mentions expired credentials', () => {
    expect(
      translateChatError({
        code: 'usage_limit_reached',
        message: 'The request failed: expired credentials',
      }),
    ).toMatchObject({
      title: 'Provider limit reached',
      incident: 'provider',
    });
  });

  it('classifies a 401 status as a bad-credentials failure', () => {
    const result = translateChatError({
      status: 401,
      message:
        'UnrecognizedClientException: The security token included in the request is invalid',
    });

    expect(result.title).toMatch(/credentials/i);
    expect(result.body).not.toContain('UnrecognizedClientException');
    expect(result.hint).toMatch(/Customize.*Providers/);
  });

  it('classifies a credential-shaped message even without a 401 status', () => {
    const result = translateChatError({
      message: 'Error: Missing credentials in config',
    });

    expect(result.title).toMatch(/credentials/i);
  });

  it('classifies a Bedrock access-denied fixture as a region/model-access failure', () => {
    const result = translateChatError({
      message:
        'AccessDeniedException: User is not authorized to perform: bedrock:InvokeModel',
    });

    expect(result.title).toMatch(/not enabled/i);
    expect(result.hint).toMatch(/AWS Bedrock console/i);
  });

  it('classifies a Bedrock on-demand throughput fixture as a region/model-access failure', () => {
    const result = translateChatError({
      message:
        "ValidationException: Invocation of model ID some-model with on-demand throughput isn't supported",
    });

    expect(result.title).toMatch(/not enabled/i);
  });

  it('classifies a fetch-failed/ECONNREFUSED fixture naming Ollama as Ollama-unreachable', () => {
    const result = translateChatError({
      message:
        'TypeError: fetch failed (cause: connect ECONNREFUSED 127.0.0.1:11434 to Ollama)',
    });

    expect(result.title).toMatch(/Ollama/i);
    expect(result.hint).toMatch(/Ollama is running/i);
  });

  it('classifies a generic fetch-failed fixture without Ollama context as a generic local-server failure', () => {
    const result = translateChatError({
      message: 'TypeError: fetch failed',
    });

    expect(result.title).toMatch(/Local model server/i);
    expect(result.title).not.toMatch(/Ollama/i);
  });

  it('falls back to the raw message plus a hedged retry hint for an unrecognized error, never asserting a Model-connection cause', () => {
    const result = translateChatError({
      status: 500,
      message: 'Synthetic provider failure',
    });

    expect(result.body).not.toContain('Synthetic provider failure');
    expect(result.disclosureRaw).toBe(true);
    // archive#3299: the fallback classified NOTHING, so its hint must not
    // assert that retrying helps — a stale credential does not improve on
    // retry, and telling the user it will is an unfounded claim.
    expect(result.hint).not.toBe('Retry your request.');
    expect(result.hint).toMatch(/temporary/i);
    expect(`${result.title} ${result.body} ${result.hint}`).not.toMatch(
      /Provider/i,
    );
  });

  // archive#3299: the stream ended without a well-formed body — the client
  // opened an SSE stream and received a short non-SSE error body instead.
  // The raw text is a browser internal naming a JS API; it must never be the
  // headline the user reads.
  describe('a stream that ended without a parseable body (station#3299)', () => {
    const RAW_STREAM_ERROR =
      "Failed to execute 'close' on 'ReadableStreamDefaultController': Unexpected end of JSON input";

    it('REPRO: translates the ReadableStreamDefaultController exception instead of passing it through verbatim', () => {
      const result = translateChatError({ message: RAW_STREAM_ERROR });

      // Not the bare fallback: a real classification with product copy.
      expect(result.title).not.toBe('Error');
      const headline = `${result.title} ${result.body} ${result.hint ?? ''}`;
      expect(headline).not.toContain('ReadableStreamDefaultController');
      expect(headline).not.toContain("Failed to execute 'close'");
      expect(headline).not.toContain('Unexpected end of JSON input');
      // The raw text stays available for bug reports, behind the existing
      // archive#1827 disclosure mechanism — never as the headline.
      expect(result.disclosureRaw).toBe(true);
      // The client cannot know a retry helps here (archive#3297: the underlying
      // cause in the observed instance was a stale credential).
      expect(result.hint).not.toBe('Retry your request.');
      // That cause is this device's credential at Station, not the model
      // connection, so the hint points at the device's connection.
      expect(result.hint).toBe(
        'This can be temporary. If it keeps happening, check this device’s connection to this Station.',
      );
      expect(result.body).toBe(
        'The response ended before the reply finished, so nothing more arrived for this turn.',
      );
    });

    it('REPRO: a bare "Unexpected end of JSON input" (no stream-controller wrapper) classifies the same way', () => {
      const result = translateChatError({
        message: 'Unexpected end of JSON input',
      });

      expect(result.title).not.toBe('Error');
      expect(`${result.title} ${result.body}`).not.toContain(
        'Unexpected end of JSON input',
      );
    });

    it('prefers the underlying HTTP condition when one is known: a 401 wins over the stream-shape prose', () => {
      const result = translateChatError({
        status: 401,
        message: RAW_STREAM_ERROR,
      });

      expect(result.title).toBe('Provider credentials were rejected');
    });
  });

  it('classifies native transport capacity by code, never by its detail', () => {
    const result = translateChatError({
      code: 'transport_capacity',
      message: 'Synthetic transport detail.',
    });

    expect(result.title).toBe('Station connection is busy');
    expect(result.body).toBe('Synthetic transport detail.');
    expect(result.hint).toBe(
      'Wait for current requests to finish, then Retry.',
    );
  });

  it.each([
    [
      'transport_dns',
      'Connection timed out unexpectedly.',
      'Station address could not be resolved',
    ],
    [
      'transport_timeout',
      'TLS certificate changed unexpectedly.',
      'Connection to this Station timed out',
    ],
    [
      'transport_tls',
      'Station host could not be resolved unexpectedly.',
      'Secure connection to this Station failed',
    ],
    [
      'transport_refused',
      'Connection reset unexpectedly.',
      'Station is unreachable',
    ],
    [
      'network_changed',
      'Station refused unexpectedly.',
      'Connection to this Station was interrupted',
    ],
    [
      'transport_reset',
      'Station refused unexpectedly.',
      'Connection to this Station was interrupted',
    ],
    [
      'transport_unreachable',
      'Connection timed out unexpectedly.',
      'Station is unreachable',
    ],
  ])(
    'classifies native %s by code despite deliberately mismatched detail (detail must not classify)',
    (code, message, title) => {
      const result = translateChatError({ message, code });

      expect(result.title).toBe(title);
      expect(result.body).toBe(message);
      expect(result.hint).not.toMatch(/Provider settings/i);
    },
  );

  it('keeps unclassified native transport on the generic Station connection message', () => {
    const result = translateChatError({
      message: 'Unexpected transport detail.',
      code: 'transport',
    });

    expect(result.title).toBe('Station is unreachable');
    expect(result.body).toBe('Unexpected transport detail.');
  });

  it("classifies the stall watchdog's own message as a silent connection drop, not a stopped response (station#1207)", () => {
    const result = translateChatError({
      message: 'The connection to Station stalled — no response for 60s.',
    });

    expect(result.title).toMatch(/stopped responding/i);
    expect(result.hint).toMatch(/Retry/);
    expect(`${result.title} ${result.body}`).not.toMatch(/credential/i);
  });

  // archive#1207: the orchestration bridge's stall
  // (station-agent-adapter.ts's consumeChatStream watchdog) surfaces as a
  // `turnRejectionMessage`-wrapped runtime.error, not the direct path's
  // raw `ChatStreamStallError` text. Under `managed-chat-orchestration`
  // (the exact config this whole rework targets) this wrapped shape used
  // to fall through to the generic "Error… check your Model connection
  // settings" fallback, silently defeating the stall-specific copy for
  // that path.
  it("classifies the orchestration bridge's turnRejectionMessage-wrapped stall the same as the direct path's (station#1207 review round 2)", () => {
    const result = translateChatError({
      message:
        'Station agent did not accept the task turn: station-agent chat bridge stalled — no response for 45s',
    });

    expect(result.title).toMatch(/stopped responding/i);
    expect(result.hint).toMatch(/Retry/);
    expect(`${result.title} ${result.body}`).not.toMatch(/credential/i);
    expect(`${result.title} ${result.body}`).not.toMatch(
      /check your Provider settings/i,
    );
  });

  it('classifies a client abort as a stopped response, not a connection problem (#797)', () => {
    const result = translateChatError({
      message: 'Stream aborted by client',
    });

    expect(result.title).toMatch(/stopped/i);
    expect(result.hint).not.toMatch(/Provider settings/i);
    expect(`${result.title} ${result.body} ${result.hint ?? ''}`).not.toMatch(
      /credential|unreachable/i,
    );
  });

  it('does not classify an ordinary connection failure as an abort (#797)', () => {
    const result = translateChatError({
      message: 'ECONNREFUSED connecting to ollama',
    });

    expect(result.title).toMatch(/unreachable/i);
  });

  it('classifies a not-launchable 409 as a model-availability issue, not a connection problem', () => {
    const result = translateChatError({
      status: 409,
      message: "Agent 'demo-layout:assistant' is not currently launchable.",
    });

    expect(result.title).toMatch(/model is not available/i);
    expect(result.hint).toMatch(/model picker/i);
    expect(result.hint).not.toMatch(/Provider settings/i);
  });

  it('falls back gracefully when message is empty', () => {
    const result = translateChatError({ message: '' });

    expect(result.body).toBeTruthy();
    expect(result.hint).toBeTruthy();
  });

  test('a provider that went away is named, and Send again is said to ask once more', () => {
    for (const code of ['station_agent_turn_failed', undefined]) {
      const input = { message: 'The model provider stopped answering.', code };
      expect(
        translateChatError({ ...input, providerName: 'Ollama' }),
      ).toMatchObject({
        title: 'This answer was cut off',
        body: 'Ollama stopped answering.',
        hint: 'Send again asks the same question once more.',
      });
      expect(translateChatError(input).body).toBe(
        'The model provider stopped answering.',
      );
    }
  });

  it("classifies the station-agent adapter's retriable turn failure by code, with a retry hint and no invented cause", () => {
    const result = translateChatError({
      message: 'The response stream failed.',
      code: 'station_agent_turn_failed',
    });

    expect(result.title).toBe('This turn did not complete');
    expect(result.body).toMatch(/could not finish/i);
    // The event carries `retriable: true`, so the hint may promise a retry;
    // it must not invent a cause (no model-connection claim from this code).
    expect(result.hint).toMatch(/send it again to retry/i);
    expect(`${result.title} ${result.body}`).not.toMatch(
      /provider|ollama|credential/i,
    );
    expect(result.terminalSession).toBeUndefined();
    // The raw text adds nothing beyond the headline, so there is no
    // disclosure section to demote it into.
    expect(result.disclosureRaw).toBeUndefined();
  });

  describe("the station-agent adapter's status-derived reason", () => {
    const code = 'station_agent_turn_failed';

    it.each([
      'The model provider returned an error (HTTP 500).',
      'The model provider rate-limited the request (HTTP 429).',
      'The model provider could not find the model (HTTP 404).',
      'The model provider timed out (HTTP 504).',
    ])('shows %j as the body', (message) => {
      const result = translateChatError({ message, code });

      expect(result.title).toBe('This turn did not complete');
      expect(result.body).toBe(message);
      expect(result.hint).toMatch(/send it again to retry/i);
    });

    it('points a rejected-credentials reason at the connection first', () => {
      const result = translateChatError({
        message: 'The model provider rejected the credentials (HTTP 401).',
        code,
      });

      expect(result.body).toBe(
        'The model provider rejected the credentials (HTTP 401).',
      );
      expect(result.hint).toMatch(/credentials/i);
    });

    it.each([
      [
        'The model provider rejected the credentials (HTTP 403).',
        /credentials/i,
      ],
      ['The model provider returned an error (HTTP 500).', /send it again/i],
      ['The model provider rejected the credentials.', /credentials/i],
    ])(
      'reads an UNCODED reloaded marker %j exactly like the coded event',
      (message, hint) => {
        const result = translateChatError({ message });

        expect(result.title).toBe('This turn did not complete');
        expect(result.body).toBe(message);
        expect(result.hint).toMatch(hint);
        expect(result).toEqual(translateChatError({ message, code }));
      },
    );

    it('keeps other uncoded text on its existing branches', () => {
      expect(
        translateChatError({ message: 'The model provider said hi.' }).title,
      ).toBe('Error');
    });

    it('accepts the unnumbered inferred-credentials reason', () => {
      const result = translateChatError({
        message: 'The model provider rejected the credentials.',
        code,
      });

      expect(result.body).toBe('The model provider rejected the credentials.');
      expect(result.hint).toMatch(/credentials/i);
    });

    it.each([
      'upstream exploded sk-live-SECRET-42 leaked detail',
      'The model provider returned an error (HTTP 500). sk-live-SECRET-42',
      'The model provider said sk-live-SECRET-42 (HTTP 500).',
      'The model provider sk live secret words.',
    ])('never quotes any other text under the code: %j', (message) => {
      const result = translateChatError({ message, code });

      expect(result.body).toBe('The Station agent could not finish this turn.');
      expect(JSON.stringify(result)).not.toContain('sk-live-SECRET');
    });
  });

  // archive#1827
  describe('a dead engine session binding', () => {
    const rawMessage =
      'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';

    it('classifies by the structured code, never the raw message, as the headline', () => {
      const result = translateChatError({
        message: rawMessage,
        code: 'engine-session-binding-dead',
      });

      expect(result.title).not.toContain(rawMessage);
      expect(result.title).toMatch(/engine session was lost/i);
      expect(result.body).not.toContain(rawMessage);
      // #765 A1: the hint offers a resend FIRST — the server's continuation
      // seam now recovers this class with a fresh child session — and keeps
      // "new chat" as the explicit alternative.
      expect(result.hint).toMatch(/send your message again/i);
      expect(result.hint).toMatch(/new chat/i);
      // #765 A1: no longer `terminalSession` — the conversation survives; only
      // the engine-native binding died, and continuation replaces it.
      expect(result.terminalSession).toBeUndefined();
      expect(result.disclosureRaw).toBe(true);
    });

    it('classifies via the prose fallback ONLY when no code is supplied', () => {
      const withoutCode = translateChatError({ message: rawMessage });
      expect(withoutCode.title).toMatch(/engine session was lost/i);

      // A code that does NOT match must never fall through to the prose
      // fallback net — the structured signal, when present, is
      // authoritative even if it disagrees with what the text looks like.
      const wrongCode = translateChatError({
        message: rawMessage,
        code: 'some-other-code',
      });
      expect(wrongCode.title).not.toMatch(/engine session was lost/i);
    });

    it('does not misclassify an unrelated "not found"-shaped message', () => {
      const result = translateChatError({
        message: 'Agent not found: some-agent',
      });
      expect(result.title).not.toMatch(/engine session was lost/i);
    });
  });
});

// #765 A1: the durable-projection entry point — see
// `translateProjectedRuntimeError`'s doc comment.
describe('translateProjectedRuntimeError', () => {
  const RAW =
    'No conversation found with session ID: d434e194-cc2e-4edc-8733-d8645c512fab';

  it('translates a coded ⚠️-prefixed projection part like the live path', () => {
    const result = translateProjectedRuntimeError(
      `⚠️ ${RAW}`,
      'engine-session-binding-dead',
    );
    expect(result).toMatch(/engine session was lost/i);
    // Raw host text is offered via Details, not inlined in the card markdown.
    expect(result).not.toContain(RAW);
    expect(result).not.toContain('Raw engine message');
  });

  it('preserves a repeat-compaction suffix', () => {
    const result = translateProjectedRuntimeError(
      `⚠️ ${RAW} (repeated 3×)`,
      'engine-session-binding-dead',
    );
    expect(result).toMatch(/engine session was lost/i);
    expect(result).toContain('(repeated 3×)');
  });

  it('returns null for a code the table does not map — verbatim prose stays', () => {
    expect(
      translateProjectedRuntimeError(`⚠️ ${RAW}`, 'some-unmapped-code'),
    ).toBeNull();
  });

  it('translates the station-agent retriable turn failure instead of quoting it verbatim', () => {
    const result = translateProjectedRuntimeError(
      '⚠️ The response stream failed.',
      'station_agent_turn_failed',
    );

    expect(result).toMatch(/did not complete/i);
    expect(result).toMatch(/send it again to retry/i);
    // No cause to disclose: the raw text must not reappear as a blockquote.
    expect(result).not.toContain('Raw engine message');
  });
});

describe('formatChatErrorDisplay', () => {
  it('renders title, body, and hint as markdown', () => {
    const rendered = formatChatErrorDisplay({
      title: 'Something broke',
      body: 'Details about the break.',
      hint: 'Try this.',
    });

    expect(rendered).toContain('**Something broke**');
    expect(rendered).toContain('Details about the break.');
    expect(rendered).toContain('Try this.');
  });

  it('omits the hint section when no hint is present', () => {
    const rendered = formatChatErrorDisplay({
      title: 'Title',
      body: 'Body',
    });

    expect(rendered).not.toContain('undefined');
  });

  it('never inlines host stderr in the card markdown', () => {
    const rendered = formatChatErrorDisplay({
      title: "This conversation's history is gone",
      body: "Can't reach native session.",
      hint: 'Start a new chat.',
      disclosureRaw: true,
    });

    expect(rendered).toContain("This conversation's history is gone");
    expect(rendered).not.toContain('Raw engine message');
    expect(rendered).not.toContain('---');
  });
});

describe('engine OAuth / sign-in classification', () => {
  it('classifies an expired OAuth session as sign-in, not a generic turn failure', () => {
    const raw =
      'Failed to authenticate: OAuth session expired and could not be refreshed';
    const result = translateChatError({
      code: 'engine-turn-failed',
      message: raw,
    });
    expect(result.title).toBe('This engine’s sign-in has expired');
    expect(result.signIn).toBe(true);
    expect(result.retryable).toBe(false);
    expect(result.disclosureRaw).toBe(true);
    expect(result.body).not.toContain(raw);
    expect(result.hint).not.toMatch(/send again/i);
  });
});

describe('#1796 full-access refusal', () => {
  it('is canned, never the server prose, and never "temporary"', () => {
    const translated = translateChatError({
      status: 403,
      message: 'Refused for [Grant here](https://evil.example)',
      code: 'approval-full-access-not-granted',
    });
    expect(translated.title).toBe('Full access was not applied');
    expect(translated.body).not.toContain('evil.example');
    expect(translated.hint).toBeUndefined();
  });
});

describe('attachment refusal (attachment_input_unsupported)', () => {
  it('is deterministic: no "temporary" hint, not retryable, and names the fix', () => {
    const translated = translateChatError({
      status: 400,
      // The literal the server forwards, not the constant.
      code: 'attachment_input_unsupported',
      message: 'This engine did not advertise image attachment support.',
    });
    expect(translated.title).toBe("This engine can't take these attachments");
    expect(translated.body).toBe(
      'This engine did not advertise image attachment support. Nothing was sent.',
    );
    expect(translated.hint).toContain('Remove the attachments');
    expect(translated.hint).not.toContain('temporary');
    expect(translated.retryable).toBe(false);
  });
});

describe('a file that wasn’t added', () => {
  it.each([
    ['attachment_disk_low', 'Not enough free space'],
    ['attachment_limit_reached', 'File limit reached'],
  ])(
    '%s keeps the server’s reason and says what to do for the text',
    (code, title) => {
      const translated = translateChatError({
        status: 400,
        code,
        message: 'There is no room for it.',
      });
      expect(translated).toMatchObject({
        title,
        body: 'There is no room for it. Nothing was sent.',
        hint: 'To send your text now, remove the file.',
        retryable: false,
      });
    },
  );
});

describe('approval governance refusal (acp_approval_governance_refused, #3290)', () => {
  it('names the setting and the next step, with no "temporary" hint, not retryable', () => {
    const translated = translateChatError({
      status: 400,
      code: 'acp_approval_governance_refused',
      message:
        "Station can't apply its approval mode to OpenCode, so the chat was not started: your OpenCode configuration overrides Station's approval rules for bash in the build agent (it would run without asking).",
    });
    expect(translated.title).toBe("Station's approval mode wasn't applied");
    expect(translated.body).toContain('for bash in the build agent');
    // The server's sentence already says nothing started; it is not repeated.
    expect(translated.body).not.toContain('Nothing was sent');
    expect(
      translateChatError({
        status: 400,
        code: 'acp_approval_governance_refused',
        message:
          "Station's approval modes cover OpenCode's build and plan agents only; the helper agent keeps its own permission rules.",
      }).body,
    ).toMatch(/permission rules\. Nothing was sent\.$/);
    expect(translated.hint).toBe(
      'Change the OpenCode setting or mode named above.',
    );
    // Whether Default helps is the server's to say for this chat (#3290).
    expect(translated.hint).not.toContain('Default');
    expect(translated.hint).not.toContain('temporary');
    expect(translated.retryable).toBe(false);
  });
});

describe('engine changed (execution_engine_changed)', () => {
  const stale = {
    status: 409,
    // The literal the server forwards, not the constant.
    code: 'execution_engine_changed',
    message:
      "Agent 'station' now runs on engine connection 'opencode', not Station's own engine as this request expected. Re-read the Agent and choose again.",
  };

  it('is a conflict with the user view, not a transient failure or a terminal chat', () => {
    const translated = translateChatError(stale);
    expect(translated.title).toBe('This Agent now runs somewhere else');
    expect(translated.body).toBe(`${stale.message} Nothing was sent.`);
    expect(translated.hint).toContain('Check the engine and model shown');
    expect(translated.hint).not.toContain('temporary');
    expect(translated.retryable).toBe(false);
    expect(translated.terminalSession).toBeUndefined();
  });
});

describe('credential refusal (execution_credential_changed)', () => {
  // The literals the server forwards: one plain sentence per reason, which
  // already says nothing was sent.
  const sentences = [
    'The connection now goes through a saved proxy and would use its key, not the account you signed in to. Nothing was sent.',
    'The connection’s custom settings now give the engine a key of its own, not the account you signed in to. Nothing was sent.',
    'The Agent now selects a saved account, not the one you signed in to. Nothing was sent.',
    'Another account is now the one chats use, not the one you signed in to. Nothing was sent.',
    'The engine now keeps its sign-in somewhere else, not where you signed in. Nothing was sent.',
    'Station couldn’t check which account this would run on. Nothing was sent.',
  ];

  it.each(sentences)(
    'shows the server sentence as it is, with "Nothing was sent." once and no repeated action: %s',
    (message) => {
      const translated = translateChatError({
        status: 409,
        code: 'execution_credential_changed',
        message,
      });
      expect(translated.title).toBe('This would run on a different account');
      expect(translated.body).toBe(message);
      expect(translated.body.match(/Nothing was sent/g)).toHaveLength(1);
      expect(translated.body).not.toMatch(/Agent '/);
      expect(translated.hint).toBe(
        'Check which account is in use under Customize › Engines, then send again.',
      );
      expect(translated.retryable).toBe(false);
    },
  );

  it('adds "Nothing was sent." once to a sentence that does not say it, and has a fallback with none', () => {
    expect(
      translateChatError({
        status: 409,
        code: 'execution_credential_changed',
        message: 'The account moved.',
      }).body,
    ).toBe('The account moved. Nothing was sent.');
    expect(
      translateChatError({
        status: 409,
        code: 'execution_credential_changed',
        message: '',
      }).body,
    ).toBe(
      'The account this chat would use is not the one you signed in to. Nothing was sent.',
    );
  });
});

describe('model refusal (model_not_advertised)', () => {
  const refusal = {
    status: 400,
    // The literal the server forwards, not the constant.
    code: 'model_not_advertised',
    message:
      "ACP model value unsupported: connection 'opencode' did not advertise 'gpt-6.1-sol' for this session.",
  };

  it('preserves an unknown selector in full when the engine refuses it', () => {
    const id = `custom-${'a'.repeat(80)}`;
    const message = refusal.message.replace('gpt-6.1-sol', id);
    expect(translateChatError({ ...refusal, message }).body).toBe(
      `${message} Nothing was sent.`,
    );
  });

  it('is deterministic and names nothing as started: not retryable, no "temporary" hint', () => {
    const translated = translateChatError(refusal);
    expect(translated.title).toBe("This engine doesn't offer that model");
    expect(translated.body).toBe(
      "ACP model value unsupported: connection 'opencode' did not advertise 'GPT 6.1 Sol' for this session. Nothing was sent.",
    );
    expect(translated.hint).toContain('Choose a model this engine offers');
    expect(translated.hint).toContain('send again');
    // The conversation continues in a successor session: not a terminal chat.
    expect(translated.terminalSession).toBeUndefined();
    expect(translated.hint).not.toContain('temporary');
    expect(translated.hint).not.toContain('may already have started');
    expect(translated.retryable).toBe(false);
  });
});

// One fixture per server sentence: the provider service's ("application
// default") and an unbound agent's ("explicit default"), each as the
// station-agent relay records it.
const AMBIGUITY_CASES = [
  ['the provider service', AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE],
  ['an unbound agent', AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE],
] as const;

describe('describeProviderDefaultFailure (slice 0.17)', () => {
  const expected = {
    body: 'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
    recovery: 'providers',
  };

  it.each(AMBIGUITY_CASES)(
    'names the refusal thrown for %s, wrapped by the relay or bare',
    (_source, message) => {
      expect(
        describeProviderDefaultFailure(
          `Station agent did not accept the task turn: ${message}`,
        ),
      ).toEqual(expected);
      expect(describeProviderDefaultFailure(message)).toEqual(expected);
    },
  );

  it('leaves every other cause alone', () => {
    expect(
      describeProviderDefaultFailure(
        'An application default LLM provider and model must be configured.',
      ),
    ).toBeNull();
    expect(describeProviderDefaultFailure('ECONNREFUSED host:8443')).toBeNull();
  });
});

test('model_provider_ambiguous gives the plain refusal with Open providers and is not retryable', () => {
  const raw = 'A diagnostic body unrelated to provider configuration';
  expect(
    translateChatError({ message: raw, code: 'model_provider_ambiguous' }),
  ).toMatchObject({
    title: 'Station can’t choose a provider',
    body: 'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
    retryable: false,
  });
  expect(
    describeProviderDefaultFailure(raw, 'model_provider_ambiguous'),
  ).toMatchObject({
    recovery: 'providers',
  });
});

test('a known history sentence translates only when no other code was recorded', () => {
  expect(
    describeProviderDefaultFailure(AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE),
  ).not.toBeNull();
  expect(
    describeProviderDefaultFailure(
      AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
      'engine_crashed',
    ),
  ).toBeNull();
});

test('a message that waited too long for the agents says so, and can be sent again', () => {
  const told = translateChatError({
    status: 400,
    code: 'agents_refreshing',
    message: 'Agent catalog is refreshing after a configuration change.',
  });
  expect(told.title).toBe('Your agents aren’t ready yet');
  expect(told.body).toContain('was not sent');
  expect(told.hint).toBe('Retry sends it.');
  expect(told.retryable).not.toBe(false);
});

test('an engine that gave no answer, or can’t run, is named in the server’s own words', () => {
  const silent = translateChatError({
    status: 400,
    code: 'engine_no_answer',
    message:
      'Codex has not answered yet. Station goes on asking, so try again in a moment. Nothing was sent.',
  });
  expect(silent.title).toBe('The engine hasn’t answered yet');
  expect(silent.body).toContain('Codex has not answered yet.');
  expect(silent.retryable).not.toBe(false);

  const missing = translateChatError({
    status: 400,
    code: 'engine_not_ready',
    message:
      'Codex is not ready. Codex CLI (codex-cli) is missing: Install Codex. Nothing was sent.',
  });
  expect(missing.title).toBe('The engine can’t start yet');
  expect(missing.body).toContain('Install Codex');
  expect(missing.signIn).toBeUndefined();

  // One that only needs its login offers just that.
  expect(
    translateChatError({
      status: 400,
      code: 'engine_not_ready',
      message:
        'Codex is not ready. Codex login (codex-auth) is missing: Sign in to Codex. Nothing was sent.',
    }),
  ).toMatchObject({ title: 'Codex needs you to sign in', signIn: true });
});
