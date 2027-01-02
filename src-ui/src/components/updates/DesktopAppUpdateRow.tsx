import type {
  DesktopUpdateDownloadPolicy,
  DesktopUpdateState,
} from '@kontourai/station-contracts/desktop-update';
import { Field, Select } from '@kontourai/ui/react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import {
  checkForDesktopUpdate,
  downloadDesktopUpdate,
  setDesktopUpdatePolicy,
} from '../../platform/native/desktopUpdate';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { formatBytes } from '../../utils/formatBytes';
import { formatDateTime } from '../../utils/relativeTime';
import { TechnicalDetails } from '../../views/settings/coreUpdatePresentation';
import {
  ERROR_BADGE_LABELS,
  ERROR_LEADS,
  PHASE_BADGES,
} from '../../views/settings/DesktopUpdateCheck';
import { DownloadPolicyOptions } from '../../views/settings/DownloadPolicyOptions';
import { Button } from '../Button';
import { DesktopUpdateRestartDialog } from '../desktop-update/DesktopUpdateRestartDialog';
import { downloadPercent } from '../desktop-update/desktopUpdatePresentation';
import { InstallFailureText } from '../desktop-update/InstallFailureText';
import type { DesktopUpdateRead } from '../desktop-update/useDesktopUpdateState';
import { StatusSummary } from '../StatusSummary';
import { ErrorState, SkeletonBlock } from '../state';
import '../desktop-update/DesktopUpdate.css';

/** The installed app's name in Updates: the product and its channel. */
export function appUpdateTitle(channel: string | undefined): string {
  if (channel === 'nightly') return 'Station Nightly';
  if (channel === 'dev') return 'Station Dev';
  return 'Station';
}

const POLICY_LABELS = { immediately: 'Automatically' } as const;

type Phase = DesktopUpdateState['phase'];

/**
 * The one action the row offers for each phase: check, then download, then
 * restart. `null` when the phase offers nothing (no update channel).
 */
function desktopUpdateActionLabel(
  phase: Phase,
  failedDownload: boolean,
): string | null {
  switch (phase.status) {
    case 'disabled':
      return null;
    case 'idle':
    case 'checking':
    case 'up-to-date':
      return 'Check now';
    case 'available':
      return failedDownload ? 'Retry download' : 'Download';
    case 'downloading':
      return 'Download';
    case 'ready':
    case 'installing':
      return 'Restart to update…';
  }
}

function AvailableHint({
  state,
  now,
}: {
  state: DesktopUpdateState;
  now: number;
}) {
  if (state.phase.status !== 'available' || state.autoDownloadAt === null)
    return null;
  return (
    <p className="settings__field-hint">
      {state.autoDownloadAt <= now
        ? 'Downloads automatically at the next check.'
        : `Downloads automatically after ${formatDateTime(state.autoDownloadAt)}.`}
    </p>
  );
}

/**
 * The desktop app in Updates as one status row: name and version, when it
 * was checked, a status chip and the single action its phase allows, with
 * the download policy inline. Settings keeps the fuller `DesktopUpdateCheck`.
 */
