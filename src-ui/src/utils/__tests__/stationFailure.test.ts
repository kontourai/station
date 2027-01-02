import {
  CHAT_OWNER_UNREADABLE_CODE,
  CHAT_OWNER_UNREADABLE_MESSAGE,
  OWNER_ANSWERS_FIRST_MESSAGE,
} from '@kontourai/station-contracts/orchestration';
import {
  EngineStillStartingError,
  TerminalHistoryUnsupportedError,
  TerminalSessionError,
} from '@kontourai/station-sdk';
import { ChatHttpError, StationHttpError } from '@kontourai/station-sdk/client';
import { describe, expect, it } from 'vitest';
import type { StationConnection } from '../../connections/station-connection';
import { StationUiError } from '../StationUiError';
import {
  describeFailedAction,
  describeStationFailure,
  describeWriteFailure,
  saidByStation,
} from '../stationFailure';

const connection = (
  routeKind: StationConnection['routeKind'],
  current = true,
) => ({
  stationName: 'Receiver',
  environmentId: 'receiver',
  routeKind,
  isCurrent: () => current,
});
const refusal = (remoteStatus: 401 | 403 | 409, overrides = {}) =>
  new ChatHttpError(
    new StationHttpError(424, 'insufficient_scope secret_machine_code', {
      code: 'peer_chat_target_refused',
      details: {
        version: 1,
        failureAuthority: 'target',
        environmentId: 'receiver',
        remoteStatus,
        disposition: 'refused-before-dispatch',
        mutationKey: 'original',
        ...(remoteStatus === 409 ? { refusalCode: 'inbox_stale_head' } : {}),
        ...overrides,
      },
    }),
    true,
  );

