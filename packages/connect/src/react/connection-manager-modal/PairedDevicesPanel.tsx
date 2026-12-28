import type { PairedDevice } from '@kontourai/station-contracts';
import type {
  LoginOwnerAnswer,
  PairingScope,
} from '@kontourai/station-contracts/environment-security';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { deviceRevokeError } from '../../core/deviceActivity';
import {
  deleteDeviceRecord,
  removeSignInName,
  shownAsQuestionOnly,
} from '../../core/deviceOwnerRequests';
import {
  answerDeviceOwner,
  answerSignIn,
  checkStationLogin,
  DeviceOwnerCard,
  type FailedOwnerAnswer,
  LoginOwnerSection,
  needsOwnerAnswer,
  useStationLoginCheck,
} from '../DeviceOwnerCard';
import {
  FullAccessRevocationNotice,
  type FullAccessRevocationOutcome,
  readFullAccessRevocation,
} from '../FullAccessRevocationNotice';
import { PairedDeviceList } from './PairedDeviceList';

/**
 * Poll cadence for the device registry. `lastUsedAt` is what makes a device
 * read as active, so the list has to be re-fetched for that label to mean
 * anything — ticking a local clock against stale data would decay "Active" into
 * a false "Last used 4 minutes ago" for a device that never stopped working.
 */
const REFRESH_INTERVAL_MS = 15_000;

/**
 * A native client without an explicit administration grant can use the host
 * operator CLI instead (#2894, #3256).
 */
function hostCliRefusal(
  hostAppName: string | undefined,
  what: string,
  verb: string,
): string {
  const command = verb.includes(' ') ? verb : `${verb} <device>`;
  return `${hostAppName ?? 'This native host'} can’t ${what}. Run \`station environment access ${command}\` on the host, then reopen this list.`;
}

/**
 * Reviewing which devices can reach a Station, as its own destination.
 *
 * The registry was previously visible only inside the host pairing flow — a
 * flow entered to *grant* access — so auditing or revoking access meant first
 * opening the screen for handing it out. This is the review surface: it answers
 * "who can reach this host, when did they last use it, and how do I turn one
 * off" without offering a new credential along the way.
 */