export function DesktopAppUpdateRow({
  active,
  managed = false,
  headingId,
  read,
  children,
}: {
  active: boolean;
  managed?: boolean;
  headingId: string;
  /** The host's live native update state, shared with its diagnostics. */
  read: DesktopUpdateRead;
  /** Lines that belong to the app, such as its built-in server. */
  children?: ReactNode;
}) {
  const { channel } = usePlatformProfile();
  const { state, error: readError, retry } = read;
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!active) setConfirming(false);
  }, [active]);
  const [requestError, setRequestError] = useState<{
    lead: string;
    detail: string;
  } | null>(null);
  const policyId = useId();
  const restartRef = useRef<HTMLButtonElement>(null);
  const now = useCoarseNow(undefined, { enabled: active });
  const title = managed ? 'Station app' : appUpdateTitle(channel);

  if (!state) {
    return (
      <div className="content-stack">
        <StatusSummary
          compact
          title={title}
          headingId={headingId}
          badge={readError ? { label: 'Unavailable', tone: 'negative' } : null}
        />
        {readError ? (
          <ErrorState
            variant="compact"
            title="Station could not read the app’s update state."
            description={readError}
            action={<Button onClick={retry}>Retry</Button>}
          />
        ) : (
          <SkeletonBlock count={1} label="Reading app update state" />
        )}
        {children}
      </div>
    );
  }

  const { phase, error } = state;
  const request = (lead: string, action: () => Promise<unknown>) => {
    setRequestError(null);
    action().catch((cause: unknown) =>
      setRequestError({
        lead,
        detail: cause instanceof Error ? cause.message : String(cause),
      }),
    );
  };
  const label = desktopUpdateActionLabel(phase, error?.context === 'download');
  const restart = phase.status === 'ready' || phase.status === 'installing';
  const action = label && (
    <Button
      className={managed ? 'tap-target' : undefined}
      ref={restart ? restartRef : undefined}
      variant={
        !managed && (phase.status === 'available' || restart)
          ? 'primary'
          : undefined
      }
      size="sm"
      pending={
        phase.status === 'checking' ||
        phase.status === 'downloading' ||
        phase.status === 'installing'
      }
      aria-haspopup={restart ? 'dialog' : undefined}
      onClick={() => {
        if (restart) setConfirming(true);
        else if (phase.status === 'available')
          request(
            'Station could not start the download.',
            downloadDesktopUpdate,
          );
        else
          request(
            'Station could not start an app update check.',
            checkForDesktopUpdate,
          );
      }}
    >
      {label}
    </Button>
  );
  const percent =
    phase.status === 'downloading'
      ? downloadPercent(phase.downloadedBytes, phase.totalBytes)
      : null;

  return (
    <div className="content-stack">
      <StatusSummary
        compact
        title={title}
        headingId={headingId}
        current={state.currentVersion}
        target={'version' in phase ? phase.version : null}
        checkedAt={phase.status === 'up-to-date' ? phase.checkedAt : null}
        badge={
          error
            ? { label: ERROR_BADGE_LABELS[error.context], tone: 'negative' }
            : PHASE_BADGES[phase.status]
        }
        action={action}
      />
      {phase.status === 'downloading' && (
        <div className="desktop-update-settings__progress">
          <progress
            aria-label={`Downloading Station ${phase.version}`}
            max={100}
            value={percent ?? undefined}
          />
          <span role="status">
            {phase.totalBytes === null
              ? formatBytes(phase.downloadedBytes)
              : `${formatBytes(phase.downloadedBytes)} of ${formatBytes(phase.totalBytes)}`}
          </span>
        </div>
      )}
      <AvailableHint state={state} now={now} />
      {error && (
        <>
          <p role="alert">
            {error.context === 'install' ? (
              <InstallFailureText error={error} />
            ) : (
              ERROR_LEADS[error.context]
            )}
          </p>
          <TechnicalDetails detail={error.message} />
        </>
      )}
      {requestError && (
        <>
          <p role="alert">{requestError.lead}</p>
          <TechnicalDetails detail={requestError.detail} />
        </>
      )}
      {children}
      {phase.status !== 'disabled' && (
        <Field
          label="Download updates"
          htmlFor={policyId}
          hint="Station restarts only when you choose."
        >
          <Select
            id={policyId}
            value={state.policy}
            onChange={(event) =>
              request('Station could not save the download setting.', () =>
                setDesktopUpdatePolicy(
                  event.target.value as DesktopUpdateDownloadPolicy,
                ),
              )
            }
          >
            <DownloadPolicyOptions labels={POLICY_LABELS} />
          </Select>
        </Field>
      )}
      {active && confirming && (
        <DesktopUpdateRestartDialog
          state={state}
          onClose={() => setConfirming(false)}
          returnFocusTarget={restartRef.current}
        />
      )}
    </div>
  );
}
