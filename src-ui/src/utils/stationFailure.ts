import {
  SETTINGS_FILE_CHANGED_CODE,
  SETTINGS_FILE_CHANGED_MESSAGE,
} from '@kontourai/station-contracts/config';
import { MODEL_PROVIDER_AMBIGUOUS_CODE } from '@kontourai/station-contracts/model-provider-ambiguous';
import {
  CHAT_OWNER_UNREADABLE_CODE,
  OWNER_ANSWERS_FIRST_CODE,
  SOMEBODY_ELSES_PART_CODE,
} from '@kontourai/station-contracts/orchestration';
import { parsePeerChatTargetRefusal } from '@kontourai/station-contracts/peer-chat';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import {
  TOOL_SERVER_CHANGED_CODE,
  TOOL_SERVER_CHANGED_MESSAGE,
} from '@kontourai/station-contracts/tool';
import { envelopeReasons } from '@kontourai/station-sdk/client';
import { hostLabel } from '../components/host-action/host-action-copy';
import type { StationConnection } from '../connections/station-connection';
import {
  type ChatErrorTranslation,
  translateChatError,
} from './chatErrorTranslation';
import { StationUiError } from './StationUiError';
import { isStationTransportFailure } from './stationTransportFailure';

export const STATION_FAILURE_UNREADABLE =
  'Station sent a response this app could not read.';
export const STATION_FAILURE_UNREACHABLE =
  'Could not reach Station. Check the connection, then try again.';

export const READ_FAILURE_FALLBACK = 'Try again in a moment.';

const TERMINAL_RECOVERY_COPY = new Map([
  [
    'raw-egress-unavailable',
    'Terminals need a direct Station connection. Select a direct connection and try again.',
  ],
  ['credential-unavailable', 'Reconnect to this Station to use this terminal.'],
  [
    'unsupported-host',
    'This host does not support terminal sessions. Update the host to use this feature.',
  ],
  ['refused', 'Terminal access was refused.'],
]);

export interface StationFailure extends ChatErrorTranslation {
  /** Station had nothing to say about the cause: `body` is the generic retry line. */
  unexplained?: boolean;
  authority: 'source' | 'target' | 'unknown';
  delivery: 'refused' | 'uncertain';
  recovery: 'reconnect' | 'check' | 'retry';
}

/**
 * What the failed request was trying to do, so a refusal (403) can say so.
 * A chat send leaves it out and keeps "didn't accept this message"; a read
 * says the Station refused this device access; a write names what was
 * refused ("refused to create the board") or, without a phrase, the change.
 */
type StationFailureAction =
  | { kind: 'read' }
  | { kind: 'write'; refusal?: string };

/**
 * Station's own sentence when a part of the chat is somebody else's: nothing
 * was done, and the same request is refused again.
 */
export function somebodyElsesPart(error: unknown): string | undefined {
  return error instanceof Error &&
    'code' in error &&
    error.code === SOMEBODY_ELSES_PART_CODE
    ? error.message
    : undefined;
}

const WHO_MAY_GO_ON = new Set<unknown>([
  OWNER_ANSWERS_FIRST_CODE,
  'engine_owner_only',
  'access_ended',
]);

/**
 * Station's own sentence when a message goes no further because of who it is
 * for or from. Nothing was sent, and sending it again changes nothing by
 * itself, so no Retry stands beside it.
 */
export function saidByStation(error: unknown): string | undefined {
  return error instanceof Error &&
    'code' in error &&
    WHO_MAY_GO_ON.has(error.code) &&
    error.message
    ? error.message
    : somebodyElsesPart(error);
}