describe('Station authority failure translation', () => {
  it('keeps curated application copy without accepting lookalike diagnostic fields', () => {
    const local = new StationUiError(
      'Choose another folder before continuing.',
    );
    local.message = 'raw_machine_code';
    const result = describeStationFailure(local);
    expect(result.body).toBe('Choose another folder before continuing.');
    expect(result.delivery).toBe('uncertain');
    const forged = Object.assign(new Error('raw_machine_code'), {
      userMessage: 'raw_machine_code',
    });
    expect(describeStationFailure(forged).body).not.toContain(
      'raw_machine_code',
    );
  });
  it('asks to check the newer tool server settings without repeating diagnostics', () => {
    const refusal = new StationHttpError(409, 'raw diagnostic', {
      code: 'tool-server-changed',
    });
    expect(describeStationFailure(refusal)).toMatchObject({
      title: 'Not saved',
      body: 'This tool server was changed elsewhere. Nothing was saved.',
      retryable: false,
      recovery: 'check',
    });
  });
  it('says a settings change was not saved when the file was edited meanwhile', () => {
    // The shape `updateAppConfig` throws for a refused settings save.
    const refusal = Object.assign(new Error('raw_machine_text'), {
      code: 'settings_file_changed',
    });
    expect(describeStationFailure(refusal)).toMatchObject({
      title: 'Not saved',
      body: 'The settings file changed while Station was saving, so this change was not saved. Try again.',
      retryable: true,
      recovery: 'retry',
    });
  });
  it('says why an engine that was saved did not connect, from the probe reason and never its text', () => {
    const failed = (lastError: Record<string, unknown>) =>
      Object.assign(new Error('raw_machine_code'), {
        name: 'EngineDidNotConnectError',
        engineName: 'Kiro CLI',
        lastError,
      });
    const spawn = describeStationFailure(
      failed({ phase: 'spawn', message: 'spawn kiro ENOENT /home/raw_path' }),
    );
    expect(spawn.body).toBe(
      "Station couldn't start Kiro CLI. Check that it's installed on the computer Station runs on.",
    );
    expect(spawn.body).not.toContain('raw_path');
    // The computer is named by its own name wherever the caller knows it.
    expect(
      describeStationFailure(
        failed({ phase: 'spawn', message: 'spawn kiro ENOENT' }),
        undefined,
        undefined,
        'Studio Mac',
      ).body,
    ).toBe(
      "Station couldn't start Kiro CLI. Check that it's installed on Studio Mac.",
    );
    expect(
      describeStationFailure(
        failed({ phase: 'initialize', message: 'exited with code 1' }),
      ).body,
    ).toBe(
      "Station couldn't connect to Kiro CLI. Open it in Customize › Engines to see why.",
    );
    expect(
      describeStationFailure(
        failed({
          phase: 'spawn',
          message: 'x',
          code: 'managed-runtime-not-installed',
        }),
      ).body,
    ).toContain("isn't installed yet");
    // A shape it cannot read is not trusted: the generic line stands.
    expect(
      describeStationFailure(
        Object.assign(new Error('raw'), { name: 'EngineDidNotConnectError' }),
      ).body,
    ).toBe('Try again in a moment.');
  });
  it('reconstructs typed engine-start and unsupported-history guidance without the diagnostic message', () => {
    const starting = new EngineStillStartingError('Kiro CLI');
    starting.message = 'raw_machine_code';
    expect(describeStationFailure(starting).body).toContain(
      'Kiro CLI is still starting for the first time.',
    );
    const unsupported = new TerminalHistoryUnsupportedError();
    unsupported.message = 'raw_machine_code';
    expect(describeStationFailure(unsupported).body).toBe(
      'This Station does not report terminal history.',
    );
    expect(describeStationFailure(unsupported).delivery).toBe('uncertain');
  });
  it.each([
    'This Station cannot be forgotten here.',
    "This app's own Station cannot be forgotten.",
    'Learning review is unsupported on this host. Enable its Feature Preview or update this Station.',
  ])('retains exact safe local guidance: %s', (copy) => {
    const failure = describeStationFailure(new Error(copy));
    expect(failure.body).toBe(copy);
    expect(failure.retryable).toBe(false);
    expect(failure.delivery).toBe('uncertain');
    expect(
      describeStationFailure(new Error(`${copy} raw_machine_code`)).body,
    ).not.toContain('raw_machine_code');
  });
  it.each([
    ['raw-egress-unavailable', 'direct Station connection'],
    ['credential-unavailable', 'Reconnect to this Station'],
    ['unsupported-host', 'Update the host'],
    ['refused', 'Terminal access was refused.'],
  ] as const)('keeps safe terminal guidance for %s', (code, copy) => {
    const result = describeStationFailure(
      new TerminalSessionError(code, 'raw_credential_machine_diagnostic'),
    );
    expect(result.body).toContain(copy);
    expect(result.body).not.toContain('raw_credential_machine_diagnostic');
    expect(result.delivery).toBe('uncertain');
  });
  it('a standalone notice names what failed, with the cause only when Station gave one', () => {
    // Station named no cause: the outcome alone, never the bare retry line
    // a toast used to show with nothing said to have failed.
    expect(
      describeFailedAction(
        "Couldn't add Station tools.",
        describeStationFailure(new Error('raw')),
      ),
    ).toBe("Couldn't add Station tools.");
    // A cause Station can say follows the outcome.
    expect(
      describeFailedAction(
        'Message not sent.',
        describeStationFailure(new StationUiError('Choose a Project first.')),
      ),
    ).toBe('Message not sent. Choose a Project first.');
    expect(
      describeFailedAction(
        "Couldn't open this chat.",
        describeStationFailure(new TypeError('Failed to fetch')),
      ),
    ).toBe(
      "Couldn't open this chat. Could not reach Station. Check the connection, then try again.",
    );
  });
  it('does not mistake a credential-management read failure for model authentication', () => {
    expect(
      describeStationFailure(new Error('credential recovery unavailable')).body,
    ).toBe('Try again in a moment.');
  });
  it('keeps approval recovery uncertain and blocks blind retry', () => {
    expect(
      describeStationFailure(
        Object.assign(new Error('raw approval diagnostic'), {
          code: 'approval_delivery_unconfirmed',
        }),
      ),
    ).toMatchObject({
      delivery: 'uncertain',
      recovery: 'check',
      retryable: false,
    });
  });

  it('says the disk is full, and what to do about it', () => {
    expect(
      describeStationFailure(
        new StationHttpError(507, 'raw diagnostic', { code: 'storage_full' }),
      ),
    ).toMatchObject({
      title: 'Not saved',
      body: "Station couldn't save: the disk is full. Free some space, then try again.",
      retryable: true,
    });
  });

  it.each(['host', 'direct'] as const)(
    'translates %s authentication and authorization without provider repair guesses',
    (route) => {
      for (const status of [401, 403]) {
        const result = describeStationFailure(
          new ChatHttpError(status, 'insufficient_scope'),
          connection(route),
        );
        expect(result).toMatchObject({
          authority: 'target',
          delivery: 'refused',
          retryable: false,
        });
        expect(result.body).toContain('Receiver');
        expect(JSON.stringify(result)).not.toMatch(
          /insufficient_scope|could not confirm|Provider/,
        );
      }
    },
  );
  it.each([401, 403])(
    'keeps source %i separate from receiver credentials',
    (status) => {
      const result = describeStationFailure(
        new ChatHttpError(status, 'insufficient_scope'),
        connection('relay'),
      );
      expect(result).toMatchObject({
        authority: 'source',
        delivery: 'refused',
      });
      expect(result.body).toMatch(/source Station/);
    },
  );
  it('names what a refused (403) request was doing: a message, a read or a named change', () => {
    const refused = new ChatHttpError(403, 'insufficient_scope');
    const direct = connection('direct');
    const relay = connection('relay');
    // A chat send keeps its sentence.
    expect(describeStationFailure(refused, direct).body).toBe(
      "Receiver didn't accept this message.",
    );
    expect(
      describeStationFailure(refused, direct, undefined, undefined, {
        kind: 'read',
      }).body,
    ).toBe('Receiver refused this device access.');
    expect(
      describeStationFailure(refused, relay, undefined, undefined, {
        kind: 'read',
      }).body,
    ).toBe('The source Station refused this device access.');
    expect(
      describeStationFailure(refused, direct, undefined, undefined, {
        kind: 'write',
        refusal: 'create the board',
      }).body,
    ).toBe('Receiver refused to create the board.');
    expect(
      describeStationFailure(refused, undefined, undefined, undefined, {
        kind: 'write',
      }).body,
    ).toBe('Station refused this change.');
    expect(describeWriteFailure(refused, 'stop the task')).toBe(
      'Station refused to stop the task.',
    );
    // A 401 still asks to reconnect, whatever the request was.
    expect(
      describeStationFailure(
        new ChatHttpError(401, 'insufficient_scope'),
        direct,
        undefined,
        undefined,
        { kind: 'write', refusal: 'create the board' },
      ).body,
    ).toBe('Reconnect to Receiver.');
  });
  it.each([401, 403, 409] as const)(
    'accepts a bound source-authored target %i observation',
    (status) => {
      const result = describeStationFailure(
        refusal(status),
        connection('relay'),
        'original',
      );
      expect(result).toMatchObject({
        authority: 'target',
        delivery: 'refused',
      });
      expect(JSON.stringify(result)).not.toMatch(
        /insufficient_scope|secret_machine|could not confirm/,
      );
    },
  );
  it.each([
    { environmentId: 'other' },
    { mutationKey: 'another' },
    { disposition: 'unknown' },
    { version: 2 },
    { remoteStatus: 500 },
  ])('rejects an unbound or malformed target observation: %j', (overrides) => {
    expect(
      describeStationFailure(
        refusal(403, overrides),
        connection('relay'),
        'original',
      ).delivery,
    ).toBe('uncertain');
  });
  it('does not turn raw relayed 403 or an unmarked 424 into delivery evidence', () => {
    expect(
      describeStationFailure(
        new ChatHttpError(403, 'insufficient_scope', undefined, false),
        connection('relay'),
      ).delivery,
    ).toBe('uncertain');
    const unmarked = new ChatHttpError(
      new StationHttpError(424, 'peer_chat_target_refused', {
        code: 'peer_chat_target_refused',
        details: refusal(403).details,
      }),
      false,
    );
    expect(
      describeStationFailure(unmarked, connection('relay'), 'original')
        .delivery,
    ).toBe('uncertain');
  });
  it('fences a retired connection', () => {
    expect(
      describeStationFailure(
        refusal(403),
        connection('relay', false),
        'original',
      ).delivery,
    ).toBe('uncertain');
  });
  it.each([
    new TypeError('Failed to fetch'),
    new Error('ECONNRESET internal socket'),
    new SyntaxError('Unexpected token <'),
    new Error('arbitrary_machine_code'),
    'arbitrary_machine_code',
  ])('never treats missing or malformed responses as refusal', (error) => {
    const result = describeStationFailure(error, connection('direct'));
    expect(result.delivery).toBe('uncertain');
    expect(result.recovery).toBe('check');
    expect(result.body).not.toMatch(
      /arbitrary_machine_code|ECONNRESET|Unexpected token|local model/i,
    );
  });
  it("says Station's own sentence for a chat with a part of somebody else's, and offers no second try", () => {
    const said = describeStationFailure(
      new ChatHttpError(
        400,
        'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.',
        'chat-part-somebody-elses',
      ),
      connection('direct'),
    );
    expect(said).toMatchObject({
      title: 'Not sent',
      body: 'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.',
      retryable: false,
      delivery: 'refused',
    });
    // Any other refusal without words of its own keeps the general line.
    expect(
      describeStationFailure(
        new ChatHttpError(400, 'Something', 'another-code'),
        connection('direct'),
      ).body,
    ).toBe('Try again in a moment.');
  });
  it('composes typed approval repair and terminal workspace policy', () => {
    const approval = describeStationFailure(
      new ChatHttpError(
        403,
        'raw_machine_code',
        'approval-full-access-not-granted',
      ),
      connection('direct'),
    );
    expect(approval.body).toMatch(/operator/);
    expect(approval.delivery).toBe('refused');
    const terminal = describeStationFailure(
      new ChatHttpError(
        409,
        'The saved workspace was removed.',
        'continuation_workspace_worktree_gone',
      ),
      connection('direct'),
    );
    expect(terminal.terminalSession).toBe(true);
    expect(terminal.hint).toBe('Start a new chat.');
  });
  it.each([
    ['turn_start_held', /If the agent has stopped, send again/],
    [
      'turn_start_held_until_restart',
      /To send now, restart Station \(quit and reopen the app/,
    ],
    ['turn_start_busy', /Send again once it has finished/],
    [
      'conversation_predecessor_engine_live',
      /Send again in a moment\. If this keeps happening, restart Station/,
    ],
  ])('%s says what clears it, never "try again in a moment"', (code, hint) => {
    const held = describeStationFailure(
      new ChatHttpError(
        400,
        'Session already has a turn start in progress: chat:session:1.',
        code,
      ),
      connection('direct'),
    );
    expect(held).toMatchObject({ delivery: 'refused', retryable: false });
    expect(held.hint).toMatch(hint);
    expect(`${held.body} ${held.hint}`).not.toMatch(
      /try again in a moment|chat:session/i,
    );
    if (code !== 'turn_start_held')
      expect(held.hint).not.toMatch(/send again: the earlier turn/);
  });
});

it.each([
  ['owner_answers_first', OWNER_ANSWERS_FIRST_MESSAGE],
  [
    'engine_owner_only',
    "This agent works on the owner's computer and can't be used by others yet.",
  ],
  [
    'access_ended',
    "Won't continue: the access of the device, sign-in or Station this is for has ended.",
  ],
])('says Station’s own sentence for %s, with no Retry', (code, message) => {
  const error = new ChatHttpError(
    new StationHttpError(400, message, { code }),
    true,
  );
  expect(saidByStation(error)).toBe(message);
  expect(describeStationFailure(error)).toMatchObject({
    title: 'Not sent',
    body: message,
    retryable: false,
    delivery: 'refused',
  });
});

it('says in Station’s own words that it can’t read whose chat it is, and in which file', () => {
  const sentence = `${CHAT_OWNER_UNREADABLE_MESSAGE} The file: agents/writer/memory/conversations/one.json`;
  // `POST /chat` answers with 409, a start through orchestration with 400.
  for (const status of [400, 409]) {
    const answer = new StationHttpError(status, `Not sent. ${sentence}`, {
      code: CHAT_OWNER_UNREADABLE_CODE,
    });
    expect(
      describeStationFailure(new ChatHttpError(answer, true)),
    ).toMatchObject({
      title: 'Not sent',
      body: sentence,
      retryable: false,
      delivery: 'refused',
    });
    // The same words from anybody else aren't quoted.
    for (const unproven of [answer, new ChatHttpError(answer, false)])
      expect(describeStationFailure(unproven).body).not.toContain('one.json');
  }
});
