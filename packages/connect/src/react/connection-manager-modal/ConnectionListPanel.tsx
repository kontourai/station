import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { applyReturnFocus } from '@kontourai/station-shared/return-focus';
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { hasCameraApi } from '../../core/cameraSupport';
import { connectionFailureCopy } from '../../core/environmentProfiles';
import type { SavedConnection } from '../../core/types';
import { ConnectionStatusDot } from '../ConnectionStatusDot';
import {
  type ConnectionManagerActiveHealth,
  type ConnectionStatus,
  connectionCardMeta,
  connectionDisplayLabel,
  connectionNeedsAccessRequest,
  injectedConnectionDotStatus,
  injectedConnectionStateLabel,
  savedStationStateWord,
} from '../connection-manager-modal-utils';
import { requestExpiryLabel } from '../DevicePairingPanel';
import { usePendingPairingApproval } from '../usePendingPairingApproval';

function MethodIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

interface ConnectionListPanelProps {
  connections: SavedConnection[];
  activeConnectionId?: string;
  activeHealth?: ConnectionManagerActiveHealth;
  editingId: string | null;
  canEditSharedProfiles?: boolean;
  canRemoveSharedProfiles?: boolean;
  sharedProfilesVisibleToCli?: boolean;
  editError?: string;
  editPending?: boolean;
  editName: string;
  editUrl: string;
  credentialEntry: string;
  allowManualCredentials?: boolean;
  getStatus: (connection: SavedConnection) => ConnectionStatus;
  /** A live access request owns this row until it reaches a terminal result. */
  pendingConnectionId?: string;
  /** Stop waiting on the live request that owns `pendingConnectionId`'s row. */
  onCancelPendingApproval?: () => void;
  onSelect: (connection: SavedConnection) => void;
  onCheck: (connection: SavedConnection) => void;
  onStartEdit: (connection: SavedConnection) => void;
  onRemove: (connectionId: string) => void;
  onEditNameChange: (value: string) => void;
  onEditUrlChange: (value: string) => void;
  onCredentialEntryChange: (value: string) => void;
  onRemoveCredential: (connectionId: string) => void;
  onConfirmEndpoint: (connection: SavedConnection) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onAddManual: () => void;
  addStationLabel?: string;
  /** Re-run the pairing/access-request exchange for one saved-but-unpaired connection. */
  onRequestAccess: (connection?: SavedConnection) => void;
  /** Explicit host-default action; omitted outside a shared-profile desktop. */
  onMakeDefaultProfile?: (connection: SavedConnection) => void;
  /**
   * Ask the native host to start its configured durable service. Wired only on
   * a desktop with a local service; elsewhere the not-running local row shows
   * its state without a Restart control.
   */
  onRestartInjectedConnection?: (connection: SavedConnection) => void;
  /** Host-owned id of the managed local Station when it stops with the app. */
  localStationOwnerId?: string;
  onScanQr: () => void;
  /** False once a scan attempt found no camera, so no scan is offered. */
  cameraFound?: boolean;
  onEnterPairingCode: () => void;
  enterPairingCodeRef?: Ref<HTMLButtonElement>;
  onPairPhone?: () => void;
  /** #4519: why this Station cannot pair other devices; disables the invite. */
  pairingRefusal?: ReactNode;
  /**
   * station#2205: this device has a Station of its own — the web UI served by
   * that Station, or a native desktop supervising its local server. On a
   * client-only device (the phone) there is no "this Station": a paired
   * device credential cannot mint pairing offers on the remote host, so the
   * host-access section would be a dead end that can only report its own
   * absence. Defaults to true so every host surface keeps the section.
   */
  hasLocalStation?: boolean;
  onViewDevices: () => void;
  onDiscover: () => void;
  discoverTriggerRef?: Ref<HTMLButtonElement>;
  /**
   * station#1794 (part A): the "Other Stations" entry point is hidden
   * entirely while no discovery provider is registered
   * (`connectionCandidateProviderCount()` via `useConnectionCandidates`) —
   * `registerConnectionCandidateProvider` has no production caller on any
   * platform today, so without this the entry point is a navigable dead
   * end: a modal that can only ever report its own absence. The panel
   * component itself is untouched and becomes reachable the moment a
   * provider registers (part B, out of scope here).
   */
  discoveryAvailable: boolean;
  listFooterContent?: ReactNode;
  /** Host-owned controls for the expanded saved Station row. */
  renderConnectionDetails?: (connection: SavedConnection) => ReactNode;
  /**
   * The name a row shows for a saved Station, when the host knows one better
   * than the stored label (the Station's own name for the entry that opened
   * this page, where the stored label is the seeded "Default").
   */
  connectionLabel?: (connection: SavedConnection) => string | undefined;
  /**
   * `page` (the Station page): the list stands alone. The groups that hand
   * out access to another computer or to this Station's devices have their
   * own places there (the inline form and Devices with access).
   */
  presentation?: 'dialog' | 'page';
}

