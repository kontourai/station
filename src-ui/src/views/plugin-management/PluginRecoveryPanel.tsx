import {
  permissionTier,
  pluginLifecycleUnapplied,
} from '@kontourai/station-contracts/plugin';
import {
  usePluginRecoveryMutation,
  usePluginRecoveryPreviewQuery,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { DetailHeader } from '../../components/DetailHeader';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { ResponsiveSurfaceActions } from '../../components/ResponsiveDialogSurface';
import { usePermissions } from '../../core/PermissionManager';
import { namePermission } from '../../core/permission-vocabulary';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  ConfirmInterruptedChange,
  UNCONFIRMED_CHANGE,
} from './ConfirmInterruptedChange';
import { PluginRegistryTrustSection } from './PluginRegistryTrustSection';
import {
  installedDependencyPermissions,
  type PluginMessage,
  type ReadyPlugin,
} from './types';
import { consentFailureMessage, recoveryStoppedNotice } from './view-utils';

/** How often an activating row is read again. */
export const ACTIVATION_POLL_INTERVAL_MS = 2000;
/** Any other state changes when a person or another Station acts, so slower. */
export const STATUS_POLL_INTERVAL_MS = 10_000;
/** The server's activation deadline is 10 seconds; this is that plus margin. */
export const ACTIVATION_POLL_CEILING_MS = 15_000;

/** What the plugin may do, in words, and what it needs. */
function ReviewedAccess({
  basis,
}: {
  basis: {
    permissions: { required: readonly string[] };
    dependencies: readonly { id: string }[];
  };
}) {
  return (
    <>
      <p>
        Permissions:{' '}
        {basis.permissions.required.map(namePermission).join(', ') || 'None'}
      </p>
      <p>
        Dependencies:{' '}
        {basis.dependencies.map((dependency) => dependency.id).join(', ') ||
          'None'}
      </p>
    </>
  );
}

