import {
  authenticatedFetch,
  StationHttpError,
  useApiMutation,
  useApiQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { ErrorState } from '../../components/state';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { describeStationFailure } from '../../utils/stationFailure';

/** `LOCAL_HOST_CUTOVER_PATH` in `local-host-authority-routes.ts`. */
const CUTOVER_PATH = '/api/pairing/local-host/cutover';
/**
 * The app asks the person to confirm in a native dialog before the request
 * is sent. The page waits as long as that may take; the app does not send a
 * decision the page stopped waiting for.
 */
const DECISION_TIMEOUT_MS = 10 * 60_000;

/** The latest time a `Date` holds, in milliseconds. */
const MAX_CALENDAR_MS = 8_640_000_000_000_000;

/**
 * What the Station reports, `{ cutOver: boolean, cutoverAt: number | null }`:
 * the old sign-in still works, it was retired at a time, or it was retired
 * and Station cannot read when (its record is damaged).
 */
type CutoverState =
  | { kind: 'active' }
  | { kind: 'retired'; at: number }
  | { kind: 'damaged' };

function unreadable(): Error {
  return Object.assign(new Error('Station returned an unreadable answer.'), {
    code: 'malformed_response',
  });
}

/**
 * Reads only the exact contract. A missing or malformed field, a time while
 * not cut over, or a time no calendar holds is unreadable, never eligible.
 */
function parseCutoverState(body: unknown): CutoverState {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw unreadable();
  const { cutOver, cutoverAt } = body as {
    cutOver?: unknown;
    cutoverAt?: unknown;
  };
  if (cutOver === false && cutoverAt === null) return { kind: 'active' };
  if (cutOver === true && cutoverAt === null) return { kind: 'damaged' };
  if (
    cutOver === true &&
    typeof cutoverAt === 'number' &&
    Number.isSafeInteger(cutoverAt) &&
    cutoverAt > 0 &&
    cutoverAt <= MAX_CALENDAR_MS
  )
    return { kind: 'retired', at: cutoverAt };
  throw unreadable();
}

async function readCutover(
  apiBase: string,
  signal?: AbortSignal,
): Promise<CutoverState> {
  const response = await authenticatedFetch(`${apiBase}${CUTOVER_PATH}`, {
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new StationHttpError(response.status, undefined);
  return parseCutoverState(await response.json().catch(() => undefined));
}

async function takeCutover(apiBase: string): Promise<void> {
  const response = await authenticatedFetch(`${apiBase}${CUTOVER_PATH}`, {
    method: 'POST',
    timeoutMs: DECISION_TIMEOUT_MS,
  });
  if (!response.ok) {
    let code: string | undefined;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') code = body.error;
    } catch {
      // The status is the signal.
    }
    throw new StationHttpError(response.status, code);
  }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/**
 * The app reports a lost answer to a sent decision as uncertain; the
 * renderer's own transport cannot tell whether bytes had left, so its
 * cancellation and transport failures are uncertain too.
 */
const UNCERTAIN_CODES = new Set([
  'pinned_decision_uncertain',
  'cancelled',
  'transport',
  'transport_reset',
  'response_timeout',
  'network_changed',
]);

/**
 * An older Station has no cutover route, or no device proofs at all, and
 * answers 404 (the app reports the latter as `pinned_decision_unsupported`).
 * No capability flag is needed: that answer is "not supported", never retried
 * another way.
 */
const UPDATE_REMEDY =
  'This Station cannot retire the old sign-in yet. Update Station on this computer, then try again.';

function unsupported(error: unknown): boolean {
  return (
    codeOf(error) === 'pinned_decision_unsupported' ||
    (error instanceof StationHttpError && error.status === 404)
  );
}

function readFailureText(error: unknown): string {
  return unsupported(error)
    ? UPDATE_REMEDY
    : describeStationFailure(error).body;
}

function failureText(error: unknown): string | null {
  if (unsupported(error)) return UPDATE_REMEDY;
  const code = codeOf(error);
  switch (code) {
    // The person chose Cancel in the app's confirmation: nothing changed,
    // nothing to report.
    case 'pinned_decision_declined':
      return null;
    case 'pinned_decision_busy':
      return 'Finish the confirmation that is already open, then try again.';
    // Stopped before anything was signed: the page had stopped waiting, or
    // the saved Station changed during the confirmation.
    case 'pinned_decision_abandoned':
      return 'Nothing was sent: the confirmation took too long or the Station connection changed. Try again.';
  }
  if (code !== undefined && UNCERTAIN_CODES.has(code))
    return 'The answer from Station did not arrive, so the change may or may not have been made. The current state is shown here.';
  if (error instanceof StationHttpError && error.status === 409)
    return 'Turn on the private connection first. The old sign-in can be retired only while it is on.';
  return describeStationFailure(error).body;
}

/**
 * Retiring the old local sign-in (#6019): the per-boot secret and every
 * credential and browser session it minted stop working, on this Station,
 * for good. Offered only where this app reaches the Station over its pinned
 * private connection, the replacement that must exist first. A Station whose
 * record of it is damaged refuses every browser sign-in until the record is
 * repaired, which the same request does. The Station app confirms either in
 * its own dialog, worded for what the request will do, before it is sent.
 */
export function OldSignInRetirement() {
  const { apiBase, pinnedConnection } = useApiBase();
  const state = useApiQuery(
    ['local-host-cutover', apiBase],
    (signal) => readCutover(apiBase, signal),
    { enabled: pinnedConnection, retry: false },
  );
  // The last failure, kept with the Station it came from: switching Station
  // never shows, or acts on, another Station's answer.
  const [failure, setFailure] = useState<{
    apiBase: string;
    error: unknown;
  } | null>(null);
  const retire = useApiMutation(takeCutover, {
    invalidateKeys: [['local-host-cutover']],
    onSuccess: () => setFailure(null),
    onError: (error, base) => {
      setFailure({ apiBase: base, error });
      // A failure may still have retired it; show what the Station says now.
      void state.refetch();
    },
  });
  if (!pinnedConnection) return null;
  const current = state.data;
  const failed = failure?.apiBase === apiBase ? failure.error : undefined;
  const problem = failed === undefined ? null : failureText(failed);
  // An older Station said it cannot do this; it stays unavailable for this
  // Station until the page opens again after an update.
  const retireUnsupported = failed !== undefined && unsupported(failed);
  const title = 'Retire the old local sign-in';
  const actionable = current === undefined || current.kind !== 'retired';
  return (
    <PageRow
      id="old-local-sign-in"
      className="page-row--control-inline"
      title={title}
      description={
        current?.kind === 'retired'
          ? `Retired ${new Date(current.at).toLocaleString()}. Older Station apps, CLIs and browser tabs that used it now need to connect again.`
          : current?.kind === 'damaged'
            ? 'Retired, but Station cannot read when, so it refuses every browser sign-in. Repairing the record keeps the old sign-in retired and lets browsers sign in again.'
            : 'This app signs in through the private connection. Retiring the old sign-in stops older Station apps, CLIs and browser tabs that still use it. The app explains what stops working and asks you to confirm.'
      }
      control={
        actionable ? (
          <Button
            variant="danger"
            disabled={
              current === undefined ||
              state.isError ||
              retire.isPending ||
              retireUnsupported
            }
            onClick={() => retire.mutate(apiBase)}
          >
            {retire.isPending
              ? 'Waiting for confirmation…'
              : current?.kind === 'damaged'
                ? 'Repair…'
                : 'Retire…'}
          </Button>
        ) : null
      }
      outcome={
        // The shared error surface carries the alert role. Its one line is
        // the whole message, so a screen reader announces exactly that.
        problem ? (
          <ErrorState variant="compact" title={problem} />
        ) : state.isError ? (
          <ErrorState
            variant="compact"
            title={readFailureText(state.error)}
            // Asking an older Station again cannot help; anything else may.
            onRetry={
              unsupported(state.error) ? undefined : () => void state.refetch()
            }
            retrying={state.isFetching}
          />
        ) : null
      }
    />
  );
}