/**
 * One saved-connection card in the Stations sheet's normal (non-editing)
 * row shape. Extracted from an inline per-item IIFE (station#4512 review,
 * M6) so Forget's confirm can own PER-ROW local state — the same shape
 * `PairedDeviceList.tsx`'s `DeviceRow` already uses for its own revoke
 * confirm (`confirming ? <Confirm/Cancel> : <normal actions>`), which is
 * the precedent `ConnectionBannerSource.tsx`'s identity-mismatch "Remove
 * connection" control names as its own mechanism's origin.
 */
function ConnectionRow({
  connection,
  detailsTriggerRef,
  activeConnectionId,
  pendingConnectionId,
  onCancelPendingApproval,
  onSelect,
  onCheck,
  onStartEdit,
  onRemove,
  onConfirmEndpoint,
  onRequestAccess,
  onMakeDefaultProfile,
  onRestartInjectedConnection,
  localStationOwnerId,
  getStatus,
  canEditSharedProfiles,
  canRemoveSharedProfiles,
  sharedProfilesVisibleToCli,
  busy,
  renderConnectionDetails,
  label,
  presentation = 'dialog',
}: {
  connection: SavedConnection;
  detailsTriggerRef: Ref<HTMLButtonElement>;
  canEditSharedProfiles?: boolean;
  canRemoveSharedProfiles?: boolean;
  sharedProfilesVisibleToCli?: boolean;
  busy?: boolean;
  renderConnectionDetails?: (connection: SavedConnection) => ReactNode;
  /** The name to show in place of the stored label; see `connectionLabel`. */
  label?: string;
  /** On the page, a row says how to use it without being opened first. */
  presentation?: 'dialog' | 'page';
  activeConnectionId?: string;
  pendingConnectionId?: string;
  onCancelPendingApproval?: () => void;
  onSelect: (connection: SavedConnection) => void;
  onCheck: (connection: SavedConnection) => void;
  onStartEdit: (connection: SavedConnection) => void;
  onRemove: (connectionId: string) => void;
  onConfirmEndpoint: (connection: SavedConnection) => void;
  onRequestAccess: (connection?: SavedConnection) => void;
  onMakeDefaultProfile?: (connection: SavedConnection) => void;
  onRestartInjectedConnection?: (connection: SavedConnection) => void;
  localStationOwnerId?: string;
  getStatus: (connection: SavedConnection) => ConnectionStatus;
}) {
  // station#4512 review (M6) — Forget removed a saved connection on a
  // SINGLE tap, with only a disabled `title` distinguishing it from every
  // other icon button in the row. Two deliberate taps now, and the confirm
  // step is also where "Removes it from this device only" lives — the one
  // statement of Forget's blast radius the sheet used to carry as a
  // standing header subtitle (station#4513 deleted that intro sentence).
  // Saying it only in the moment a reader is about to act on it is the more
  // honest home for a fact that was previously true of every row, all the
  // time, whether or not anyone was about to tap Forget.
  const display = label || connectionDisplayLabel(connection);
  const [forgetArmed, setForgetArmed] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string>();
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsMenuId = useId();
  const actionsTriggerRef = useRef<HTMLButtonElement>(null);
  const actionsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!actionsOpen) return;
    // Focusing only the first item can leave the last one under the phone bar.
    const menu = actionsMenuRef.current;
    menu?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    menu
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus();

    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        actionsMenuRef.current?.contains(target) ||
        actionsTriggerRef.current?.contains(target)
      )
        return;
      setActionsOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () =>
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
  }, [actionsOpen]);

  const closeActions = (restoreFocus = false) => {
    setActionsOpen(false);
    if (restoreFocus)
      requestAnimationFrame(() => actionsTriggerRef.current?.focus());
  };

  const onActionsMenuKeyDown = (event: KeyboardEvent) => {
    const items = Array.from(
      actionsMenuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      closeActions(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      items[(current + offset + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
    }
  };

  // The desktop-supervised local server is always listed so its state is
  // visible even when it is not running. A not-running local server has no
  // base to select or probe, so the row is inert (state in place of URL, no
  // select/check/edit/remove) and offers only a Restart control.
  const localServerState = injectedConnectionStateLabel(connection);
  const isLocalServerDown = localServerState !== null;
  const isInjected = Boolean(connection.injected);
  const isSharedStationProfile = connection.id.startsWith('station-profile:');
  // A supervised local server's dot reflects its lifecycle phase (the
  // browser never health-probes the loopback base); everything else keeps
  // the active-id/health-driven dot.
  const isPendingApproval = connection.id === pendingConnectionId;
  // An approval wait is not an outage: the Station is unreachable to this
  // device only because it has no access yet, so the row reads as in
  // progress rather than "Can't connect".
  const dotStatus = isPendingApproval
    ? 'connecting'
    : (injectedConnectionDotStatus(connection) ?? getStatus(connection));
  const onPage = presentation === 'page';
  const isCurrent = connection.id === activeConnectionId;
  // On the page a row says one state word (the header menu's words), where
  // the dialog keeps its longer chip and the sentence under the name.
  const pageStateWord = savedStationStateWord(connection, dotStatus);
  // A row still checking has no state word and no Switch yet: it says so, in
  // muted text, rather than offering a button that cannot work.
  const checking =
    onPage &&
    !isPendingApproval &&
    !isLocalServerDown &&
    dotStatus === 'connecting' &&
    !connectionNeedsAccessRequest(connection);
  const pendingApproval = usePendingPairingApproval(connection.url);
  const rawMeta = connectionCardMeta(
    connection,
    isPendingApproval,
    pendingApproval?.matchNumber,
  );
  // A row that needs access draws the menu's triangle, not a red or green dot,
  // and its one action is Request access, in the action slot. The Station in
  // use has no action slot, so its button stays in the meta line.
  const needsAccess = !isPendingApproval && pageStateWord === 'Needs access';
  const pageRequestsAccess =
    onPage && needsAccess && rawMeta?.action === 'request-access';
  // The page drops the failure sentence the state word already says; a line
  // that carries an action (Request access, Pair again) stays with its button.
  const meta =
    onPage && rawMeta && !rawMeta.action && !isPendingApproval ? null : rawMeta;

  return (
    <div
      className={`station-connect-row${connection.id === activeConnectionId ? ' station-connect-row--active' : ''}${isLocalServerDown ? ' station-connect-row--inactive' : ''}${detailsOpen ? ' station-connect-row--details' : ''}`}
    >
      {!isLocalServerDown && (
        <button
          type="button"
          className="station-connect-row__select"
          disabled={busy}
          ref={detailsTriggerRef}
          aria-label={`View details for ${display}`}
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((open) => !open)}
        />
      )}
      <span
        className="station-connect-row__status"
        aria-hidden={
          dotStatus === 'idle' && !isLocalServerDown && !needsAccess
            ? true
            : undefined
        }
      >
        <ConnectionStatusDot
          status={needsAccess ? 'needs-credential' : dotStatus}
          size={8}
        />
      </span>
      <div className="station-connect-row__body">
        <div className="station-connect-row__name-line">
          <div className="station-connect-row__name">{display}</div>
          {!isLocalServerDown && !(checking && !isCurrent) && (
            <span className="station-connect-chip">
              {isCurrent ? 'Current · ' : ''}
              {(onPage || needsAccess) && !isPendingApproval
                ? // The Station in use says Connected, as the header does.
                  isCurrent && pageStateWord === 'Online'
                  ? 'Connected'
                  : (pageStateWord ?? 'Checking…')
                : dotStatus === 'idle'
                  ? 'Not checked'
                  : dotStatus === 'connected'
                    ? isCurrent
                      ? 'Connected'
                      : 'Reachable'
                    : dotStatus === 'error'
                      ? "Can't connect"
                      : isPendingApproval && rawMeta
                        ? rawMeta.line
                        : 'Connecting'}
            </span>
          )}
        </div>
        {/* The status line above says "Waiting for approval" once; this
            row adds only what is not said there: how long the request has
            left, and the one thing to do about it. */}
        {isPendingApproval &&
          meta &&
          (pendingApproval || onCancelPendingApproval) && (
            <div className="station-connect-row__meta station-connect-row__pending">
              {pendingApproval && (
                <span aria-live="off">
                  {/* The hook's own ticking clock, so this reading and the
                      hook's expiry decision never disagree. */}
                  {requestExpiryLabel(
                    pendingApproval.expiresAt,
                    pendingApproval.expiresAt - pendingApproval.remainingMs,
                  )}
                </span>
              )}
              {onCancelPendingApproval && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onCancelPendingApproval();
                  }}
                  aria-label={`Stop waiting for ${display}`}
                  className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
                >
                  Stop waiting
                </button>
              )}
            </div>
          )}
        {isLocalServerDown ? (
          <div role="status" className="station-connect-row__state">
            {localServerState}
          </div>
        ) : (
          <div className="station-connect-row__url" title={connection.url}>
            {connection.url}
          </div>
        )}
        {detailsOpen && (
          <div className="station-connect-row__details">
            {/* The page already has a single health-aware row action. */}
            {!onPage && (
              <button
                type="button"
                className="station-connect-btn station-connect-btn--primary"
                aria-label={`Switch to ${display}`}
                disabled={
                  busy ||
                  connection.id === activeConnectionId ||
                  isLocalServerDown
                }
                onClick={() => onSelect(connection)}
              >
                {connection.id === activeConnectionId
                  ? 'Current Station'
                  : 'Switch to this Station'}
              </button>
            )}
            <button
              type="button"
              className="station-connect-btn station-connect-btn--secondary"
              disabled={
                busy ||
                isInjected ||
                (isSharedStationProfile && !canEditSharedProfiles)
              }
              onClick={() => onStartEdit(connection)}
            >
              Edit Station
            </button>
            {/* Station-scoped settings need access this device does not
                have yet; they return once the request is approved. */}
            {!isPendingApproval && renderConnectionDetails?.(connection)}
          </div>
        )}
        {localStationOwnerId && connection.ownerId === localStationOwnerId && (
          <div
            className="station-connect-row__meta"
            data-testid="local-station-lifetime"
          >
            Runs only while the Station app is open.
          </div>
        )}
        {copyStatus && (
          <div role="status" className="station-connect-row__meta">
            {copyStatus}
          </div>
        )}
        {!isInjected && connection.endpoints.length > 1 && (
          <div className="station-connect-row__meta">
            {connection.endpoints.length} saved access paths
          </div>
        )}
        {/*
         * station#4513 — ONE status line for the card's dominant condition
         * (precedence: pending-approval > identity-mismatch >
         * authentication-failed > credential-required > any other observed
         * failure), instead of stacking every prose block a connection
         * happens to carry at once. The CLI-sharing note that used to
         * render here for a shared profile is dropped as redundant with
         * the disabled Edit button's own title/aria-label just below
         * (editing a shared profile is never reachable from this screen).
         * The full explanation (`connectionFailureCopy`'s `.action`
         * sentence) moves to the edit view instead of stacking here too —
         * see `ConnectionListPanel`'s edit-view branch (station#4512 review
         * L7: this used to say "see that block below", true before the M6
         * extraction pulled the non-editing row into its OWN component —
         * the edit view is a different branch of a ternary in a different
         * function now, not a sibling block in this one).
         *
         * station#4512 review (H2/L5): the status TEXT is its own `<span>`
         * with `role="status"` — a locator (and a screen reader's live
         * announcement) needs an element whose exact text IS the status,
         * not the status concatenated with a button's label (the old
         * single-`div` shape read "Credential requiredRequest access" as
         * one string — `tests/connect-remote-auth-recovery.spec.ts` expects
         * an exact-text `Credential required`). The action button sits
         * OUTSIDE the `role="status"` node for the same reason blocking a
         * device's approval banner from re-reading itself on every render
         * would be wrong here too: an interactive control inside a live
         * region gets announced as part of the status update, which is not
         * what a live region is for.
         */}
        {meta && !isPendingApproval && !(pageRequestsAccess && !isCurrent) && (
          <div className="station-connect-row__meta station-connect-row__meta--warning">
            {/* On the page the state word says "Needs access" already; only the
                action stays. */}
            {!(
              onPage &&
              meta.action === 'request-access' &&
              pageStateWord === 'Needs access'
            ) && <span role="status">{meta.line}</span>}
            {meta.action === 'request-access' && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onRequestAccess(connection);
                }}
                aria-label={meta.actionAriaLabel}
                className={`station-connect-btn station-connect-btn--inline station-connect-btn--${isCurrent ? 'primary' : 'secondary'}`}
              >
                {meta.actionLabel}
              </button>
            )}
          </div>
        )}
        {forgetArmed && (
          <div
            role="status"
            className="station-connect-row__meta station-connect-row__meta--warning"
          >
            {isSharedStationProfile && sharedProfilesVisibleToCli
              ? 'Removes it from this device, including from the station CLI if you use it here.'
              : 'Removes it from this device only.'}
          </div>
        )}
        {connection.endpointCandidate && (
          <div className="station-connect-row__meta station-connect-row__meta--warning">
            Proposed endpoint: {connection.endpointCandidate.url}
            {connection.endpointCandidate.state === 'confirmation-required' && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onConfirmEndpoint(connection);
                }}
                className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
              >
                Verify and use endpoint
              </button>
            )}
            {connection.endpointCandidate.state === 'verification-failed' &&
              ' (verification failed)'}
          </div>
        )}
      </div>
      <div className="station-connect-row__actions">
        {isInjected ? (
          // The local server is host-managed: it is neither editable nor
          // removable from here (the store no-ops those anyway), so its
          // only affordance is restarting it when it is down.
          isLocalServerDown &&
          onRestartInjectedConnection && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRestartInjectedConnection(connection);
              }}
              className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
            >
              Restart
            </button>
          )
        ) : forgetArmed ? (
          <>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setForgetArmed(false);
                onRemove(connection.id);
              }}
              aria-label={`Confirm forgetting ${display}`}
              className="station-connect-btn station-connect-btn--danger station-connect-btn--inline"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setForgetArmed(false);
              }}
              className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            {/* The row's one main action, in view: Switch when the Station
                answered, Retry when it did not. The rest stay in the menu. */}
            {checking && !isCurrent && (
              <span className="station-connect-row__checking" role="status">
                Checking…
              </span>
            )}
            {pageRequestsAccess && !isCurrent && meta && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onRequestAccess(connection);
                }}
                aria-label={meta.actionAriaLabel}
                className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline station-connect-row__main-action"
              >
                {meta.actionLabel}
              </button>
            )}
            {onPage &&
              !checking &&
              !isCurrent &&
              !isLocalServerDown &&
              !isPendingApproval &&
              !pageRequestsAccess && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (dotStatus === 'error') onCheck(connection);
                    else onSelect(connection);
                  }}
                  disabled={busy || dotStatus === 'connecting'}
                  aria-label={`${dotStatus === 'error' ? 'Retry' : 'Switch to'} ${display}`}
                  className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline station-connect-row__main-action"
                >
                  {dotStatus === 'error' ? 'Retry' : 'Switch'}
                </button>
              )}
            {onMakeDefaultProfile && isSharedStationProfile && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onMakeDefaultProfile(connection);
                }}
                title="Make this the CLI default"
                aria-label={`Make ${display} the CLI default`}
                className="station-connect-icon-btn"
              >
                ★
              </button>
            )}
            <button
              ref={actionsTriggerRef}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                setActionsOpen((open) => !open);
              }}
              title="More Station actions"
              aria-label={`More actions for ${display}`}
              disabled={busy}
              aria-expanded={actionsOpen}
              aria-controls={actionsOpen ? actionsMenuId : undefined}
              aria-haspopup="menu"
              className="station-connect-icon-btn"
            >
              <span aria-hidden="true">…</span>
            </button>
            {actionsOpen && (
              <div
                id={actionsMenuId}
                ref={actionsMenuRef}
                role="menu"
                aria-label={`Actions for ${display}`}
                className="station-connect-row__menu"
                onKeyDown={onActionsMenuKeyDown}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeActions();
                    onCheck(connection);
                  }}
                >
                  Check reachability
                </button>
                {connection.id === activeConnectionId && !isInjected && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      closeActions();
                      onRequestAccess(connection);
                    }}
                  >
                    Reconnect
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeActions(true);
                    void navigator.clipboard?.writeText(connection.url).then(
                      () => setCopyStatus('Address copied'),
                      () =>
                        setCopyStatus(
                          'Could not copy. The full address is shown above.',
                        ),
                    );
                    if (!navigator.clipboard)
                      setCopyStatus(
                        'Copy is unavailable. The full address is shown above.',
                      );
                  }}
                >
                  Copy address
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={isSharedStationProfile && !canEditSharedProfiles}
                  onClick={() => {
                    closeActions();
                    onStartEdit(connection);
                  }}
                >
                  {isSharedStationProfile && !canEditSharedProfiles
                    ? 'Edit in the CLI'
                    : 'Edit Station'}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={isSharedStationProfile && !canRemoveSharedProfiles}
                  className="station-connect-row__menu-danger"
                  onClick={() => {
                    closeActions();
                    setForgetArmed(true);
                  }}
                >
                  {isSharedStationProfile && !canRemoveSharedProfiles
                    ? 'Forget in the CLI'
                    : 'Forget Station'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function ConnectionListPanel({
  connections,
  activeConnectionId,
  activeHealth,
  editingId,
  canEditSharedProfiles,
  canRemoveSharedProfiles,
  sharedProfilesVisibleToCli,
  editError,
  editPending,
  editName,
  editUrl,
  credentialEntry,
  allowManualCredentials = true,
  getStatus,
  pendingConnectionId,
  onCancelPendingApproval,
  onSelect,
  onCheck,
  onStartEdit,
  onRemove,
  onEditNameChange,
  onEditUrlChange,
  onCredentialEntryChange,
  onRemoveCredential,
  onConfirmEndpoint,
  onSaveEdit,
  onCancelEdit,
  onAddManual,
  addStationLabel = 'Add a Station address',
  onRequestAccess,
  onMakeDefaultProfile,
  onRestartInjectedConnection,
  localStationOwnerId,
  onScanQr,
  cameraFound = true,
  onEnterPairingCode,
  enterPairingCodeRef,
  onPairPhone,
  pairingRefusal,
  hasLocalStation = true,
  onViewDevices,
  onDiscover,
  discoverTriggerRef,
  discoveryAvailable,
  listFooterContent,
  renderConnectionDetails,
  presentation = 'dialog',
  connectionLabel,
}: ConnectionListPanelProps) {
  const editNameRef = useRef<HTMLInputElement>(null);
  const detailsTriggersRef = useRef(new Map<string, HTMLButtonElement>());
  const previousEditingIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const previous = previousEditingIdRef.current;
    previousEditingIdRef.current = editingId;
    if (editingId !== null) {
      if (editingId !== previous) editNameRef.current?.focus();
    } else if (previous !== null) {
      const trigger = detailsTriggersRef.current.get(previous);
      if (trigger) applyReturnFocus([trigger]);
    }
  }, [editingId]);
  const selected = connections.find(
    (connection) => connection.id === activeConnectionId,
  );
  const needsAccess =
    selected &&
    (connectionNeedsAccessRequest(selected) ||
      (!selected.injected &&
        activeHealth?.connectionId === selected.id &&
        activeHealth.reason === 'authentication-failed'));
  const recovery = selected && connectionCardMeta(selected, false)?.action;
  const showAccessRequest =
    needsAccess && selected.id !== pendingConnectionId && !recovery;

  return (
    <>
      {editError && (
        <p role="alert" className="station-connect-edit__hint">
          {editError}
        </p>
      )}
      <div className="station-connect-list">
        {connections.length === 0 && (
          <p className="station-connect-empty">No Stations saved yet.</p>
        )}
        {connections.map((connection) =>
          editingId === connection.id ? (
            <div key={connection.id} className="station-connect-edit">
              {/*
               * station#4513 — the full explanation the row's own one-line
               * meta collapsed to a summary. This is the ONE other place it
               * may render (never alongside the row's short line, since the
               * row is not shown while editing this same card).
               */}
              {connection.lastError &&
                connection.lastError.reason !== 'awaiting-approval' && (
                  <div
                    role="status"
                    className="station-connect-row__meta station-connect-row__meta--warning"
                  >
                    {(() => {
                      const failureCopy = connectionFailureCopy(
                        connection.lastError.reason,
                        connectionDisplayLabel(connection),
                        connection.url,
                      );
                      return `${failureCopy.summary} ${failureCopy.action}`;
                    })()}
                  </div>
                )}
              <input
                type="text"
                ref={editNameRef}
                value={editName}
                aria-label="Station name"
                disabled={editPending}
                onChange={(event) => onEditNameChange(event.target.value)}
                placeholder="Name"
                className="station-connect-input"
              />
              <input
                type="text"
                value={editUrl}
                aria-label="Station address"
                disabled={editPending}
                onChange={(event) => onEditUrlChange(event.target.value)}
                placeholder="http://192.168.1.x:3141"
                className="station-connect-input"
              />
              {allowManualCredentials && (
                <label className="station-connect-edit__label">
                  {connection.credentialState === 'device-session'
                    ? 'Paired device session'
                    : connection.credentialState === 'saved'
                      ? 'Replace access credential'
                      : 'Remote access credential'}
                  {connection.credentialState === 'device-session' ? (
                    <span className="station-connect-edit__hint">
                      This browser keeps its device credential in a secure,
                      HttpOnly cookie. To end its access, remove it under
                      Devices with access on the Station. Enter an operator
                      credential below only as another direct connection method.
                    </span>
                  ) : connection.credentialState !== 'saved' ? (
                    <span className="station-connect-edit__hint">
                      Station protects remote connections with a credential
                      generated on the host computer. Localhost does not require
                      one. On the host, run{' '}
                      <code>./station environment credential show</code>, then
                      paste the result below.
                    </span>
                  ) : null}
                  <input
                    type="password"
                    value={credentialEntry}
                    onChange={(event) =>
                      onCredentialEntryChange(event.target.value)
                    }
                    placeholder={
                      connection.credentialState === 'saved'
                        ? 'Enter a replacement'
                        : connection.credentialState === 'device-session'
                          ? 'Optional operator credential'
                          : 'Paste the Station environment credential'
                    }
                    autoComplete="off"
                    aria-label="Station access credential"
                    className="station-connect-input"
                  />
                </label>
              )}
              {connection.id.startsWith('station-profile:') &&
                editUrl.trim() !== connection.url && (
                  <p className="station-connect-edit__hint">
                    Changing the address requires connecting this device again.
                  </p>
                )}
              <div className="station-connect-btn-row">
                {allowManualCredentials &&
                  connection.credentialState === 'saved' && (
                    <button
                      type="button"
                      onClick={() => onRemoveCredential(connection.id)}
                      className="station-connect-btn station-connect-btn--secondary"
                    >
                      Remove credential
                    </button>
                  )}
                <button
                  type="button"
                  onClick={onCancelEdit}
                  disabled={editPending}
                  className="station-connect-btn station-connect-btn--secondary"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onSaveEdit}
                  disabled={editPending}
                  className="station-connect-btn station-connect-btn--primary"
                >
                  {editPending ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          ) : (
            <ConnectionRow
              key={connection.id}
              detailsTriggerRef={(node) => {
                if (node) detailsTriggersRef.current.set(connection.id, node);
                else detailsTriggersRef.current.delete(connection.id);
              }}
              connection={connection}
              activeConnectionId={activeConnectionId}
              pendingConnectionId={pendingConnectionId}
              onCancelPendingApproval={onCancelPendingApproval}
              onSelect={onSelect}
              onCheck={onCheck}
              onStartEdit={onStartEdit}
              onRemove={onRemove}
              onConfirmEndpoint={onConfirmEndpoint}
              onRequestAccess={onRequestAccess}
              onMakeDefaultProfile={onMakeDefaultProfile}
              canEditSharedProfiles={canEditSharedProfiles}
              canRemoveSharedProfiles={canRemoveSharedProfiles}
              sharedProfilesVisibleToCli={sharedProfilesVisibleToCli}
              busy={editPending}
              renderConnectionDetails={renderConnectionDetails}
              label={connectionLabel?.(connection)}
              presentation={presentation}
              onRestartInjectedConnection={onRestartInjectedConnection}
              localStationOwnerId={localStationOwnerId}
              getStatus={getStatus}
            />
          ),
        )}
      </div>

      <div className="station-connect-footer">
        {showAccessRequest && (
          <section
            className="station-connect-footer__group"
            aria-label="Connect this device"
          >
            <h3>Connect this device</h3>
            <p>
              Request approval from {selected?.name ?? 'the selected Station'}{' '}
              to use it here.
            </p>
            <button
              type="button"
              onClick={() => onRequestAccess(selected)}
              className="station-connect-btn station-connect-btn--primary"
            >
              Request access
            </button>
          </section>
        )}
        {presentation === 'dialog' && (
          <section
            className="station-connect-footer__group"
            aria-label="Connect to another Station"
          >
            <h3>Connect to another computer</h3>
            <div className="station-connect-methods">
              <button type="button" onClick={onAddManual}>
                <MethodIcon>
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <path d="M8 21h8m-4-4v4m0-14v6m-3-3h6" />
                </MethodIcon>
                {addStationLabel}
              </button>
              {hasCameraApi() && cameraFound && (
                <button type="button" onClick={onScanQr}>
                  <MethodIcon>
                    <rect x="3" y="3" width="7" height="7" rx="1" />
                    <rect x="14" y="3" width="7" height="7" rx="1" />
                    <rect x="3" y="14" width="7" height="7" rx="1" />
                    <path d="M14 14h3v3h-3v4m7-7v3m-4 4h4" />
                  </MethodIcon>
                  {PAIRING_LABELS.scanQrCode}
                </button>
              )}
              <button
                ref={enterPairingCodeRef}
                type="button"
                onClick={onEnterPairingCode}
              >
                <MethodIcon>
                  <rect x="2" y="5" width="20" height="14" rx="3" />
                  <path d="M7 10v4m5-4v4m5-4v4" />
                </MethodIcon>
                {PAIRING_LABELS.enterPairingCode}
              </button>
              {discoveryAvailable && (
                <button
                  ref={discoverTriggerRef}
                  type="button"
                  onClick={onDiscover}
                >
                  <MethodIcon>
                    <circle cx="12" cy="12" r="2" />
                    <path d="M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14" />
                  </MethodIcon>
                  Find nearby Stations
                </button>
              )}
            </div>
          </section>
        )}
        {presentation === 'dialog' && hasLocalStation && (
          <section
            className="station-connect-footer__group"
            aria-label="Manage access to this Station"
          >
            <h3>Access to {selected?.name || 'this Station'}</h3>
            {pairingRefusal != null && (
              <div id="connection-list-pairing-refusal">{pairingRefusal}</div>
            )}
            <div className="station-connect-methods">
              {onPairPhone && (
                <button
                  type="button"
                  onClick={onPairPhone}
                  disabled={pairingRefusal != null}
                  aria-describedby={
                    pairingRefusal != null
                      ? 'connection-list-pairing-refusal'
                      : undefined
                  }
                >
                  <MethodIcon>
                    <rect x="4" y="2" width="12" height="20" rx="2" />
                    <path d="M9 18h2m5-7h6m-3-3v6" />
                  </MethodIcon>
                  Connect a device
                </button>
              )}
              <button type="button" onClick={onViewDevices}>
                <MethodIcon>
                  <path d="M12 16H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v1M9 16v4m-3 0h6" />
                  <rect x="15" y="9" width="7" height="12" rx="1.5" />
                </MethodIcon>
                Devices with access
              </button>
            </div>
          </section>
        )}
        {listFooterContent ? (
          <section
            className="station-connect-footer__group"
            aria-label="Additional connection options"
          >
            {listFooterContent}
          </section>
        ) : null}
      </div>
    </>
  );
}
