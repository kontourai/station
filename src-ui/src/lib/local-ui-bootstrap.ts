import { ACCOUNT_AUTHENTICATION_FAILURE_HEADER } from '@kontourai/station-contracts/application-session';
import { PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH } from '@kontourai/station-contracts/environment-security';
import { describeStationFailure } from '../utils/stationFailure';
import {
  LOCAL_UI_SESSION_HOST_RETRY_DELAYS_MS,
  localUiSessionIdentityDeadlineMs,
} from './local-ui-session-retry';
import { readStationUiProxyUnavailable } from './station-ui-proxy';

const FRAGMENT_KEY = 'station-ui-bootstrap';
const capturedTokens = new Set<string>();
let sessionResolution: Promise<LocalUiSessionResolution> | undefined;

/**
 * The Station this browser connected to by a bearer of its own, and that bearer.
 * When there is one, the identity read is made against that Station with it,
 * instead of against the page's own address with the browser's cookie.
 */
interface LocalUiIdentityTarget {
  apiBase: string;
  bearer: string;
}

/**
 * Read at each attempt, not once: a bearer saved while the ladder is mid-backoff
 * is the one the next rung should present.
 */
type LocalUiIdentityTargetSource = () => LocalUiIdentityTarget | undefined;

export type LocalUiAccessNotice =
  | string
  | Response
  | { kind: 'removed' }
  | { kind: 'launcher-refused'; status: number };

type LocalUiSessionResolution =
  | { kind: 'authenticated' }
  /** `starting`: the Station has not answered anybody since it was started. */
  | { kind: 'host-unavailable'; starting?: true; failedStarts?: string }
  | {
      kind: 'access-required';
      notice?: LocalUiAccessNotice;
      /** The Station said it does not know this browser, not merely no. */
      refused?: true;
    };

function hostUnavailable(
  state: Exclude<
    Awaited<ReturnType<typeof readStationUiProxyUnavailable>>,
    false
  >,
): Extract<LocalUiSessionResolution, { kind: 'host-unavailable' }> {
  return state === 'away'
    ? { kind: 'host-unavailable' }
    : { kind: 'host-unavailable', ...state };
}

/**
 * Which attempt of `LOCAL_UI_SESSION_ATTEMPT_LIMIT` is in flight, as a
 * subscribable snapshot.
 *
 * A retry that is invisible is a page that looks stuck for longer than it used
 * to, so the gate renders this in the pending output it already owns. It lives
 * here rather than in the gate because the resolution is memoized for the page:
 * the gate and the authority provider share one promise and attempt count.
 */
let identityAttempt = 1;
const attemptListeners = new Set<() => void>();

/**
 * Bumped whenever the memoized resolution is discarded, so a ladder that is
 * mid-backoff at that moment can tell it has been superseded and stop. Read
 * after every `await` inside `resolveLocalUiSession`.
 */
let resolutionGeneration = 0;

export function getLocalUiSessionAttempt(): number {
  return identityAttempt;
}

export function subscribeLocalUiSessionAttempt(
  listener: () => void,
): () => void {
  attemptListeners.add(listener);
  return () => {
    attemptListeners.delete(listener);
  };
}

function setIdentityAttempt(next: number): void {
  if (identityAttempt === next) return;
  identityAttempt = next;
  for (const listener of attemptListeners) listener();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function captureLocalUiBootstrapToken(): string | undefined {
  const token = new URLSearchParams(window.location.hash.slice(1)).get(
    FRAGMENT_KEY,
  );
  if (!token || !/^[A-Za-z0-9_-]{32,}$/.test(token)) return undefined;
  window.history.replaceState(
    null,
    '',
    `${window.location.pathname}${window.location.search}`,
  );
  if (capturedTokens.has(token)) return undefined;
  capturedTokens.add(token);
  return token;
}

/**
 * Exchange a captured link once. The host may consume it before the browser
 * receives its cookie, so the identity retry schedule and its deadlines must
 * never replay or cancel this POST. The gate offers a reload on a long wait.
 */
async function exchangeLauncherToken(
  apiBase: string,
  token: string,
): Promise<LocalUiSessionResolution> {
  try {
    const response = await fetch(
      `${apiBase}${PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH}`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      },
    );
    const unavailable = await readStationUiProxyUnavailable(response);
    if (unavailable) return hostUnavailable(unavailable);
    return response.ok
      ? { kind: 'authenticated' }
      : {
          kind: 'access-required',
          notice: { kind: 'launcher-refused', status: response.status },
        };
  } catch {
    // Transport failure or an unreadable proxy response says nothing about
    // whether the host would accept this link (#1654).
    return { kind: 'host-unavailable' };
  }
}