/** Error text and codes are diagnostics; only verified outcomes prove refusal. */
export function describeStationFailure(
  error: unknown,
  connection?: Pick<
    StationConnection,
    'stationName' | 'environmentId' | 'routeKind' | 'isCurrent'
  >,
  mutationKey?: string,
  /** The computer an engine runs on, for the sentences that name it. */
  hostName = hostLabel(undefined),
  action?: StationFailureAction,
): StationFailure {
  const value = error instanceof Error ? error : undefined;
  const status =
    value && 'status' in value && typeof value.status === 'number'
      ? value.status
      : undefined;
  const code =
    value && 'code' in value && typeof value.code === 'string'
      ? value.code
      : undefined;
  const details = value && 'details' in value ? value.details : undefined;
  const stationsOwn =
    value && 'stationEnvelope' in value && value.stationEnvelope === true;
  const verified = stationsOwn && (!connection || connection.isCurrent());
  const target =
    connection?.routeKind === 'relay' && verified && status === 424
      ? parsePeerChatTargetRefusal(
          { success: false, code, details },
          { environmentId: connection.environmentId, mutationKey },
        )
      : null;
  const remoteStatus = target?.remoteStatus ?? status;
  const refused = Boolean(
    verified &&
      code !== MODEL_PROVIDER_AMBIGUOUS_CODE &&
      (target ||
        (status !== undefined &&
          status >= 400 &&
          status < 500 &&
          (connection?.routeKind !== 'relay' ||
            status === 401 ||
            status === 403))),
  );
  const authority = target
    ? 'target'
    : connection?.routeKind === 'relay'
      ? 'source'
      : connection
        ? 'target'
        : 'unknown';
  const station = connection?.stationName ?? 'Station';
  const message = value?.message ?? (typeof error === 'string' ? error : '');
  const localCopy = [
    'Attachments must complete supervised staging before Send.',
    'Choose the file again before sending this attachment.',
    'This Station cannot be forgotten here.',
    "This app's own Station cannot be forgotten.",
    'Learning review is unsupported on this host. Enable its Feature Preview or update this Station.',
    'Another sign-in is starting. Try again shortly.',
  ].find((copy) => copy === message);
  const startingEngine =
    value?.name === 'EngineStillStartingError' &&
    'engineName' in value &&
    typeof value.engineName === 'string'
      ? value.engineName
      : undefined;
  const notConnected = engineNotConnectedReason(value, hostName);
  const applicationCopy =
    value instanceof StationUiError
      ? value.userMessage
      : notConnected
        ? notConnected
        : startingEngine
          ? `${startingEngine} is still starting for the first time. If it connects while Station is running, its Agent is added then; otherwise add it again later.`
          : value?.name === 'TerminalHistoryUnsupportedError'
            ? 'This Station does not report terminal history.'
            : localCopy;
  // TerminalSessionError carries terminal transport codes, not model errors.
  // Use fixed recovery copy; even a typed error's message may be diagnostic.
  const terminalCopy =
    value?.name === 'TerminalSessionError' && code
      ? TERMINAL_RECOVERY_COPY.get(code)
      : undefined;
  const domain = terminalCopy
    ? { title: 'Terminal unavailable', body: terminalCopy, retryable: false }
    : code
      ? translateChatError({ code, message })
      : undefined;
  if (code === TOOL_SERVER_CHANGED_CODE)
    return {
      title: 'Not saved',
      body: TOOL_SERVER_CHANGED_MESSAGE,
      retryable: false,
      authority,
      delivery: refused ? 'refused' : 'uncertain',
      recovery: 'check',
    };
  if (code === SETTINGS_FILE_CHANGED_CODE)
    return {
      title: 'Not saved',
      body: SETTINGS_FILE_CHANGED_MESSAGE,
      retryable: true,
      authority,
      delivery: refused ? 'refused' : 'uncertain',
      recovery: 'retry',
    };
  // Station's own sentence. It names the file, and only the Station's owner is
  // answered with it (`chatOwnerUnreadable`).
  const elses =
    stationsOwn && code === CHAT_OWNER_UNREADABLE_CODE
      ? message.replace('Not sent. ', '')
      : saidByStation(error);
  if (elses)
    return {
      title: 'Not sent',
      body: elses,
      retryable: false,
      authority,
      delivery: refused ? 'refused' : 'uncertain',
      recovery: 'check',
    };
  if (code === 'storage_full')
    return {
      title: 'Not saved',
      body: "Station couldn't save: the disk is full. Free some space, then try again.",
      retryable: true,
      authority,
      delivery: 'uncertain',
      recovery: 'retry',
    };
  if (code === 'approval_delivery_unconfirmed')
    return {
      title: 'Decision not confirmed',
      body: 'Check this request before trying again.',
      retryable: false,
      authority,
      delivery: 'uncertain',
      recovery: 'check',
    };
  if (
    (remoteStatus === 401 || remoteStatus === 403) &&
    !applicationCopy &&
    (!domain || domain.title === 'Error')
  ) {
    const refuser =
      target || connection?.routeKind !== 'relay'
        ? station
        : 'The source Station';
    const body =
      remoteStatus === 401
        ? `Reconnect to ${target || connection?.routeKind !== 'relay' ? station : 'the source Station'}.`
        : `${refuser} ${refusalPredicate(action)}`;
    return {
      title: refused ? 'Not sent' : 'Access unavailable',
      body,
      disclosureRaw: true,
      retryable: false,
      authority,
      delivery:
        verified &&
        (connection?.routeKind !== 'relay' ||
          target ||
          status === 401 ||
          status === 403)
          ? 'refused'
          : 'uncertain',
      recovery: 'reconnect',
    };
  }
  if (
    value instanceof SyntaxError ||
    (value instanceof DOMException && value.name === 'SyntaxError')
  )
    return {
      title: 'Response unavailable',
      body: STATION_FAILURE_UNREADABLE,
      authority,
      delivery: 'uncertain',
      recovery: 'check',
    };
  if (value && isStationTransportFailure(value))
    return {
      title: 'Connection unavailable',
      body: STATION_FAILURE_UNREACHABLE,
      authority,
      delivery: 'uncertain',
      recovery: 'check',
    };
  const translated =
    domain ??
    translateChatError({
      // Only legacy chat responses use prose-based provider classification.
      // A settings/read diagnostic mentioning credentials is not model evidence.
      message: value && 'stationEnvelope' in value ? message : '',
    });
  const reasons = envelopeReasons(details);
  const safe = applicationCopy
    ? { title: 'Request not ready', body: applicationCopy, retryable: false }
    : connection?.routeKind !== 'relay' && status === 400 && reasons.length > 0
      ? { title: 'Not sent', body: reasons.join(' '), retryable: false }
      : translated.title === 'Error'
        ? {
            title: 'Request failed',
            body: READ_FAILURE_FALLBACK,
            disclosureRaw: true,
            unexplained: true,
          }
        : translated;
  return {
    ...safe,
    authority,
    delivery: refused ? 'refused' : 'uncertain',
    recovery: refused ? 'retry' : 'check',
  };
}

