import {
  type CoreUpdateRestartExpectation,
  useApplyCoreUpdateMutation,
  useCoreUpdateStatusQuery,
  useServerUpdateStateQuery,
  useServiceUpdateProgressQuery,
} from '@kontourai/station-sdk';
import { requestCoreUpdateRestartStatus } from '@kontourai/station-sdk/core-update-restart-status';
import { Progress } from '@kontourai/ui/react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { StatusSummary } from '../../components/StatusSummary';
import { SkeletonBlock } from '../../components/state';
import {
  restartPresentation,
  UpdateJourney,
} from '../../components/updates/UpdateJourney';
import {
  clearUpdateNotice,
  publishUpdateNotice,
} from '../../components/updates/updatesEvents';
import {
  type ConnectedServerUpdateContext,
  coreUpdateScopeFromContext,
} from '../../hooks/useConnectedServerUpdateContext';
import {
  isArchiveInstall,
  SERVICE_UPDATE_IN_FLIGHT,
  serverIdentityMatchesView,
} from '../../lib/serverUpdateStatus';
import { describeStationFailure } from '../../utils/stationFailure';
import {
  ComparisonMessage,
  comparisonMetadata,
  deriveComparisonView,
  formatCheckTime,
  keptHomeDataLine,
  serverUpdateBadge,
  serviceProgressIsHistory,
  serviceUpdateDownload,
  serviceUpdateProgressLine,
  TechnicalDetails,
  UpdateChannelRow,
} from './coreUpdatePresentation';
import {
  ServerUpdateRestartConfirmation,
  ServerUpdateStageApply,
} from './ServerUpdateStageApply';

export const RESTART_STATUS_POLL_INTERVAL_MS = 1_500;
const SERVICE_UPDATE_POLL_INTERVAL_MS = 2_000;
/**
 * How long the card follows a service update it requested. Staging downloads
 * a release and a trial may take two start attempts plus a home backup, so
 * the bound is generous; past it the card says where to look instead.
 */
const SERVICE_UPDATE_FOLLOW_MS = 45 * 60 * 1000;

interface TrackedServiceUpdate {
  requestId: string;
  /** The connection (not the boot) it was requested on. */
  connectionScope: string;
  startedAt: number;
}

type RestartVerificationState =
  | { state: 'idle' }
  | { state: 'verifying' }
  | { state: 'verified'; build: string }
  | { state: 'failed' };