/** The Station was too busy to check a sign-in. It refused nobody. */
async function couldNotCheckSignIn(response: Response): Promise<boolean> {
  return (
    response.status === 503 &&
    (await response.clone().text()).includes('"authentication_unavailable"')
  );
}

/**
 * One identity read, bounded by this attempt's own deadline (#1661).
 *
 * The deadline is the gate's, not the proxy's: without it the only bound was the
 * UI proxy's 30 s upstream timeout, so a loaded host could hold the gate for
 * longer than the whole retry ladder was budgeted to take. An expired deadline is
 * reported as `host-unavailable`, which is what puts it INSIDE the ladder — the
 * retry is the recovery, and a host that answers late still gets in on a later,
 * longer rung.
 *
 * An owned `AbortController` rather than `AbortSignal.timeout`, matching
 * `probeServerConnection` in `serverHealth.ts`: the timer is cleared once this
 * read is CLASSIFIED, so nothing outlives the request it belonged to.
 *
 * The deadline covers the CLASSIFICATION, not just the headers, and the try
 * below is drawn around both for that reason. An earlier revision cleared the
 * timer the moment `fetch` resolved and then awaited the envelope check outside
 * any catch — so a response whose headers arrived and whose body never completed
 * was unbounded: the gate never settled and never climbed a rung. In production
 * its residual bound was the proxy's own inactivity timeout tearing the stream
 * down, which surfaced as an unreadable body beside a non-OK status and landed on
 * the PAIRING screen — the misclassification this change exists to remove,
 * reached through the body instead of the status.
 */