function refusalPredicate(action: StationFailureAction | undefined): string {
  if (action?.kind === 'read') return 'refused this device access.';
  if (action?.kind === 'write')
    return action.refusal
      ? `refused to ${action.refusal}.`
      : 'refused this change.';
  return "didn't accept this message.";
}

/** The connection an add saved but could not use until the person signs in. */
export function connectionAwaitingSignIn(error: unknown): string | undefined {
  const { name, connectionId, lastError } = (error ?? {}) as Record<
    string,
    unknown
  >;
  return name === 'EngineDidNotConnectError' &&
    typeof connectionId === 'string' &&
    (lastError as { code?: unknown } | undefined)?.code ===
      ENGINE_SIGN_IN_REQUIRED_CODE
    ? connectionId
    : undefined;
}

/**
 * An engine that was saved but did not connect, from the probe's own
 * recorded reason (the SDK's `EngineDidNotConnectError`, read by name). Only
 * what the probe can name is said; its free text is never shown.
 */
function engineNotConnectedReason(
  value: Error | undefined,
  hostName: string,
): string | undefined {
  if (value?.name !== 'EngineDidNotConnectError') return undefined;
  const { engineName, lastError } = value as Error & Record<string, unknown>;
  if (
    typeof engineName !== 'string' ||
    typeof lastError !== 'object' ||
    lastError === null
  )
    return undefined;
  const { code, phase, message } = lastError as Record<string, unknown>;
  if (typeof message !== 'string') return undefined;
  if (
    code === 'managed-runtime-not-installed' ||
    code === 'engine-update-required'
  )
    return describeEngineProbeFailure(
      { message, phase: String(phase), code },
      engineName,
    );
  if (code === ENGINE_SIGN_IN_REQUIRED_CODE)
    return `${engineName} needs you to sign in first.`;
  // A command that never launched failed at spawn: Station knows that much.
  if (phase === 'spawn')
    return `Station couldn't start ${engineName}. Check that it's installed on ${hostName}.`;
  return `Station couldn't connect to ${engineName}. Open it in Customize › Engines to see why.`;
}

