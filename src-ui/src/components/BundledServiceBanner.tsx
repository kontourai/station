import { useEffect } from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../contexts/banner-store';
import { requestTroubleshoot } from '../lib/troubleshootEvents';
import type { BundledServerStatus } from '../platform/native';
import {
  UNVERIFIED_HOST_LABEL,
  unverifiedHostRunning,
} from '../platform/native/developerHost';

/** Post-boot desktop local-owner state: informative and actionable, never a gate. */
export default function BundledServiceBanner({
  status,
  onRestart,
  onOpenConnections,
}: {
  status: BundledServerStatus | null;
  onRestart: () => void;
  onOpenConnections: () => void;
}) {
  // #6025: an unverified local-checkout host is always labelled while it
  // runs, including with Developer tools hidden. A label only: its controls
  // and diagnostics stay behind Developer tools.
  useEffect(() => {
    let current = true;
    let shown = false;
    void unverifiedHostRunning().then((running) => {
      if (!current || !running) return;
      shown = true;
      bannerStore.present({
        id: BANNER_IDS.unverifiedHost,
        priority: BANNER_PRIORITY.info,
        tone: 'warning',
        badge: UNVERIFIED_HOST_LABEL,
        message:
          'This Station runs a host from a local checkout. It is not signed or verified.',
        ariaLive: 'off',
      });
    });
    return () => {
      current = false;
      if (shown) bannerStore.dismiss(BANNER_IDS.unverifiedHost);
    };
  }, []);
  useEffect(() => {
    const phase = status?.phase;
    if (!phase || phase === 'running') {
      bannerStore.dismiss(BANNER_IDS.bundledService);
      return;
    }
    // A durable service owning this home is NOT "your local Station stopped"
    // (archive#3079). That state became reachable when the supervisor began
    // publishing liveness (#3064), and the host already narrates it
    // accurately — this component was discarding that narration for
    // `stopped` and substituting a generic line, then offering a Restart
    // button that can only return an error, because restart_bundled_server
    // correctly refuses for a non-sidecar owner.
    const serviceOwnsHome = status.ownership === 'service';
    // A durable service owning this home is the steady state the user
    // INSTALLED, not a notice (archive#3476). The desktop's own sidecar is
    // never `running` in that configuration — that is the point of it — so
    // the `running` dismiss above could never fire and this banner sat
    // permanently across the top of the window, in the *transient* band,
    // narrating a healthy deliberate configuration. Its only action, "Manage
    // Stations", is the header connection chip, which is always on screen and
    // says which Station this is; nothing is lost by staying quiet.
    //
    // `failed` is excluded: no producer emits it with this ownership today
    // (`attached_service_status` hardcodes `stopped`), but a service owner
    // that DID fail is a fault, and this fix removes noise, not faults.
    if (serviceOwnsHome && phase !== 'failed') {
      bannerStore.dismiss(BANNER_IDS.bundledService);
      return;
    }
    // Two different questions, and conflating them was the first version's
    // defect. `serviceOwnsHome` decides what to SAY. What to OFFER depends
    // on whether the sidecar owns the home, because restart_bundled_server
    // refuses for any owner that is not the sidecar — and `none` is such an
    // owner. `none` is reachable and ordinary: ambiguous registry, untrusted
    // registry, a second Desktop that lost the atomic claim. In that state
    // the old code rendered "Local Station stopped" over a button whose
    // error string is discarded by the caller, so clicking it did visibly
    // nothing at all.
    // Ownership AND reachability. A fail-closed home (wrong schema version)
    // accepts the restart call and deterministically fails again, under a
    // message that literally reads "Restarting cannot fix this" — the fix's
    // own principle, one condition short of where it applies.
    const canRestart = status.ownership === 'sidecar' && !status.failClosed;
    const stoppedMessage =
      status.message ||
      (canRestart
        ? 'Local Station stopped. Restart it to use local server actions.'
        : 'Local Station is unavailable.');
    const message =
      phase === 'failed'
        ? [
            stoppedMessage,
            // ONLY for a non-sidecar owner. There `detail` is a curated
            // sentence naming why ownership could not be established, and
            // dropping it was the same narration-discarding defect this
            // component was fixed for. On the SIDECAR crash path the host
            // puts the last 16 lines of the child's stderr in this field —
            // stack traces, log lines, absolute home paths — and the banner
            // has no clamp, so appending it there would paste a crash dump
            // into chrome. Two producers, one field, different kinds of
            // thing.
            status.ownership === 'sidecar' ? null : status.detail,
          ]
            .filter(Boolean)
            .join(' ')
        : phase === 'stopped'
          ? stoppedMessage
          : phase === 'starting'
            ? 'Starting Station on this device. Settings and saved Stations remain available.'
            : 'Restarting Station on this device. Settings and saved Stations remain available.';
    bannerStore.present({
      id: BANNER_IDS.bundledService,
      occurrence: `${status.ownership}:${phase}`,
      priority:
        phase === 'failed'
          ? BANNER_PRIORITY.connectionBlocking
          : BANNER_PRIORITY.connectionTransient,
      tone: phase === 'failed' ? 'error' : 'info',
      badge: serviceOwnsHome
        ? 'Service owns this home'
        : // 'none' is not "stopped": in the ambiguous-registry case a service
          // may well be running, and nothing here observed it either way.
          // Asserting a state nothing computed is the defect #3079 was filed
          // about — the fix had removed it from the message and left it in
          // the badge directly above.
          status.ownership === 'none'
          ? 'Local owner unresolved'
          : phase === 'failed'
            ? 'Local Station stopped'
            : 'Local Station',
      message,
      dismissible: phase !== 'failed',
      dismissAriaLabel: 'Dismiss local Station notice',
      ariaLive: 'polite',
      actions: [
        // Restart only when the SIDECAR owns the home. The command fails
        // closed for every other owner, so the button's only possible
        // outcome is an error string — and the caller discards it, so the
        // user sees nothing happen. Gating on `!serviceOwnsHome` left it
        // rendered for `none`, where it is equally dead.
        ...(canRestart
          ? [
              {
                label: 'Restart Station',
                closesDetails: true,
                onClick: onRestart,
              },
            ]
          : []),
        {
          label: 'Manage Stations',
          closesDetails: true,
          variant: 'secondary',
          onClick: onOpenConnections,
        },
        // #4470: a stopped or failed local Station can be diagnosed. Offered
        // when Restart is not, which keeps the row at two actions (#3045) and
        // covers the case the banner has no fix for. With no Station to
        // prepare a run on, the start flow falls back to Report a problem and
        // `station triage`.
        ...(!canRestart && (phase === 'failed' || phase === 'stopped')
          ? [
              {
                label: 'Troubleshoot',
                closesDetails: true,
                variant: 'secondary' as const,
                onClick: () =>
                  requestTroubleshoot({
                    code: `local-station-${phase}`,
                    message,
                  }),
              },
            ]
          : []),
      ],
    });
    return () => bannerStore.dismiss(BANNER_IDS.bundledService);
  }, [onOpenConnections, onRestart, status]);

  return null;
}