async function readLocalUiIdentity(
  apiBase: string,
  attemptIndex: number,
  target: LocalUiIdentityTarget | undefined,
): Promise<LocalUiSessionResolution> {
  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(),
    localUiSessionIdentityDeadlineMs(attemptIndex),
  );
  try {
    // A device that connected by its own bearer is known to the Station by that
    // bearer alone: an address the operator only added is never answered from a
    // cookie, so the read is made at the selected Station, with that bearer and
    // with no ambient credential. Every other browser is known by its cookie.
    const response = await fetch(
      `${target?.apiBase ?? apiBase}/api/system/identity`,
      target
        ? {
            credentials: 'omit',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${target.bearer}`,
            },
            signal: controller.signal,
          }
        : {
            credentials: 'include',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          },
    );
    const unavailable = await readStationUiProxyUnavailable(response);
    if (unavailable) {
      // The Station-owned UI proxy answered, but its sibling host could not.
      // That says nothing about whether this browser's existing HttpOnly
      // session is valid, so preserve the access context rather than
      // demoting the browser to first-run pairing.
      return hostUnavailable(unavailable);
    }
    if (await couldNotCheckSignIn(response)) {
      return { kind: 'host-unavailable' };
    }
    if (response.ok) return { kind: 'authenticated' };
    if (
      !target &&
      response.headers.get(ACCOUNT_AUTHENTICATION_FAILURE_HEADER) === 'account'
    ) {
      // The browser is still approved. If Station says signing out helps,
      // let the connect screen offer it without clearing this browser's data.
      if (response.status === 401 || response.status === 403) {
        const body = await response
          .clone()
          .json()
          .catch((error) => {
            if (error instanceof SyntaxError) return undefined;
            throw error;
          });
        if (
          body?.details?.accountSignOutHelps === true ||
          body?.details?.connectedForSomeoneElse === true
        )
          return { kind: 'access-required', notice: response };
      }
      // Otherwise the covered workspace leads back to sign-in.
      return { kind: 'authenticated' };
    }
    return {
      kind: 'access-required',
      notice: response,
      ...(response.status === 401 ? { refused: true as const } : {}),
    };
  } catch {
    // #1654: a thrown fetch used to share one outcome — and one message — with a
    // REFUSED launcher token, so being offline, or having no route to the host,
    // rendered the pairing screen. Nothing was answered here, so nothing was
    // decided about this browser; this is the same statement the proxy's
    // readiness envelope makes, and it is retried on the same rungs.
    //
    // Three failures land here, and all three are "no answer": the request never
    // reached a responder, this attempt's deadline expired, or a body that had
    // begun could not be read to the end (the envelope check rethrows that case
    // rather than reporting it as a body which is not the envelope).
    return { kind: 'host-unavailable' };
  } finally {
    clearTimeout(deadline);
  }
}

/**
 * Share one session decision across boot and StrictMode callers. An explicit
 * fresh launcher link replaces that decision; each presented capability is
 * scrubbed before exchange and never replayed by the host-unavailable ladder.
 * Pairing success also permits a new identity read (#1639, #1654, #1661).
 * Authentication refusals remain cached instead of spending the auth budget.
 */
export function resolveLocalUiSession(
  apiBase: string,
  identityTarget?: LocalUiIdentityTargetSource,
): Promise<LocalUiSessionResolution> {
  // Capture once even when the cached decision wins. A replay is scrubbed
  // but only an unspent, valid fragment can replace that decision.
  const token = captureLocalUiBootstrapToken();
  if (token) resetSessionResolution();
  sessionResolution ??= (async () => {
    // The authority provider may still await an older check after pairing
    // or a new launcher link. Return its last observation without sending
    // more requests or overwriting the live attempt count.
    const generation = resolutionGeneration;
    setIdentityAttempt(1);
    if (token) return exchangeLauncherToken(apiBase, token);
    try {
      for (let retry = 0; ; retry += 1) {
        // `retry` is also the attempt's index into the deadline schedule, which
        // escalates: the last rung waits longest because it is the last chance.
        const resolution = await readLocalUiIdentity(
          apiBase,
          retry,
          identityTarget?.(),
        );
        if (resolution.kind !== 'host-unavailable') return resolution;
        // Nothing to hurry: the gate says so and asks again until it answers.
        if (resolution.starting) return resolution;
        // Superseded: answer whatever the last real observation was and stop.
        if (generation !== resolutionGeneration) return resolution;
        const retryIn = LOCAL_UI_SESSION_HOST_RETRY_DELAYS_MS[retry];
        // The bound: the ladder is out of delays, so this answer is the one the
        // gate renders. Reaching it means the host answered `unavailable`
        // LOCAL_UI_SESSION_ATTEMPT_LIMIT times in a row.
        if (retryIn === undefined) return resolution;
        setIdentityAttempt(retry + 2);
        await delay(retryIn);
        if (generation !== resolutionGeneration) return resolution;
      }
    } catch (error) {
      // A local credential lookup can fail before the identity read.
      return {
        kind: 'access-required',
        notice: describeStationFailure(error).body,
      };
    }
  })();
  return sessionResolution;
}

function resetSessionResolution(): void {
  sessionResolution = undefined;
  resolutionGeneration += 1;
}

/**
 * Re-read access after pairing or an explicit host-recovery action. Consumed
 * launcher fragments stay consumed; authentication refusals do not auto-retry.
 */
export function recheckLocalUiSession(
  apiBase: string,
  identityTarget?: LocalUiIdentityTargetSource,
): Promise<LocalUiSessionResolution> {
  resetSessionResolution();
  return resolveLocalUiSession(apiBase, identityTarget);
}

/** Retire the cached launcher success without replaying a link or probing a revoked cookie. */
export function endLocalUiSession(): LocalUiSessionResolution {
  const ended = {
    kind: 'access-required',
    notice: { kind: 'removed' },
    refused: true,
  } as const;
  resolutionGeneration += 1;
  sessionResolution = Promise.resolve(ended);
  return ended;
}

export function resetLocalUiBootstrapForTests(): void {
  capturedTokens.clear();
  resetSessionResolution();
  setIdentityAttempt(1);
}