export function PairedDevicesPanel({
  apiBase,
  getCredential,
  request = fetch,
  allowManualCredentials = true,
  hostAppName,
  onPairDevice,
  onBack,
  pairingRefusal,
  presentation = 'dialog',
}: {
  apiBase: string;
  getCredential: () => string | undefined;
  request?: typeof fetch;
  /** Native hosts retain bearer values and authenticate requests themselves. */
  allowManualCredentials?: boolean;
  /** Native host name used for credential-management guidance. */
  hostAppName?: string;
  onPairDevice: () => void;
  onBack: () => void;
  /**
   * `page` (the Station page): the page owns the heading and its Connect a
   * device action, so the panel drops its intro and its footer.
   */
  presentation?: 'dialog' | 'page';
  /** #4519: why this Station cannot pair other devices; disables pairing. */
  pairingRefusal?: ReactNode;
}) {
  const [devices, setDevices] = useState<PairedDevice[] | null>(null);
  const [stationLogin, setStationLogin] = useState<string | null>();
  const [loginAnswers, setLoginAnswers] = useState<LoginOwnerAnswer[]>([]);
  const [failedAnswer, setFailedAnswer] = useState<FailedOwnerAnswer>();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [operatorSession, setOperatorSession] = useState<{
    expiresAt: number;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // #1796 (G3): what the last access change or revoke did to full access.
  const [revocation, setRevocation] =
    useState<FullAccessRevocationOutcome | null>(null);
  const [reviewUrl, setReviewUrl] = useState<string | null>(null);
  const pendingTransactions = useRef(
    new Map<
      string,
      {
        resolve: (effect: unknown) => void;
        reject: (error: Error) => void;
      }
    >(),
  );
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const busyIdsRef = useRef(new Set<string>());
  const generation = useRef(0);

  const authenticatedFetch = useCallback(
    (path: string, init: RequestInit = {}) => {
      const credential = allowManualCredentials ? getCredential() : undefined;
      return request(new URL(path, apiBase), {
        ...init,
        credentials: 'include',
        headers: {
          ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
          ...init.headers,
        },
      });
    },
    [allowManualCredentials, apiBase, getCredential, request],
  );

  const deviceAdminFetch = useCallback(
    async (path: string, init: RequestInit = {}) => {
      // Open during the action's click, before the request yields user activation.
      const review =
        operatorSession &&
        (path.startsWith('/api/pairing/devices/') ||
          path === '/api/pairing/logins/owner' ||
          path === '/api/pairing/logins/remove')
          ? window.open('about:blank', '_blank')
          : null;
      const response = await authenticatedFetch(path, init);
      if (response.status !== 202) {
        review?.close();
        return response;
      }
      const body = await response.json();
      const transaction = body.transaction;
      const url = new URL(transaction.reviewUrl);
      if (
        body.status !== 'step_up_required' ||
        url.protocol !== 'https:' ||
        url.origin === new URL(apiBase).origin ||
        url.hostname !== new URL(apiBase).hostname ||
        typeof transaction.id !== 'string' ||
        !Number.isFinite(transaction.expiresAt)
      ) {
        review?.close();
        throw new Error('Invalid step-up response');
      }
      setReviewUrl(url.href);
      const completion = new Promise<unknown>((resolve, reject) => {
        pendingTransactions.current.set(transaction.id, {
          resolve,
          reject,
        });
      });
      if (review) review.location.replace(url.href);
      try {
        const effect = await completion;
        return new Response(JSON.stringify(effect), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      } finally {
        setReviewUrl(null);
      }
    },
    [apiBase, authenticatedFetch, operatorSession],
  );

  // #2898: "Stop now" on a session the revocation left running unconfined,
  // with the same operator credential as the revocation itself.
  const stopSession = useCallback(
    async (sessionId: string) => {
      try {
        const response = await deviceAdminFetch('/api/orchestration/commands', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'stopSession', threadId: sessionId }),
        });
        return response.ok;
      } catch {
        return false;
      }
    },
    [deviceAdminFetch],
  );

  const refresh = useCallback(
    async (background = false) => {
      const current = ++generation.current;
      for (const [id, pending] of pendingTransactions.current) {
        try {
          const response = await authenticatedFetch(
            `/api/pairing/device-access-transactions/${encodeURIComponent(id)}`,
            {
              headers: { 'X-Station-Background-Refresh': '1' },
            },
          );
          if (!response.ok) {
            const body = await response.json().catch(() => null);
            if (
              response.status === 403 &&
              body?.error?.code === 'operator_session_required'
            )
              throw new Error(
                'Your operator session ended. Sign in again, then check device access.',
              );
            throw new Error(
              'The step-up status is unavailable. Check device access before starting another request.',
            );
          }
          const transaction = await response.json();
          if (transaction.status === 'approved') {
            pendingTransactions.current.delete(id);
            pending.resolve(transaction.effect);
          } else if (transaction.status !== 'pending') {
            pendingTransactions.current.delete(id);
            pending.reject(
              new Error(
                transaction.status === 'denied'
                  ? 'Cancelled. Nothing was applied.'
                  : transaction.status === 'target_changed'
                    ? 'This changed since you asked. Nothing was applied; open a new request.'
                    : transaction.status === 'session_ended'
                      ? 'Your operator session ended; sign in again. Nothing was applied.'
                      : 'The review expired. Nothing was applied.',
              ),
            );
          }
        } catch (error) {
          pendingTransactions.current.delete(id);
          pending.reject(
            error instanceof Error
              ? error
              : new Error('Review status unavailable'),
          );
        }
      }
      try {
        const response = await authenticatedFetch('/api/pairing/devices', {
          headers: background ? { 'X-Station-Background-Refresh': '1' } : {},
        });
        if (current !== generation.current) return;
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          if (current !== generation.current) return;
          setDevices(null);
          setOperatorSession(null);
          if (response.status === 401) {
            setSignInUrl(null);
          } else if (typeof body?.signInUrl === 'string') {
            try {
              const url = new URL(body.signInUrl);
              setSignInUrl(url.protocol === 'https:' ? url.href : null);
            } catch {
              setSignInUrl(null);
            }
          }
          setLoadError(
            response.status === 403 &&
              (body?.error?.code === 'operator_session_required' ||
                typeof body?.signInUrl === 'string')
              ? 'Sign in as operator to view paired devices.'
              : response.status === 401
                ? "This device's access to this Station needs review. Reconnect it, then try again."
                : response.status === 403
                  ? 'Listing devices requires Manage device access and a principal allowed by this Station’s account policy. Ask the Station operator to review this device.'
                  : `This Station could not list its paired devices (HTTP ${response.status}).`,
          );
          return;
        }
        const body = (await response.json()) as {
          devices?: PairedDevice[];
          loginAnswers?: LoginOwnerAnswer[];
          stationLogin?: string | null;
          operatorSession?: { expiresAt: number; signInUrl?: string };
        };
        if (current !== generation.current) return;
        setDevices(body.devices ?? []);
        setLoginAnswers(body.loginAnswers ?? []);
        setStationLogin(body.stationLogin);
        setOperatorSession(body.operatorSession ?? null);
        if (body.operatorSession?.signInUrl)
          setSignInUrl(body.operatorSession.signInUrl);
        setLoadError(null);
      } catch {
        if (current !== generation.current) return;
        setLoadError(
          'This Station could not be reached. Check the connection.',
        );
      } finally {
        if (current === generation.current) setNow(Date.now());
      }
    },
    [authenticatedFetch],
  );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(true), REFRESH_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      generation.current += 1;
      for (const pending of pendingTransactions.current.values())
        pending.reject(
          new Error(
            'Panel closed; check access before starting another request.',
          ),
        );
      pendingTransactions.current.clear();
    };
  }, [refresh]);

  /**
   * station#3816: apply a new scope to a device. Same authority and error
   * shape as revoking — this is the same class of decision (what a device
   * may do here), so it must not be easier to reach than revoke is.
   */
  const changeScope = useCallback(
    async (
      device: PairedDevice,
      scope: PairingScope[],
      expectedScope: string,
    ) => {
      if (busyIdsRef.current.has(device.id)) return;
      setActionError(null);
      busyIdsRef.current.add(device.id);
      setBusyIds(new Set(busyIdsRef.current));
      try {
        const response = await deviceAdminFetch(
          `/api/pairing/devices/${device.id}/scope`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scope, expectedScope }),
          },
        );
        if (!response.ok) {
          setActionError(
            response.status === 401
              ? allowManualCredentials
                ? 'Sign in as operator to change device access with a passkey.'
                : hostCliRefusal(
                    hostAppName,
                    'change a device’s access',
                    'scope <device> --add|--remove|--set',
                  )
              : response.status === 403
                ? 'Device changes require Manage device access and a principal allowed by this Station’s account policy. Only the Station operator can grant or remove that administrative permission.'
                : response.status === 409
                  ? `“${device.name}” was changed somewhere else while this was open. Nothing was applied — reopen it to see its current access.`
                  : `This Station refused the access change (HTTP ${response.status}). The device keeps its current access.`,
          );
          return;
        }
        setRevocation(
          readFullAccessRevocation(
            await response.json().catch(() => null),
            device.name,
          ),
        );
        await refresh(true);
      } catch (error) {
        setActionError(
          error instanceof Error
            ? error.message
            : `Check device access before starting another request for “${device.name}”.`,
        );
      } finally {
        busyIdsRef.current.delete(device.id);
        setBusyIds(new Set(busyIdsRef.current));
      }
    },
    [allowManualCredentials, deviceAdminFetch, hostAppName, refresh],
  );

  /** One admin write per device at a time; the device shows busy meanwhile. */
  const whileDeviceBusy = useCallback(
    async (deviceId: string, work: () => Promise<void>) => {
      if (busyIdsRef.current.has(deviceId)) return;
      setActionError(null);
      busyIdsRef.current.add(deviceId);
      setBusyIds(new Set(busyIdsRef.current));
      try {
        await work();
      } finally {
        busyIdsRef.current.delete(deviceId);
        setBusyIds(new Set(busyIdsRef.current));
      }
    },
    [],
  );

  const check = useStationLoginCheck(async () => {
    const login = await checkStationLogin(authenticatedFetch);
    void refresh(true);
    return login;
  });

  function answerOwner(
    failure: FailedOwnerAnswer,
    send: () => Promise<Response>,
  ) {
    return whileDeviceBusy(failure.id, async () => {
      setFailedAnswer(undefined);
      try {
        const response = await send();
        if (!response.ok) setFailedAnswer(failure);
      } catch {
        setFailedAnswer(failure);
      }
      await refresh(true);
    });
  }

  const revoke = useCallback(
    async (device: PairedDevice) => {
      await whileDeviceBusy(device.id, async () => {
        try {
          const response = await deviceAdminFetch(
            `/api/pairing/devices/${device.id}`,
            { method: 'DELETE' },
          );
          if (!response.ok) {
            setActionError(
              response.status === 401
                ? allowManualCredentials
                  ? 'Sign in as operator to remove this device with a passkey.'
                  : hostCliRefusal(hostAppName, 'remove a device', 'revoke')
                : response.status === 403
                  ? 'Removing devices requires Manage device access and a principal allowed by this Station’s account policy.'
                  : deviceRevokeError(response.status),
            );
            return;
          }
          setRevocation(
            readFullAccessRevocation(
              await response.json().catch(() => null),
              device.name,
            ),
          );
          await refresh(true);
        } catch (error) {
          setActionError(
            error instanceof Error
              ? error.message
              : `Check whether “${device.name}” was removed before trying again.`,
          );
        }
      });
    },
    [
      allowManualCredentials,
      deviceAdminFetch,
      hostAppName,
      refresh,
      whileDeviceBusy,
    ],
  );

  const removeRevoked = useCallback(
    async (device: PairedDevice, wasMine?: boolean) => {
      await whileDeviceBusy(device.id, async () => {
        try {
          const response = await deleteDeviceRecord(
            deviceAdminFetch,
            device.id,
            wasMine,
          );
          if (!response.ok) {
            // The answer may be saved already; then it isn't asked again.
            if (wasMine) await refresh(true);
            setActionError(
              response.status === 401
                ? allowManualCredentials
                  ? 'Sign in as operator to remove this record with a passkey.'
                  : hostCliRefusal(
                      hostAppName,
                      'remove a device record',
                      'remove',
                    )
                : response.status === 403
                  ? 'Removing device records requires Manage device access and a principal allowed by this Station’s account policy.'
                  : `This Station could not remove the record for “${device.name}” (HTTP ${response.status}).`,
            );
            return;
          }
          await refresh(true);
        } catch (error) {
          setActionError(
            error instanceof Error
              ? error.message
              : `Check whether the record for “${device.name}” was removed before trying again.`,
          );
        }
      });
    },
    [
      allowManualCredentials,
      deviceAdminFetch,
      hostAppName,
      refresh,
      whileDeviceBusy,
    ],
  );

  return (
    <div className="station-connect-panel">
      {presentation === 'dialog' && (
        <p className="station-connect-panel__intro">
          Devices that have been granted access to this Station. Removing one
          ends its access immediately; it can connect again later.
        </p>
      )}

      {allowManualCredentials && signInUrl && (
        <p className="station-connect-edit__hint">
          {operatorSession ? (
            <>
              Signed in as operator for reads. Ends after 15 minutes idle or at{' '}
              {new Date(operatorSession.expiresAt).toLocaleString()}.{' '}
              <a
                href={signInUrl.replace('/sign-in', '/sign-out')}
                target="_blank"
                rel="noopener noreferrer"
              >
                Sign out
              </a>
              . Each access change requires a separate passkey confirmation.
            </>
          ) : (
            <a href={signInUrl} target="_blank" rel="noopener noreferrer">
              Sign in as operator
            </a>
          )}
        </p>
      )}

      {!allowManualCredentials && (
        <p className="station-connect-edit__hint">
          {hostAppName ?? 'This native host'} can list devices but does not hold
          the operator credential. To change device access, sign in with an
          operator passkey in a paired browser when an HTTPS consent origin is
          configured, or run <code>station environment access …</code> on the
          host. An explicit Manage device access grant also allows changes here.
        </p>
      )}
      {reviewUrl && (
        <p role="status">
          Waiting for your passkey confirmation.{' '}
          <a href={reviewUrl} target="_blank" rel="noreferrer">
            Review access change
          </a>
        </p>
      )}

      {devices === null && !loadError ? (
        <p className="station-connect-empty" role="status">
          Loading devices…
        </p>
      ) : loadError ? (
        <div role="alert" className="station-connect-row__meta--warning">
          {loadError}
        </div>
      ) : (
        <>
          {(devices ?? []).filter(needsOwnerAnswer).map((device, _, asked) => (
            <DeviceOwnerCard
              key={`owner-${device.id}`}
              device={device}
              busy={busyIds.has(device.id)}
              failed={failedAnswer}
              onDismiss={() => setFailedAnswer(undefined)}
              othersWait={asked.length > 1}
              onRemove={(device) => void revoke(device)}
              confirmRemovalInline
              onAnswer={(decision) =>
                void answerOwner({ id: device.id, decision }, () =>
                  answerDeviceOwner(deviceAdminFetch, device.id, decision),
                )
              }
            />
          ))}
          <LoginOwnerSection
            answers={loginAnswers}
            stationLogin={stationLogin}
            check={check}
            devices={devices ?? []}
            busy={busyIds.size > 0}
            failed={failedAnswer}
            onDismiss={() => setFailedAnswer(undefined)}
            onAnswer={(login, decision) =>
              void answerOwner({ id: login, decision }, () =>
                answerSignIn(deviceAdminFetch, login, decision),
              )
            }
            onRemoveName={(login) =>
              void answerOwner({ id: login, decision: 'remove' }, () =>
                removeSignInName(deviceAdminFetch, login),
              )
            }
            confirmRemovalInline
            onRemove={(device) => void revoke(device)}
          />
          <PairedDeviceList
            devices={(devices ?? []).filter(
              (device) => !shownAsQuestionOnly(device),
            )}
            {...(devices?.length
              ? { emptyMessage: 'No device currently has access.' }
              : {})}
            now={now}
            onRevoke={(device) => void revoke(device)}
            onChangeScope={(device, scope, expectedScope) =>
              void changeScope(device, scope, expectedScope)
            }
            onRemoveRevoked={(device, wasMine) =>
              void removeRevoked(device, wasMine)
            }
            busyIds={busyIds}
          />
        </>
      )}

      {actionError && (
        <div role="alert" className="station-connect-row__meta--warning">
          {actionError}
        </div>
      )}

      {revocation && (
        <FullAccessRevocationNotice
          outcome={revocation}
          onDismiss={() => setRevocation(null)}
          onStopSession={stopSession}
        />
      )}

      {pairingRefusal != null && (
        <div
          className="station-connect-panel__intro"
          id="paired-devices-pairing-refusal"
        >
          {pairingRefusal}
        </div>
      )}
      {presentation === 'dialog' && (
        <div className="station-connect-footer">
          <button
            type="button"
            onClick={onPairDevice}
            disabled={pairingRefusal != null}
            aria-describedby={
              pairingRefusal != null
                ? 'paired-devices-pairing-refusal'
                : undefined
            }
            className="station-connect-btn station-connect-btn--primary"
          >
            Connect a device
          </button>
          <button
            type="button"
            onClick={onBack}
            className="station-connect-btn station-connect-btn--secondary"
          >
            Back
          </button>
        </div>
      )}
    </div>
  );
}