export function CoreUpdateCheck({
  active = true,
  apiBase,
  enabled = true,
  context,
  title = 'Server',
  headingId,
  alerts,
  details,
  downloadPolicy,
  compact = false,
}: {
  active?: boolean;
  apiBase: string;
  /**
   * Gated by the connected-server correlation (ConnectedServerUpdates):
   * the auto-check waits until the selected server's identity has settled
   * and it is reachable. A manual re-check still refetches.
   */
  enabled?: boolean;
  /**
   * The correlation context this card renders for. Optional only so legacy
   * direct mounts keep compiling: every production mount passes it, and the
   * apply offer is fail-closed without a matching answering identity either
   * way. Its secret-free scope keys the query cache and binds mutation and
   * restart state to the originating selection — including same-URL profile
   * changes, whose scope differs even when `apiBase` does not.
   */
  context?: ConnectedServerUpdateContext | null;
  /** The header's name for this server. */
  title?: ReactNode;
  /** Renders the title as the heading this id labels (Updates). */
  headingId?: string;
  /** Lines that need attention, shown under the header. */
  alerts?: ReactNode;
  /** Identity and install facts, folded into Details with the card's own. */
  details?: ReactNode;
  downloadPolicy?: ReactNode;
  /**
   * The Updates dialog's card: a one-row header, and `details` (only the
   * developer source disclosure there) shown as is instead of folded with
   * this card's identity facts, which the dialog copies as diagnostics.
   */
  compact?: boolean;
}) {
  const scopeKey = coreUpdateScopeFromContext(context);
  const [confirmApplyScope, setConfirmApplyScope] = useState<string | null>(
    null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Closing the owner or changing the connection or boot invalidates its confirmation.
  useEffect(() => setConfirmApplyScope(null), [active, apiBase, scopeKey]);
  // A service update restarts the server, so it outlives the boot-bound
  // scope above: it is followed per connection, and the progress it reads is
  // durable on the server whichever version answers.
  const connectionScope = `${apiBase}\u0000${context?.scopeKey ?? 'no-scope'}`;
  const [serviceUpdateRequest, setServiceUpdateRequest] =
    useState<TrackedServiceUpdate | null>(null);
  // When a followed update reached its outcome. The offer stays closed until
  // a check made after it answers, so the card never shows the pre-update
  // comparison's button beside the outcome.
  const [serviceOutcomeAt, setServiceOutcomeAt] = useState<number | null>(null);
  // The connection whose followed update ran out of time without an outcome
  // this card could read. Cleared by a new apply or a manual re-check.
  const [serviceFollowExpiredOn, setServiceFollowExpiredOn] = useState<
    string | null
  >(null);
  const [restartVerification, setRestartVerification] =
    useState<RestartVerificationState>({ state: 'idle' });
  const [selfUpdating, setSelfUpdating] = useState(false);
  const restartAttemptRef = useRef(0);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const restartDeadlineTimerRef = useRef<
    ReturnType<typeof setTimeout> | undefined
  >(undefined);
  const restartAbortRef = useRef<AbortController | undefined>(undefined);
  const restartTargetApiBaseRef = useRef(apiBase);
  const restartTargetScopeRef = useRef(scopeKey);
  // Update during render so a response from the old target cannot reach state
  // in the window before the change effect aborts its request.
  const renderedApiBaseRef = useRef(apiBase);
  renderedApiBaseRef.current = apiBase;
  const renderedScopeRef = useRef(scopeKey);
  renderedScopeRef.current = scopeKey;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  // The scope the in-flight POST belongs to; its completion is ignored once
  // the view has moved to another scope.
  const applyScopeRef = useRef(scopeKey);

  const {
    data: status,
    isFetching: checking,
    error: checkError,
    refetch: check,
    dataUpdatedAt,
  } = useCoreUpdateStatusQuery(
    apiBase,
    {
      // Auto-check on mount so freshness shows without a click (#1624). This
      // deliberately applies to EVERY install kind — the kind isn't knowable
      // before the first check — so a source checkout also fetches its remote
      // on Settings or Updates mount, bounded to once per staleTime window. The button
      // stays the explicit re-check. The caller may hold the auto-check until
      // server identity correlation has settled (see the `enabled` prop); a
      // held check is still refetchable by the button.
      enabled,
      staleTime: 5 * 60 * 1000,
    },
    context ? { scopeKey, assertCurrent: context.isCurrent } : undefined,
  );

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== undefined) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = undefined;
    }
  }, []);

  const clearRestartDeadlineTimer = useCallback(() => {
    if (restartDeadlineTimerRef.current !== undefined) {
      clearTimeout(restartDeadlineTimerRef.current);
      restartDeadlineTimerRef.current = undefined;
    }
  }, []);

  const cancelRestartVerification = useCallback(() => {
    restartAttemptRef.current += 1;
    clearRestartTimer();
    clearRestartDeadlineTimer();
    restartAbortRef.current?.abort();
    restartAbortRef.current = undefined;
  }, [clearRestartDeadlineTimer, clearRestartTimer]);

  useEffect(
    () => () => {
      // Abort an in-flight request on unmount; a late response must not update
      // an unmounted view.
      cancelRestartVerification();
    },
    [cancelRestartVerification],
  );

  const resetTransientState = useCallback(() => {
    cancelRestartVerification();
    setRestartVerification({ state: 'idle' });
    setSelfUpdating(false);
  }, [cancelRestartVerification]);

  useEffect(() => {
    if (restartTargetApiBaseRef.current !== apiBase) {
      // The render-time guard in `poll` rejects a response before this effect
      // runs; this effect also aborts the old network request promptly.
      resetTransientState();
      restartTargetApiBaseRef.current = apiBase;
    }
  }, [apiBase, resetTransientState]);

  // Scope binding: a selection change resets every displayed action state —
  // including same-URL profile changes, which change the scope without
  // changing `apiBase`. An obsolete completion must never present as the new
  // scope's state.
  useEffect(() => {
    if (restartTargetScopeRef.current !== scopeKey) {
      restartTargetScopeRef.current = scopeKey;
      resetTransientState();
    }
  }, [scopeKey, resetTransientState]);

  const verifyRestart = useCallback(
    (expected: CoreUpdateRestartExpectation) => {
      cancelRestartVerification();
      const attempt = restartAttemptRef.current;
      restartTargetApiBaseRef.current = apiBase;
      restartTargetScopeRef.current = scopeKey;
      const deadline = Date.parse(expected.deadlineAt);
      if (!Number.isFinite(deadline) || deadline <= Date.now()) {
        setRestartVerification({ state: 'failed' });
        return;
      }
      setRestartVerification({ state: 'verifying' });

      const failVerification = () => {
        if (
          restartAttemptRef.current !== attempt ||
          restartTargetApiBaseRef.current !== apiBase ||
          restartTargetScopeRef.current !== scopeKey
        ) {
          return;
        }
        clearRestartTimer();
        clearRestartDeadlineTimer();
        restartAbortRef.current?.abort();
        restartAbortRef.current = undefined;
        setRestartVerification({ state: 'failed' });
      };

      const schedulePoll = () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          failVerification();
          return;
        }
        restartTimerRef.current = setTimeout(
          () => void poll(),
          Math.min(RESTART_STATUS_POLL_INTERVAL_MS, remaining),
        );
      };

      const poll = async (): Promise<void> => {
        if (Date.now() >= deadline) return failVerification();
        const controller = new AbortController();
        restartAbortRef.current = controller;
        let restartStatus: Awaited<
          ReturnType<typeof requestCoreUpdateRestartStatus>
        > | null = null;
        try {
          restartStatus = await requestCoreUpdateRestartStatus(
            apiBase,
            controller.signal,
          );
        } catch {
          // The hand-off makes an unreachable server ordinary. The separate
          // authoritative deadline bounds retry rather than treating it well.
        } finally {
          if (restartAbortRef.current === controller) {
            restartAbortRef.current = undefined;
          }
        }
        if (
          restartAttemptRef.current !== attempt ||
          renderedApiBaseRef.current !== apiBase ||
          renderedScopeRef.current !== scopeKey
        ) {
          return;
        }
        if (Date.now() >= deadline) return failVerification();
        if (!restartStatus) return schedulePoll();
        if (
          restartStatus.status === 'unavailable' ||
          restartStatus.expectedHash !== expected.expectedHash ||
          restartStatus.expectedInstanceId !== expected.expectedInstanceId ||
          restartStatus.deadlineAt !== expected.deadlineAt
        ) {
          return failVerification();
        }
        if (restartStatus.status !== 'pending' && !restartStatus.resolvedAt) {
          return failVerification();
        }
        if (restartStatus.status === 'verified') {
          clearRestartTimer();
          clearRestartDeadlineTimer();
          // S14: only the detached server watchdog's correlated durable
          // verdict can confirm the new server — never the POST acceptance.
          setRestartVerification({
            state: 'verified',
            build: restartStatus.expectedHash,
          });
          void check();
          return;
        }
        if (restartStatus.status === 'failed') return failVerification();
        schedulePoll();
      };

      restartDeadlineTimerRef.current = setTimeout(
        failVerification,
        deadline - Date.now(),
      );
      void poll();
    },
    [
      apiBase,
      cancelRestartVerification,
      check,
      clearRestartDeadlineTimer,
      clearRestartTimer,
      scopeKey,
    ],
  );

  const updateMutation = useApplyCoreUpdateMutation(apiBase, {
    onSuccess: (data) => {
      // A completion from a superseded scope is ignored: the selection this
      // POST was started from no longer owns the view.
      if (applyScopeRef.current !== scopeRef.current) return;
      if (data.success && data.serviceUpdate) {
        // Queued for the service's launcher (#2675 D3): its progress, not
        // this acceptance, says what happened.
        setServiceFollowExpiredOn(null);
        setServiceUpdateRequest({
          requestId: data.serviceUpdate.requestId,
          connectionScope,
          startedAt: Date.now(),
        });
      } else if (data.success && data.updating) {
        // Git-based self-update accepted: the installer rebuilds from source
        // in the background over minutes and relaunches the app when done.
        // This process keeps serving the OLD build until that relaunch, so
        // the card shows the persistent rebuilding state and marks its cached
        // comparison historical until a person re-checks or the scope moves.
        setSelfUpdating(true);
        void check();
      } else if (data.success && data.restarting) {
        if (data.restart) {
          verifyRestart(data.restart);
        } else {
          setRestartVerification({ state: 'failed' });
        }
      } else if (data.success) {
        // S12 ("Server update started.") is deliberately NOT rendered here.
        // Plain acceptance immediately refetches, and the settled refetch IS
        // the honest answer (fresh comparison facts, S2 during the wait); a
        // "started" line would either never render — hidden behind the
        // in-flight fetch and cleared on settle, the defect the review caught
        // — or linger beside fresh facts as a stale start-claim. A start is
        // only worth a persistent line when nothing observable follows it
        // (the updating rebuild above, the restarting verification below).
        void check();
      }
    },
  });

  const restartStateMatchesTarget =
    restartTargetApiBaseRef.current === apiBase &&
    restartTargetScopeRef.current === scopeKey;
  const restarting =
    restartVerification.state === 'verifying' && restartStateMatchesTarget;
  const restartFailed =
    restartVerification.state === 'failed' && restartStateMatchesTarget;
  const verifiedBuild =
    restartVerification.state === 'verified' && restartStateMatchesTarget
      ? restartVerification.build
      : null;

  // A stale scope (another selection, or a server that stopped answering)
  // turns whatever is cached into history: labeled as such, never actionable.
  // An accepted background rebuild does the same: the server keeps serving
  // the OLD build until its relaunch, so cached facts are history too.
  const scopeStale = context
    ? !context.isCurrent() || context.reachability !== 'connected'
    : false;
  const comparisonSuperseded = scopeStale || selfUpdating;

  const view = status ? deriveComparisonView(status, checkError) : null;

  const trackedServiceUpdate =
    serviceUpdateRequest?.connectionScope === connectionScope
      ? serviceUpdateRequest
      : null;
  const reportedServiceUpdate =
    status?.installKind === 'archive-service'
      ? status.serviceUpdate
      : undefined;
  // #3851: a server that takes separate download and restart requests
  // pushes its update state; the card reads it instead of the one-click
  // offer's snapshot.
  const stagedFlow =
    status?.installKind === 'archive-service' && status.stagedUpdates === true;
  const { data: serverUpdateState, refetch: refetchServerUpdateState } =
    useServerUpdateStateQuery(apiBase, {
      enabled: stagedFlow,
    });
  const pushedProgress =
    stagedFlow && serverUpdateState?.supported
      ? serverUpdateState.progress
      : undefined;
  const serviceProgressQuery = useServiceUpdateProgressQuery(apiBase, {
    enabled:
      trackedServiceUpdate !== null ||
      (!!reportedServiceUpdate &&
        SERVICE_UPDATE_IN_FLIGHT.has(reportedServiceUpdate.state)),
    scopeKey: connectionScope,
    refetchInterval: (progress) => {
      if (!progress || SERVICE_UPDATE_IN_FLIGHT.has(progress.state)) {
        return SERVICE_UPDATE_POLL_INTERVAL_MS;
      }
      // A finished record from an earlier update is not this one's outcome.
      if (
        trackedServiceUpdate &&
        (!('requestId' in progress) ||
          progress.requestId !== trackedServiceUpdate.requestId)
      ) {
        return SERVICE_UPDATE_POLL_INTERVAL_MS;
      }
      return false;
    },
  });
  // Keep the poll authoritative for action eligibility and follow-up.
  const polled = serviceProgressQuery.data;
  const serviceProgress =
    (trackedServiceUpdate && polled) ||
    (pushedProgress ?? polled ?? reportedServiceUpdate);

  const displayProgress = restartPresentation(
    serviceProgress,
    pushedProgress,
    polled,
    trackedServiceUpdate?.requestId,
  );
  const serviceUpdateInFlight =
    !!serviceProgress && SERVICE_UPDATE_IN_FLIGHT.has(serviceProgress.state);
  const trackedOutcome =
    trackedServiceUpdate &&
    serviceProgressQuery.data &&
    !SERVICE_UPDATE_IN_FLIGHT.has(serviceProgressQuery.data.state) &&
    'requestId' in serviceProgressQuery.data &&
    serviceProgressQuery.data.requestId === trackedServiceUpdate.requestId;
  // The tracked update finished: stop following it and re-check, so the
  // versions shown are the ones the service now runs.
  const resetApply = updateMutation.reset;
  useEffect(() => {
    if (!trackedOutcome) return;
    setServiceUpdateRequest(null);
    setServiceOutcomeAt(Date.now());
    // The accepted POST is history now: nothing about it may style the offer.
    resetApply();
    void check();
    // The pushed state was cached before the restart, and the server that
    // answers now may never have pushed: read it again, or the card falls
    // back to the pre-restart `staged` line.
    if (stagedFlow) void refetchServerUpdateState();
  }, [trackedOutcome, check, resetApply, stagedFlow, refetchServerUpdateState]);
  const awaitingOutcomeRecheck =
    serviceOutcomeAt !== null && dataUpdatedAt <= serviceOutcomeAt;
  // A timer, not a render-time clock read: once polling stops nothing else
  // re-renders the card, and a followed request that ends in a state it
  // cannot correlate (idle, unavailable, another request) would otherwise
  // be followed forever. Expiry stops following whatever the state.
  useEffect(() => {
    if (!trackedServiceUpdate) return;
    const timer = setTimeout(
      () => {
        setServiceUpdateRequest(null);
        setServiceFollowExpiredOn(trackedServiceUpdate.connectionScope);
      },
      Math.max(
        0,
        trackedServiceUpdate.startedAt + SERVICE_UPDATE_FOLLOW_MS - Date.now(),
      ),
    );
    return () => clearTimeout(timer);
  }, [trackedServiceUpdate]);
  const serviceFollowExpired = serviceFollowExpiredOn === connectionScope;
  // For the host command: the answering server's instance, else the view's.
  const serviceInstance =
    status?.serverIdentity?.instanceId ?? context?.identity?.instanceId;
  const statusCommand = `station service status --instance=${serviceInstance ?? '<instance>'}`;
  const serviceProgressLine = displayProgress
    ? serviceUpdateProgressLine(displayProgress)
    : null;

  // Apply-offer gating: current scope, successful comparison, explicit
  // supported method, non-diverged checkout, and the answering server's
  // identity matching the identity this view correlated. Unknown methods and
  // servers that cannot state an identity never render an apply button.
  const identityMatches = status
    ? serverIdentityMatchesView(status, context?.identity)
    : false;
  const behind = status?.behind ?? 0;
  const ahead = status?.ahead ?? 0;
  // A failed refresh must not keep an actionable old offer alive on top of
  // cached facts: `!checkError` (and the failed-check view) closes the gate.
  const canApplyCheckout =
    !!status &&
    view?.kind === 'checkout' &&
    status.applyMethod === 'git-pull' &&
    behind > 0 &&
    ahead === 0;
  // A launcher-run archive (#2675 D3): a verified newer release, and no
  // update already under way.
  const canApplyServiceUpdate =
    !!status &&
    view?.kind === 'release' &&
    status.installKind === 'archive-service' &&
    status.applyMethod === 'service-update' &&
    status.releaseCheck === 'verified' &&
    !!status.latestVersion &&
    !serviceUpdateInFlight &&
    serviceProgress?.state !== 'needs-operator' &&
    !trackedServiceUpdate &&
    !awaitingOutcomeRecheck;
  const canApply =
    !!status &&
    !comparisonSuperseded &&
    !checkError &&
    identityMatches &&
    // The server refuses to apply under the installed service (#2674); any
    // stated refusal — including a code this client does not know — closes
    // the offer, and the reason below says what to do instead.
    !status.selfUpdateUnavailableReason &&
    status.updateAvailable &&
    (canApplyCheckout || canApplyServiceUpdate);
  const applyRefusal =
    (status?.applyMethod === 'git-pull' ||
      (status && isArchiveInstall(status))) &&
    status.updateAvailable &&
    !comparisonSuperseded
      ? (status.selfUpdateUnavailableReason ?? null)
      : null;

  const technicalDisclosure =
    view && (view.kind === 'refusal' || view.kind === 'failed-check') ? (
      <TechnicalDetails
        message={checkError ? null : status?.message}
        detail={
          checkError
            ? (checkError as Error).message
            : (status?.technicalDetail ?? null)
        }
      />
    ) : null;

  const historicalTime = formatCheckTime(dataUpdatedAt);

  const unreachable =
    !!context &&
    context.reachability !== 'connected' &&
    context.reachability !== 'checking';
  const hasStagedUpdateCapability =
    stagedFlow &&
    !!serverUpdateState?.supported &&
    identityMatches &&
    !comparisonSuperseded;
  const showStageApply =
    hasStagedUpdateCapability &&
    !trackedServiceUpdate &&
    !awaitingOutcomeRecheck;
  const badge = serverUpdateBadge({
    view,
    status,
    progress: displayProgress,
    unreachable,
    // This card's own followed update polls through the restart disconnect
    // (which reads as a stale scope), so its progress still counts.
    superseded:
      comparisonSuperseded && !(trackedServiceUpdate && serviceUpdateInFlight),
    updating: restarting || selfUpdating,
    restartOffered: showStageApply,
  });
  // The version an update moves to: a downloaded release first, else a
  // verified newer one. A superseded comparison offers neither, and a staged
  // release counts only while Restart is offered for it.
  const stagedVersion =
    showStageApply && serviceProgress?.state === 'staged'
      ? serviceProgress.version
      : null;
  const targetVersion = comparisonSuperseded
    ? null
    : (stagedVersion ??
      (view?.kind === 'release' &&
      status?.releaseCheck === 'verified' &&
      status.updateAvailable
        ? (status.latestVersion ?? null)
        : null));
  const download = displayProgress
    ? serviceUpdateDownload(displayProgress)
    : null;
  const downloadNoticeId = useId();
  const downloadPercent = !comparisonSuperseded ? download?.percent : undefined;
  const downloadText = !comparisonSuperseded ? download?.text : undefined;
  useEffect(() => {
    if (downloadPercent === undefined || !downloadText) return;
    publishUpdateNotice({
      id: downloadNoticeId,
      target: 'server',
      message: 'Downloading server update',
      summaryOnly: true,
      progress: {
        percent: downloadPercent,
        text: downloadText,
        label: 'Downloading server update',
      },
    });
    return () => clearUpdateNotice(downloadNoticeId);
  }, [downloadNoticeId, downloadPercent, downloadText]);
  // Where the progress line goes: a measured download is the bar, finished
  // history is Details, and a staged release has no line. While Restart is
  // offered the header's badge and version carry it; otherwise (a mismatched
  // identity or a superseded comparison) the card claims nothing about it.
  const progressHistory =
    !!displayProgress && serviceProgressIsHistory(displayProgress);
  const showProgressLine =
    !!serviceProgressLine &&
    !download &&
    displayProgress?.state !== 'staged' &&
    !progressHistory;
  // The header states the running version and the target; Details does not
  // repeat them.
  const detailMetadata = status
    ? comparisonMetadata(status).filter(
        ({ label, value }) =>
          !(label === 'Version' && value === status.currentVersion) &&
          !(label === 'Latest release' && value === targetVersion),
      )
    : [];
  const methodHint = stagedFlow
    ? 'Checks the signed release manifest. Download verifies it; Restart keeps this version if it fails.'
    : status?.applyMethod === 'service-update'
      ? 'Checks the signed release manifest. Updating verifies and tries it, keeping this version on failure.'
      : status && isArchiveInstall(status)
        ? 'Checks this install’s signed release manifest.'
        : status?.applyMethod === 'self-update'
          ? 'Rebuilds from this machine’s source checkout and restarts the app.'
          : status?.applyMethod === 'reinstall'
            ? 'Compares this install’s build stamp against its configured source ref.'
            : status?.installKind === 'source-checkout'
              ? 'Pulls from the git remote, then restarts the server.'
              : 'Checks the connected server. Desktop app updates use the app’s signed update channel.';

  const manifestUnavailable =
    !comparisonSuperseded &&
    view?.kind === 'release' &&
    status?.releaseCheck === 'not-recorded';
  const checkButton = manifestUnavailable ? null : (
    <Button
      onClick={() => {
        // A re-check is also the recovery path out of a failed background
        // self-update: clear the updating state so the fresh result (still
        // behind = the update failed) is visible instead of a frozen
        // "Updating…".
        resetTransientState();
        setServiceFollowExpiredOn(null);
        check();
      }}
      disabled={checking}
    >
      {checking
        ? status
          ? 'Re-checking…'
          : 'Checking…'
        : 'Check for server updates'}
    </Button>
  );

  return (
    <div className="server-update content-stack">
      <StatusSummary
        compact={compact}
        title={title}
        headingId={headingId}
        badge={badge}
        current={status?.currentVersion}
        target={targetVersion}
        checkedAt={!comparisonSuperseded ? dataUpdatedAt : null}
      />
      {alerts}
      {serviceUpdateRequest && (
        <UpdateJourney
          key={serviceUpdateRequest.requestId}
          active={active && !!trackedServiceUpdate && !!context?.isCurrent()}
          progress={
            displayProgress?.state === 'updating' &&
            displayProgress.requestId === serviceUpdateRequest.requestId
              ? displayProgress
              : undefined
          }
        />
      )}
      {/*
        6-OPS-44: a re-check must not delete what is already known. A `git
        ls-remote` against a cold remote took ~30 s in the audit, and for that
        whole window the card replaced its facts with one disabled "Checking…"
        — so the user lost the answer they already had in order to be told an
        answer was coming. `isFetching` covers both the first read and every
        refresh; only the first has nothing to preserve.
      */}
      {checking && !status && (
        // The wait's name rides the skeleton's label (state-primitives gate):
        // S1 is the sentence, the skeleton is the region-shaped wait.
        <SkeletonBlock
          count={1}
          label="Checking the connected server’s update source"
        />
      )}
      {checking && status && (
        <div className="settings__update-meta">
          <span>
            Checking again. Showing the result from{' '}
            {historicalTime ?? 'an earlier check'}.
          </span>
        </div>
      )}
      {applyRefusal && (
        <div className="settings__update-msg settings__update-msg--warning">
          Server update cannot be applied from here: {applyRefusal}.
        </div>
      )}
      {download && (
        <div className="server-update__progress">
          <div
            role="progressbar"
            aria-label="Downloading the update"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={download.percent}
            aria-valuetext={`${download.text} (${download.percent}%)`}
          >
            <Progress value={download.percent} />
          </div>
          <span className="server-update__progress-text">{download.text}</span>
        </div>
      )}
      {showProgressLine && serviceProgressLine && (
        <div
          className={`settings__update-msg${
            serviceProgressLine.tone === 'muted'
              ? ''
              : ` settings__update-msg--${serviceProgressLine.tone}`
          }`}
          role="status"
        >
          {serviceProgressLine.text}
        </div>
      )}
      {status?.keptHomeData && (
        <div className="settings__update-msg">
          {keptHomeDataLine(status.keptHomeData)}
        </div>
      )}
      {serviceUpdateInFlight &&
        !serviceFollowExpired &&
        serviceProgressQuery.isError && (
          <div className="settings__update-msg">
            The server is not answering while it restarts. Still waiting for the
            update’s outcome… If it stays unreachable, see the update on the
            host with "{statusCommand}": a service whose update could not be
            rolled back runs no Station until an operator acts.
          </div>
        )}
      {serviceFollowExpired && (
        <div className="settings__update-msg settings__update-msg--warning">
          This card stopped following the update without reading its outcome.
          See it on the host with "{statusCommand}", then check for server
          updates again.
        </div>
      )}
      {restarting && (
        <div className="settings__update-msg settings__update-msg--warning">
          Server restart started. Verifying the expected build…
        </div>
      )}
      {restartFailed && (
        <div className="settings__update-msg settings__update-msg--warning">
          Could not verify the expected server after restart. View update
          details.
        </div>
      )}
      {verifiedBuild && (
        <div className="settings__update-msg settings__update-msg--success">
          Server update verified: {verifiedBuild}.
        </div>
      )}
      {selfUpdating && (
        <div className="settings__update-msg settings__update-msg--warning">
          Updating — Station is rebuilding from source and will restart when
          complete.
        </div>
      )}
      {updateMutation.error && (
        <div className="settings__update-msg settings__update-msg--error">
          {describeStationFailure(updateMutation.error).body}
        </div>
      )}
      {comparisonSuperseded && status && historicalTime && (
        <div className="settings__update-msg">
          Last checked {historicalTime}. This result may be outdated.
        </div>
      )}
      {/* A superseded comparison (stale scope or an accepted rebuild serving
        the old build) never speaks with a current voice: the historical line
        above replaces every derived state claim. */}
      {view && !comparisonSuperseded && <ComparisonMessage view={view} />}
      {technicalDisclosure}
      {showStageApply && serverUpdateState ? (
        <ServerUpdateStageApply
          key={connectionScope}
          active={active}
          apiBase={apiBase}
          state={serverUpdateState}
          latestVersion={status?.latestVersion ?? null}
          canDownload={canApply}
          secondaryAction={checkButton}
          onRequested={(requestId) => {
            applyScopeRef.current = scopeRef.current;
            setServiceFollowExpiredOn(null);
            setServiceUpdateRequest({
              requestId,
              connectionScope,
              startedAt: Date.now(),
            });
          }}
        />
      ) : (
        <ActionRow
          overflowLabel="More server update actions"
          secondary={checkButton}
          primary={
            canApply && !stagedFlow ? (
              <Button
                variant="primary"
                onClick={() => {
                  setConfirmApplyScope(scopeKey ?? 'unscoped');
                }}
                disabled={updateMutation.isPending || restarting}
              >
                {restarting || updateMutation.isPending
                  ? 'Updating…'
                  : canApplyServiceUpdate
                    ? 'Update server'
                    : 'Update server checkout'}
              </Button>
            ) : undefined
          }
        />
      )}
      {active &&
        confirmApplyScope === (scopeKey ?? 'unscoped') &&
        canApply &&
        !stagedFlow && (
          <ServerUpdateRestartConfirmation
            apiBase={apiBase}
            version={status?.latestVersion ?? 'the checked server version'}
            mode={canApplyServiceUpdate ? 'service-update' : 'checkout'}
            pending={updateMutation.isPending}
            onLater={() => setConfirmApplyScope(null)}
            onRestartNow={() => {
              applyScopeRef.current = scopeRef.current;
              updateMutation.mutate();
              setConfirmApplyScope(null);
            }}
          />
        )}
      {hasStagedUpdateCapability && downloadPolicy}
      {compact ? (
        details
      ) : (
        <details className="settings__update-technical server-update__details">
          <summary>Details</summary>
          {details}
          {status && <UpdateChannelRow status={status} />}
          {detailMetadata.length > 0 && (
            <div className="settings__update-meta">
              {detailMetadata.map(({ label, value }, index) => (
                <span key={`${label}-${value}`}>
                  {index > 0 && '· '}
                  {label}: {value}
                </span>
              ))}
            </div>
          )}
          {progressHistory && serviceProgressLine && (
            <p className="settings__field-hint">{serviceProgressLine.text}</p>
          )}
          {!manifestUnavailable && (
            <p className="settings__field-hint">{methodHint}</p>
          )}
        </details>
      )}
    </div>
  );
}
