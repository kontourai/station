import {
  useApplyCoreUpdateMutation,
  useCoreUpdateStatusQuery,
} from '@kontourai/station-sdk';
import { useId, useRef, useState } from 'react';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { SkeletonBlock } from '../../components/state';
import {
  type ConnectedServerUpdateContext,
  coreUpdateScopeFromContext,
} from '../../hooks/useConnectedServerUpdateContext';
import {
  isArchiveInstall,
  serverIdentityMatchesView,
} from '../../lib/serverUpdateStatus';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  ComparisonMessage,
  comparisonMetadata,
  deriveComparisonView,
  formatCheckTime,
  TechnicalDetails,
  UpdateChannelRow,
} from './coreUpdatePresentation';

/**
 * A1 — "Source installation details": the advanced disclosure that preserves
 * the existing checkout-backed bundle installer (A2) without making it the
 * normal desktop update path, and without placing it under an "Update server"
 * label. The server-side eligibility revalidation on POST remains
 * authoritative; this UI only decides what is worth offering.
 *
 * The disclosure's source query mounts ONLY while it is open, so the default
 * card — including an established built-in server, whose ordinary source
 * check never mounts — requests source details only when a person asks for
 * them.
 */
export function SourceInstallerDisclosure({
  context,
}: {
  context: ConnectedServerUpdateContext;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="settings__source-disclosure content-stack">
      <DisclosureToggle
        className="settings__disclosure"
        expanded={open}
        onToggle={() => setOpen(!open)}
        controls={id}
      >
        Source installation details
      </DisclosureToggle>
      {open && (
        <div id={id}>
          <SourceInstallationFacts context={context} />
        </div>
      )}
    </div>
  );
}

function SourceInstallationFacts({
  context,
}: {
  context: ConnectedServerUpdateContext;
}) {
  const scopeKey = coreUpdateScopeFromContext(context);
  const applyScopeRef = useRef(scopeKey);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;

  const {
    data: status,
    isFetching: checking,
    error: checkError,
    refetch: check,
    dataUpdatedAt,
  } = useCoreUpdateStatusQuery(
    context.apiBase,
    {
      // Mount-gated by the disclosure (see above); still fail-closed on the
      // correlation inputs, exactly like the ordinary source check.
      enabled:
        context.identityReady &&
        !context.nativeObservationPending &&
        context.reachability === 'connected',
      staleTime: 5 * 60 * 1000,
    },
    { scopeKey, assertCurrent: context.isCurrent },
  );

  const [rebuildStarted, setRebuildStarted] = useState(false);
  const rebuildMutation = useApplyCoreUpdateMutation(context.apiBase, {
    onSuccess: (data) => {
      if (applyScopeRef.current !== scopeRef.current) return;
      if (data.success) {
        // A4: accepted is a start. The rebuild's completion surfaces through
        // the app relaunch itself, never as a fabricated success here.
        setRebuildStarted(true);
        void check();
      }
    },
  });

  const scopeStale =
    !context.isCurrent() || context.reachability !== 'connected';
  // A failed refresh means the cached facts are no longer backed by a
  // successful comparison: treated as history for presentation and gating,
  // exactly like the main card's `!checkError` apply rule.
  const comparisonSuperseded = scopeStale || !!checkError;
  const view = status ? deriveComparisonView(status, checkError) : null;
  const identityMatches = status
    ? serverIdentityMatchesView(status, context.identity)
    : false;
  // The plan's apply-gating rules, plus a successful comparison: a failed
  // refetch must not leave the rebuild offer standing on cached facts.
  const canRebuild =
    !!status &&
    !comparisonSuperseded &&
    identityMatches &&
    status.applyMethod === 'self-update' &&
    status.updateAvailable &&
    !status.selfUpdateUnavailableReason;
  const historicalTime = formatCheckTime(dataUpdatedAt);
  // A built-in server updates with the desktop app, so a missing source
  // record is expected there (a published app carries none) — not a
  // warning. A corrupted record (invalid stamp) still warns.
  const expectedNoRecord =
    context.kind === 'embedded-sidecar' &&
    view?.kind === 'refusal' &&
    status?.provenanceIssue !== 'invalid-stamp';

  const affectedServer = (
    <p className="settings__field-hint">
      Affected server: {context.identity?.instanceId ?? 'unknown'} ·{' '}
      {context.apiBase}
    </p>
  );
  // A prebuilt release archive (#2675) has no source to rebuild from: its
  // update path is the release check above, never a source update.
  if (status && isArchiveInstall(status)) {
    return (
      <div className="settings__source-facts">
        {affectedServer}
        <p className="settings__field-hint">
          This server runs a prebuilt Station release, so it has no source
          installation.
        </p>
      </div>
    );
  }

  return (
    <div className="settings__source-facts">
      {affectedServer}
      {checking && !status && (
        <SkeletonBlock count={1} label="Checking for updates" />
      )}
      {status && !comparisonSuperseded && <UpdateChannelRow status={status} />}
      {status &&
        !comparisonSuperseded &&
        comparisonMetadata(status).length > 0 && (
          <div className="settings__update-meta">
            {comparisonMetadata(status).map(({ label, value }, index) => (
              <span key={`${label}-${value}`}>
                {index > 0 && '· '}
                {label}: {value}
              </span>
            ))}
          </div>
        )}
      {status?.selfUpdateUnavailableReason && (
        <div className="settings__update-msg settings__update-msg--warning">
          Source update cannot be applied here:{' '}
          {status.selfUpdateUnavailableReason}.
        </div>
      )}
      {canRebuild && (
        <button
          type="button"
          className="settings__update-btn settings__update-btn--apply"
          onClick={() => {
            applyScopeRef.current = scopeRef.current;
            rebuildMutation.mutate();
          }}
          disabled={rebuildMutation.isPending}
        >
          {rebuildMutation.isPending
            ? 'Rebuilding…'
            : 'Rebuild and reinstall desktop app from source…'}
        </button>
      )}
      {rebuildStarted && !rebuildMutation.isPending && (
        <div className="settings__update-msg" role="status">
          Desktop app rebuild started.
        </div>
      )}
      {rebuildMutation.error && (
        <div className="settings__update-msg settings__update-msg--error">
          {describeStationFailure(rebuildMutation.error).body}
        </div>
      )}
      {comparisonSuperseded && status && historicalTime && (
        <div className="settings__update-msg">
          Last checked {historicalTime}. This result may be outdated.
        </div>
      )}
      {expectedNoRecord && !comparisonSuperseded ? (
        <p className="settings__field-hint">
          No source checkout is recorded. This server updates with the app.
        </p>
      ) : (
        view && !comparisonSuperseded && <ComparisonMessage view={view} />
      )}
      {view && (view.kind === 'refusal' || view.kind === 'failed-check') && (
        <TechnicalDetails
          message={checkError ? null : status?.message}
          detail={
            checkError
              ? (checkError as Error).message
              : (status?.technicalDetail ?? null)
          }
        />
      )}
    </div>
  );
}