export function PluginRecoveryPanel({
  plugin,
  message,
  onRemove,
  onOutcome,
}: {
  plugin: ReadyPlugin;
  /** The view's latest outcome, e.g. the install that left this row pending. */
  message?: PluginMessage | null;
  onRemove(name: string): void;
  /**
   * The outcome of a recovery that activated the plugin. The panel unmounts
   * as soon as the plugin reads ready, so its own notice would never show.
   */
  onOutcome?(message: PluginMessage): void;
}) {
  const preview = usePluginRecoveryPreviewQuery(plugin.name, {
    enabled: false,
  });
  const recovery = usePluginRecoveryMutation();
  const queries = useQueryClient();
  const { requestConsent, requestInstallConsent } = usePermissions();
  const [reviewedRevision, setReviewedRevision] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const busy = useRef(false);
  const activating = plugin.activationInFlight === true;
  // Off because Station ended partway through removing or updating it. The
  // same retained-code recovery reinstalls it.
  const interrupted = plugin.changeInterrupted === true;
  // The same, but Station cannot prove that the other Station ended. Only a
  // person can say so, and only then are the two ways out offered.
  const unconfirmed = interrupted ? undefined : plugin.changeUnconfirmed;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const pending =
    interrupted ||
    (plugin.installationReadiness?.state === 'pending' && !activating);
  const [pollExpired, setPollExpired] = useState(false);
  const queriesRef = useRef(queries);
  queriesRef.current = queries;
  // Read after the consent prompt: an install or recover begun elsewhere can
  // turn this row into an activating one while the person is deciding.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const basis =
    pending && preview.data?.recoveryRevision === reviewedRevision
      ? preview.data
      : undefined;
  async function review() {
    setReviewedRevision(undefined);
    setNotice(undefined);
    const result = await preview.refetch();
    if (result.data && !result.error)
      setReviewedRevision(result.data.recoveryRevision);
  }
  // A pending row is a plugin whose activation was stopped; nothing resumes
  // it, so the review that recovers it is loaded straight away. It is a read:
  // recovering still takes the person's explicit decision below. An activating
  // row gets no review: that activation finishes by itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per change of state (the panel is keyed by plugin name).
  useEffect(() => {
    // A review loaded before an activation is not reused after it: leaving
    // pending drops it, and returning to pending loads a fresh one.
    if (pending) void review();
    else setReviewedRevision(undefined);
  }, [pending]);
  // Every state this panel shows can end without anything done here: an
  // activation settles, another Station finishes, another window recovers the
  // plugin. So the panel reads the list again by itself while it is open:
  // often while an activation should settle, seldom otherwise.
  const settling = activating && !pollExpired;
  useEffect(() => {
    const poll = setInterval(
      () =>
        void queriesRef.current.invalidateQueries({ queryKey: ['plugins'] }),
      settling ? ACTIVATION_POLL_INTERVAL_MS : STATUS_POLL_INTERVAL_MS,
    );
    return () => clearInterval(poll);
  }, [settling]);
  // The server stops an activation at its 10-second deadline, so well past
  // that the row says it is taking longer.
  useEffect(() => {
    if (!activating) {
      setPollExpired(false);
      return;
    }
    const late = setTimeout(
      () => setPollExpired(true),
      ACTIVATION_POLL_CEILING_MS,
    );
    return () => clearTimeout(late);
  }, [activating]);
  async function recover() {
    if (busy.current || !basis) return;
    busy.current = true;
    let approved = false;
    try {
      approved = await requestInstallConsent(
        plugin.name,
        plugin.displayName || plugin.name,
        [
          ...basis.permissions.pendingConsent,
          ...basis.dependencies.flatMap((dependency) =>
            dependency.consent.permissions.map((permission) => ({
              permission,
              tier: permissionTier(permission),
              dependency: dependency.id,
            })),
          ),
        ],
        { action: interrupted ? 'reinstall' : 'recover' },
      );
      if (!approved || !pendingRef.current) return;
      const result = await recovery.mutateAsync({
        name: plugin.name,
        recoveryRevision: basis.recoveryRevision,
        consent: {
          contentDigest: basis.contentDigest,
          registryTrustRevision: basis.registryTrustRevision,
          grantRevision: basis.grantRevision,
          permissions: basis.permissions.required,
          dependencies: basis.dependencies.map((dependency) => dependency.id),
          dependencyApprovals: basis.dependencies.map(({ id, consent }) => ({
            id,
            ...consent,
          })),
        },
      });
      const unapplied = pluginLifecycleUnapplied(result);
      if (unapplied) {
        setNotice(
          unapplied.kind === 'activation' && unapplied.recovery === 'none'
            ? 'Recovery was saved; Station finishes applying it in the background.'
            : recoveryStoppedNotice(unapplied),
        );
        return;
      }
      // Active now, so the trusted host approval it still owes can be
      // recorded: ask for it here, as a completed install does, rather than
      // leave the plugin's server code off until someone finds the request.
      const name = plugin.displayName || plugin.name;
      const done = `${name} was ${interrupted ? 'installed again' : 'recovered'}`;
      let outcome: PluginMessage | undefined;
      const owed = result.permissions?.pendingConsent ?? [];
      if (owed.length > 0 && !(await requestConsent(plugin.name, name, owed)))
        outcome = { type: 'error', text: consentFailureMessage(name, owed) };
      for (const dependency of installedDependencyPermissions(result) ?? []) {
        if (outcome) break;
        if (dependency.pendingConsent.length === 0) continue;
        if (
          !(await requestConsent(
            dependency.id,
            dependency.id,
            dependency.pendingConsent,
          ))
        )
          outcome = {
            type: 'error',
            text: consentFailureMessage(
              `Dependency ${dependency.id}`,
              dependency.pendingConsent,
            ),
          };
      }
      // The row still reads "Needs recovery" until the list is read again, so
      // say it is active only once the page around the message agrees.
      await queries.invalidateQueries({ queryKey: ['plugins'] });
      const active = queries
        .getQueriesData<unknown>({ queryKey: ['plugins'] })
        .some(
          ([, rows]) =>
            Array.isArray(rows) &&
            rows.some(
              (row) =>
                row?.name === plugin.name &&
                row.installationReadiness?.state === 'ready',
            ),
        );
      outcome ??= {
        type: 'success',
        text: active
          ? `${done} and is active.`
          : `${done}. This page shows when it is active.`,
      };
      if (onOutcome) onOutcome(outcome);
      else setNotice(outcome.text);
    } catch (error) {
      setNotice(
        error instanceof Error
          ? userFacingErrorMessage(error)
          : 'Recovery is unavailable. Review the current installation before retrying.',
      );
    } finally {
      // A declined recovery used nothing: the review, and the button that focus
      // returns to, stay. The server still checks the exact revision.
      if (approved) setReviewedRevision(undefined);
      busy.current = false;
    }
  }
  return (
    <div className="detail-panel">
      {message && (
        <div
          className={`plugins__message plugins__message--${message.type}`}
          role="status"
        >
          <span>{message.text}</span>
          {message.action && (
            <Button onClick={message.action.invoke}>
              {message.action.label}
            </Button>
          )}
        </div>
      )}
      <DetailHeader
        title={plugin.displayName || plugin.name}
        subtitle={`Version ${plugin.version}`}
        badge={{
          label:
            interrupted || unconfirmed
              ? 'Didn’t finish'
              : pending
                ? 'Needs recovery'
                : activating
                  ? 'Activating…'
                  : 'Unavailable',
          variant: 'warning',
        }}
      />
      <div className="detail-panel__body content-stack plugins__recovery">
        <p>
          {activating
            ? pollExpired
              ? 'This is taking longer than usual. The plugin appears here as soon as it is ready.'
              : 'Station is activating this plugin now. Its workspace panes and actions appear once it is ready.'
            : unconfirmed
              ? UNCONFIRMED_CHANGE
              : interrupted
                ? 'Station stopped while removing or updating this plugin, so it is off.'
                : pending
                  ? 'Installed but not active: its activation did not finish, and Station does not retry it. Its panes and actions stay off until you recover it.'
                  : 'Station can’t verify this installation yet, so the plugin is off.'}
        </p>
        {!activating && !unconfirmed && (
          <p>
            {interrupted
              ? 'Install it again from the code and data Station kept, or finish removing it.'
              : 'Recovery uses the retained code and data. It does not download a replacement or reset stored data.'}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {preview.error && (
          <p role="alert">{userFacingErrorMessage(preview.error)}</p>
        )}
        {basis && !interrupted && (
          <section aria-label="Recovery review" className="content-stack">
            <h3>Review recovery</h3>
            <ReviewedAccess basis={basis} />
          </section>
        )}
        {basis?.permissions.pendingConsent.some(
          (entry) => entry.tier === 'trusted',
        ) && (
          <p>
            Trusted permissions still require the separate host approval flow.
          </p>
        )}
        <ResponsiveSurfaceActions className="plugins__recovery-actions">
          {basis && (
            <Button
              variant="primary"
              onClick={() => void recover()}
              disabled={recovery.isPending || preview.isFetching}
            >
              {interrupted
                ? recovery.isPending
                  ? 'Installing…'
                  : 'Install again'
                : recovery.isPending
                  ? 'Recovering…'
                  : 'Recover plugin'}
            </Button>
          )}
          {pending && !basis && (
            <Button
              onClick={() => void review()}
              disabled={preview.isFetching || recovery.isPending}
            >
              {preview.isFetching
                ? 'Loading review…'
                : interrupted
                  ? 'Review installing again'
                  : 'Review recovery'}
            </Button>
          )}
          {unconfirmed ? (
            <ConfirmInterruptedChange
              name={plugin.name}
              change={unconfirmed}
              dataFolder={plugin.dataFolder}
            />
          ) : (
            <Button
              onClick={() => onRemove(plugin.name)}
              disabled={recovery.isPending || activating}
            >
              {interrupted ? 'Finish removing' : 'Remove plugin'}
            </Button>
          )}
        </ResponsiveSurfaceActions>
        {/* Facts to check, not steps: they follow the actions. A plugin that
            was half removed folds them, since either way out may be wanted. */}
        {basis && interrupted && (
          <DisclosureToggle
            expanded={detailsOpen}
            onToggle={() => setDetailsOpen((open) => !open)}
            controls={detailsId}
          >
            Details
          </DisclosureToggle>
        )}
        {basis && (!interrupted || detailsOpen) && (
          <div id={detailsId} className="content-stack">
            {interrupted && <ReviewedAccess basis={basis} />}
            <PluginRegistryTrustSection
              trust={basis.registryTrust}
              context="installed"
            />
            {basis.dependencies.map((dependency) => (
              <PluginRegistryTrustSection
                key={dependency.id}
                trust={dependency.registryTrust}
                context="installed"
                dependency={dependency.id}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