/**
 * Why adding or enabling an engine failed: the cause when Station has one, and
 * where to look when it does not. A bare "try again" would send the person
 * round a loop that cannot end.
 */
export function describeEngineSetupFailure(
  error: unknown,
  hostName?: string,
): string {
  const failure = describeStationFailure(error, undefined, undefined, hostName);
  return failure.unexplained
    ? 'Open it in Customize › Engines to see what it needs.'
    : failure.body;
}

/**
 * Why a saved engine has not connected, from its last probe. A failure the
 * probe could name (`code`) is said in Station's words; any other probe text
 * is not shown, and the reason reads as the request-failure fallback.
 */
export function describeEngineProbeFailure(
  lastError: { message: string; phase: string; code?: string },
  engineName: string,
): string {
  if (lastError.code === 'managed-runtime-not-installed')
    return `${engineName} isn't installed yet. Install it from its sign-in panel.`;
  if (lastError.code === ENGINE_SIGN_IN_REQUIRED_CODE)
    return `${engineName} needs you to sign in first.`;
  // Station composes this text itself from the engine's built-in entry and
  // the version it read, so it is shown as is.
  if (lastError.code === 'engine-update-required') return lastError.message;
  return describeStationFailure(lastError).body;
}

/**
 * What Station can say about a failed read, or `undefined` when it named no
 * cause. A failed read says "Couldn't load {thing}" and offers Retry; a generic
 * "try again" line under it only repeats the button, so a surface that can
 * leave the line out passes this as its description.
 */
export function describeReadFailureDetail(
  error: unknown,
  connection?: StationConnection,
): string | undefined {
  const failure = describeStationFailure(
    error,
    connection,
    undefined,
    undefined,
    READ,
  );
  return failure.unexplained ? undefined : failure.body;
}

/**
 * One line for a notice that stands alone, such as a toast: what did not
 * happen, then what Station said about why. A failure's `body` alone is only
 * the cause or the recovery, so one Station could not explain read "Try again
 * in a moment." with nothing said to have failed. That generic line is left
 * out here: after the outcome it tells the reader nothing they would not try.
 */
export function describeFailedAction(
  outcome: string,
  failure: Pick<StationFailure, 'body' | 'unexplained'>,
): string {
  return failure.unexplained ? outcome : `${outcome} ${failure.body}`;
}

const READ: StationFailureAction = { kind: 'read' };

/** Shared safe read copy; raw errors belong behind Details. */
export function describeReadFailure(
  error: unknown,
  connection?: StationConnection,
): string {
  return describeStationFailure(error, connection, undefined, undefined, READ)
    .body;
}

/**
 * Shared safe copy for a failed change that is not a chat message. `refusal`
 * completes "Station refused to …" for a refused write ("create the board");
 * without it the sentence names the change.
 */
export function describeWriteFailure(
  error: unknown,
  refusal?: string,
  connection?: StationConnection,
): string {
  return describeStationFailure(error, connection, undefined, undefined, {
    kind: 'write',
    refusal,
  }).body;
}
