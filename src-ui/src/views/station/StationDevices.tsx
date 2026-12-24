import {
  briefDeviceAccess,
  COLLABORATOR_MANAGEMENT_CHOICE,
  closestBasePreset,
  DEVICE_ACCESS_LEVELS,
  describeDeviceAccountBinding,
  describeDeviceActivity,
  describeDevicePowers,
  describeDeviceScope,
  type ScopeBaseChoice,
} from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { DeviceAccessChoice } from '@kontourai/station-connect/device-access-choice';
import type { PairedDevice } from '@kontourai/station-contracts';
import {
  PAIRING_SCOPE_DESCRIPTIONS,
  PAIRING_SCOPE_PRESETS,
  PAIRING_SCOPES,
  type PairingScope,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import {
  STATION_GROUP_LABELS,
  type StationPerson,
} from '@kontourai/station-contracts/station-groups';
import {
  StationHttpError,
  useAttentionQuery,
  useFeaturePreviewsQuery,
  useStationPeopleQuery,
} from '@kontourai/station-sdk';
import {
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import { Button } from '../../components/Button';
import { LockGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageCreateAction } from '../../components/PageCreateAction';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { BrowserSessionRemoved } from '../../contexts/BrowserSessionContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useManagedRemoteClientsLimit } from '../../hooks/useManagedRemoteClientsRefusal';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import { describeStationFailure } from '../../utils/stationFailure';
import { AllowedAddresses } from './AllowedAddresses';
import { ConfirmWithPasskey } from './ConfirmWithPasskey';
import { DeviceName } from './DeviceName';
import { DeviceAdminError, useDeviceAdmin } from './device-admin';
import { NearbyDiscovery } from './NearbyDiscovery';
import { PendingAccessRequests } from './PendingAccessRequests';
import { useDevicesWithAccess } from './useStationData';
import { useThisDeviceId } from './useThisDevice';

/** The four choices the editor offers; the labels and meanings are the Station's. */
const ACCESS_OPTIONS: ReadonlyArray<{
  choice: ScopeBaseChoice;
  label: string;
  detail: string;
}> = [
  {
    choice: 'read-only',
    label: DEVICE_ACCESS_LEVELS['read-only'].label,
    detail: 'View chats and work without replying.',
  },
  { choice: 'delegation', ...DEVICE_ACCESS_LEVELS.delegation },
  {
    choice: COLLABORATOR_MANAGEMENT_CHOICE,
    ...DEVICE_ACCESS_LEVELS['collaborator-management'],
  },
  { choice: 'standard', ...DEVICE_ACCESS_LEVELS.standard },
];

/** The person a device is tied to, when the Station says so. */
function holderOf(
  device: PairedDevice,
  people: readonly StationPerson[] | undefined,
): StationPerson | undefined {
  return people?.find((person) =>
    person.devices.some((tied) => tied.id === device.id),
  );
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** "Connected today", "Connected yesterday" or "Connected Nov 18" (+ year). */
function connectedLabel(device: PairedDevice, now: number): string {
  const at = new Date(device.issuedAt ?? device.createdAt);
  const today = new Date(now);
  const startOf = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(at)) / 86_400_000);
  if (days === 0) return 'Connected today';
  if (days === 1) return 'Connected yesterday';
  const day = `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return at.getFullYear() === today.getFullYear()
    ? `Connected ${day}`
    : `Connected ${day}, ${at.getFullYear()}`;
}

/**
 * The scope an edit of the base level writes. The editor owns the base choice
 * (what a device may drive); everything else the device holds is outside it,
 * and an edit never removes what it did not show: home control, device
 * administration, the default grant's `access:manage` and the rest are kept.
 */
function scopeAfterEdit(
  held: readonly PairingScope[],
  choice: ScopeBaseChoice | null,
): PairingScope[] {
  if (choice === null) return [...held];
  // Participating in shared Projects is exactly read and operate, by its own
  // definition: it is the one choice that replaces what the device holds.
  if (choice === COLLABORATOR_MANAGEMENT_CHOICE)
    return [...PAIRING_SCOPE_PRESETS.delegation];
  const base: readonly PairingScope[] = PAIRING_SCOPE_PRESETS[choice];
  const extras = unseenTokens(held);
  return PAIRING_SCOPES.filter(
    (token) => base.includes(token) || extras.includes(token),
  );
}

/** What a device holds beyond the base level the editor chooses. */
function unseenTokens(held: readonly PairingScope[]): PairingScope[] {
  const owned: readonly PairingScope[] = PAIRING_SCOPE_PRESETS.standard;
  return held.filter((token) => !owned.includes(token));
}

function sameTokens(
  a: readonly PairingScope[],
  b: readonly PairingScope[],
): boolean {
  return a.length === b.length && a.every((token) => b.includes(token));
}

/** Read and operate means participation only for an account-bound browser. */
function isParticipation(device: PairedDevice, scope: string): boolean {
  return (
    describeDeviceAccountBinding(device) !== null &&
    sameTokens(parsePairingScope(scope) ?? [], PAIRING_SCOPE_PRESETS.delegation)
  );
}

function accessLabel(device: PairedDevice, scope: string): string {
  return isParticipation(device, scope)
    ? DEVICE_ACCESS_LEVELS['collaborator-management'].label
    : describeDeviceScope(scope);
}

const GUEST_ACCESS_DETAILS: Partial<Record<ScopeBaseChoice, string>> = {
  'read-only': 'View shared work without replying.',
  [COLLABORATOR_MANAGEMENT_CHOICE]:
    'The member’s role limits actions in every shared Project.',
  delegation:
    'Keep extra permissions and allow Project actions without a terminal.',
  standard:
    'Adds terminal permission. Guest accounts still can’t open a terminal.',
};

/**
 * The owner's own device: tied to nobody else and no other Station, and held
 * below its grant by nobody's role (the sign of a person this reader can't
 * see). Its access
 * reads in plain words, and choosing it never mentions people or Projects.
 */
function isOwn(device: PairedDevice, person: StationPerson | undefined) {
  return (
    device.kind !== 'delegation' &&
    person === undefined &&
    device.principalBinding === undefined &&
    (device.effectiveScope === undefined ||
      sameTokens(
        parsePairingScope(device.effectiveScope) ?? [],
        parsePairingScope(device.scope) ?? [],
      ))
  );
}

function mayChangeAccess(device: PairedDevice) {
  return device.kind !== 'delegation' || device.viewerCanRevoke !== false;
}

interface AccessDraft {
  id: string;
  openedScope: string;
  choice?: ScopeBaseChoice;
  /** An own device's unsaved choice, whole. */
  scope?: string;
}

/** What went wrong with one device, said in its own row. */
function DeviceProblem({ children }: { children: string }) {
  return (
    <p role="alert" className="station-devices__error">
      {children}
    </p>
  );
}

function AccessEditor({
  device,
  thisDevice,
  draft,
  onChoose,
  capNote,
  busy,
  error,
  onSave,
  onRemove,
  onCancel,
}: {
  device: PairedDevice;
  thisDevice: boolean;
  draft: AccessDraft;
  onChoose: (choice: ScopeBaseChoice) => void;
  onCancel: () => void;
  /** The person's role capping this device, when it does. */
  capNote: string | null;
  busy: boolean;
  error: string | null;
  onSave: (scope: PairingScope[], expectedScope: string) => void;
  onRemove: () => void;
}) {
  const optionsRef = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const options = optionsRef.current;
    const selected = options?.querySelector<HTMLInputElement>('input:checked');
    (
      selected ?? options?.querySelector<HTMLInputElement>('input:enabled')
    )?.focus();
  }, []);
  const accountBound = describeDeviceAccountBinding(device) !== null;
  const removalLabel =
    device.kind === 'delegation'
      ? 'Revoke access'
      : thisDevice
        ? 'Sign out this device'
        : PAIRING_LABELS.removeDevice;
  const { openedScope } = draft;
  const choice =
    draft.choice ??
    (isParticipation(device, openedScope)
      ? COLLABORATOR_MANAGEMENT_CHOICE
      : closestBasePreset(openedScope));
  const held = parsePairingScope(openedScope) ?? [];
  const tokens = scopeAfterEdit(held, choice);
  const unchanged = sameTokens(tokens, held);
  const hasExtras = unseenTokens(held).length > 0;
  const previewId = useId();
  const participation = choice === COLLABORATOR_MANAGEMENT_CHOICE;
  const affected = participation
    ? held.filter((permission) => !tokens.includes(permission))
    : unseenTokens(tokens);
  const permissions = new Intl.ListFormat('en').format(
    affected.map((token) => PAIRING_SCOPE_DESCRIPTIONS[token].label),
  );
  // Delegation only differs from participation when it preserves extra grants.
  const options =
    accountBound && !hasExtras
      ? ACCESS_OPTIONS.filter((option) => option.choice !== 'delegation')
      : ACCESS_OPTIONS;
  return (
    <div className="station-access-editor">
      {capNote ? <p className="station-devices__note">{capNote}</p> : null}
      <fieldset
        ref={optionsRef}
        className="station-access-editor__options"
        disabled={busy}
        aria-label={`Access for ${device.name}`}
      >
        {options.map((option) => {
          const needsAccount =
            option.choice === COLLABORATOR_MANAGEMENT_CHOICE && !accountBound;
          return (
            <label
              key={option.choice}
              className={`station-access-option${needsAccount ? ' station-access-option--disabled' : ''}`}
            >
              <input
                type="radio"
                name={`access-${device.id}`}
                checked={choice === option.choice}
                disabled={needsAccount}
                onChange={() => onChoose(option.choice)}
              />
              <span>
                <strong>{option.label}</strong>
                <span className="station-access-option__detail">
                  {needsAccount
                    ? 'Only for a browser signed in to an account.'
                    : accountBound
                      ? (GUEST_ACCESS_DETAILS[option.choice] ?? option.detail)
                      : option.detail}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {permissions ? (
        <p id={previewId} role="status" className="station-devices__note">
          {participation
            ? `Saving removes ${permissions}.`
            : `Saving keeps ${permissions}.`}
        </p>
      ) : null}
      {error ? <DeviceProblem>{error}</DeviceProblem> : null}
      <div className="station-access-editor__actions">
        <Button
          variant="danger"
          disabled={busy}
          onClick={onRemove}
          aria-label={
            device.kind === 'delegation'
              ? `Revoke access for ${device.name}`
              : thisDevice
                ? removalLabel
                : `${removalLabel} ${device.name}`
          }
        >
          {removalLabel}
        </Button>
        <div className="station-access-editor__decision">
          <Button
            disabled={busy}
            aria-label="Cancel access change"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            aria-label="Save access"
            aria-describedby={permissions ? previewId : undefined}
            disabled={busy || unchanged}
            onClick={() => onSave(tokens, openedScope)}
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}

/** What a refused or failed change says, by what the Station answered. */
function changeFailure(
  status: number,
  code: string | undefined,
  deviceName: string,
  attempted: string,
  rename: string,
) {
  if (status === 401) return 'Sign in again to change device access.';
  if (status === 403)
    return 'Only the Station’s operator, or a device allowed to manage device access, can change this.';
  if (status === 404) return `“${deviceName}” is no longer on this Station.`;
  if (code === 'device_name_taken')
    return `Another device is already called “${rename}”. Choose a different name.`;
  if (code === 'invalid_request' && attempted === 'rename')
    return 'A device name needs 1 to 64 characters, with no hidden characters.';
  if (status === 409)
    return `“${deviceName}” was changed somewhere else while this was open. Nothing was applied; reopen it to see its current access.`;
  return `This Station refused the change (HTTP ${status}). “${deviceName}” keeps its current access.`;
}

/**
 * One device: a table row (or a card on a phone) with its name, person, last
 * use and access, and the access editor under it while it is open.
 */
function DeviceEntry({
  device,
  person,
  showPerson,
  now,
  mobile,
  columns,
  menuColumn,
  thisDevice,
  editing,
  nameDraft,
  onDraft,
  onChoose,
  busy,
  problem,
  onToggleEdit,
  onStartRename,
  onCancelRename,
  onSave,
  onRename,
  onRemove,
  onShareLoad,
}: {
  device: PairedDevice;
  person: StationPerson | undefined;
  /** Whether the Station let this device read People at all. */
  showPerson: boolean;
  now: number;
  mobile: boolean;
  columns: number;
  /** Some row here has a menu, so Change and Remove line up in every row. */
  menuColumn: boolean;
  thisDevice: boolean;
  editing: AccessDraft | null;
  nameDraft: string | null;
  onDraft: (value: string) => void;
  onChoose: (draft: AccessDraft) => void;
  busy: boolean;
  problem: string | null;
  onToggleEdit: () => void;
  onStartRename: () => void;
  onCancelRename: () => void;
  onSave: (scope: PairingScope[], expectedScope: string) => void;
  onRename: (name: string) => Promise<boolean>;
  onRemove: () => void;
  onShareLoad: (shared: boolean) => void;
}) {
  const activity = describeDeviceActivity(device, now);
  const lastUsed = activity.lastUsedLabel.replace(/^Last used /, '');
  // What the device may use now, from the Station's own answer: its granted
  // scope capped by its person's role. The granted scope stays what an edit is
  // checked against.
  const effective =
    device.effectiveScope ??
    person?.devices.find((tied) => tied.id === device.id)?.effectiveScope;
  // Held below what it was granted: what it may use is a strict part of it.
  const grantedTokens = parsePairingScope(device.scope) ?? [];
  const effectiveTokens = parsePairingScope(effective ?? '') ?? [];
  const capped =
    effective !== undefined &&
    effectiveTokens.length < grantedTokens.length &&
    effectiveTokens.every((token) => grantedTokens.includes(token));
  const capNote = capped
    ? `${
        person
          ? `${person.displayName}’s ${STATION_GROUP_LABELS[person.group].label} role`
          : 'A person’s role'
      } caps this device to ${accessLabel(device, effective)}. It was granted ${accessLabel(device, device.scope)}.`
    : null;
  const mayChange = mayChangeAccess(device);
  const mayRename = device.viewerCanRename === true;
  const renaming = nameDraft !== null;
  const nameProblem = renaming ? problem : null;
  const editorProblem = !renaming && editing ? problem : null;
  const rowProblem = !renaming && !editing ? problem : null;
  const trigger = useRef<HTMLButtonElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<'rename' | 'access' | null>(null);
  const nameCell = (
    <DeviceName
      device={device}
      connectedLabel={connectedLabel(device, now)}
      thisDevice={thisDevice}
      busy={busy}
      draft={nameDraft}
      onDraft={onDraft}
      error={nameProblem}
      onCancelRename={onCancelRename}
      onRename={onRename}
    />
  );
  const shareLoad = device.sharesMachineLoad !== undefined && (
    <Toggle
      size="sm"
      checked={device.sharesMachineLoad}
      disabled={busy || device.viewerCanShareLoad !== true}
      label={`Share machine load with ${device.name}`}
      onChange={onShareLoad}
    />
  );
  const accessText = (
    <>
      {device.kind === 'delegation' && 'Incoming Station · '}
      {(isOwn(device, person)
        ? briefDeviceAccess(effective ?? device.scope)
        : null) ?? accessLabel(device, effective ?? device.scope)}
      {!mobile && shareLoad && (
        <div className="station-devices__share">
          <span aria-hidden="true">Share machine load</span>
          {shareLoad}
        </div>
      )}
      {!mayChange && (
        <div className="station-devices__note">
          Ask the operator to revoke this Station’s access.
        </div>
      )}
    </>
  );
  useLayoutEffect(() => {
    const previous = returnFocus.current;
    returnFocus.current = renaming ? 'rename' : editing ? 'access' : null;
    // Another device's editor may already have focus when a save settles.
    if (
      !previous ||
      returnFocus.current ||
      document.activeElement !== document.body
    )
      return;
    const target = previous === 'rename' || mobile ? menuTrigger : trigger;
    target.current?.focus();
  }, [editing, mobile, renaming]);
  const removeLabel =
    device.kind === 'delegation'
      ? 'Revoke access'
      : thisDevice
        ? 'Sign out'
        : PAIRING_LABELS.removeDevice;
  const removeName =
    device.kind === 'delegation'
      ? `Revoke access for ${device.name}`
      : thisDevice
        ? 'Sign out this device'
        : `${removeLabel} ${device.name}`;
  const renameAction = {
    key: 'rename',
    label: 'Rename',
    disabled: busy,
    onSelect: onStartRename,
  };
  const actions = !editing && !renaming && (mayChange || mayRename) && (
    <div className="station-device-actions">
      {mayChange && !mobile && (
        <>
          <Button
            ref={trigger}
            variant="secondary"
            aria-expanded={!!editing}
            aria-label={`Change what ${device.name} may do`}
            disabled={busy}
            onClick={onToggleEdit}
          >
            Change
          </Button>
          <Button
            variant="ghost"
            className="station-device-actions__remove"
            aria-label={removeName}
            disabled={busy}
            onClick={onRemove}
          >
            {removeLabel}
          </Button>
        </>
      )}
      {!mobile && !mayRename && menuColumn && (
        <span className="station-device-actions__none" />
      )}
      {(mobile || mayRename) && (
        <ActionOverflowMenu
          triggerRef={menuTrigger}
          label={`More for ${device.name}`}
          actions={[
            ...(mobile && mayChange
              ? [
                  {
                    key: 'change',
                    label: 'Change what it may do',
                    disabled: busy,
                    onSelect: onToggleEdit,
                  },
                ]
              : []),
            ...(mayRename ? [renameAction] : []),
            ...(mobile && mayChange
              ? [
                  {
                    key: 'remove',
                    label: thisDevice ? removeName : removeLabel,
                    tone: 'danger' as const,
                    disabled: busy,
                    onSelect: onRemove,
                  },
                ]
              : []),
          ]}
        />
      )}
    </div>
  );
  const nowCan = describeDevicePowers(effective ?? device.scope, {
    managesDevices: device.ownerStanding === true,
  });
  const editor = !editing ? null : isOwn(device, person) ? (
    <div className="station-access-editor">
      {nowCan ? <p className="station-access-editor__now">{nowCan}</p> : null}
      <DeviceAccessChoice
        scope={editing.openedScope}
        draft={editing.scope}
        onDraft={(scope) => onChoose({ ...editing, scope })}
        busy={busy}
        onSave={(scope) =>
          onSave(parsePairingScope(scope) ?? [], editing.openedScope)
        }
        onCancel={onToggleEdit}
      />
      {editorProblem ? <DeviceProblem>{editorProblem}</DeviceProblem> : null}
    </div>
  ) : (
    <AccessEditor
      device={device}
      thisDevice={thisDevice}
      draft={editing}
      onChoose={(choice) => onChoose({ ...editing, choice })}
      capNote={capNote}
      busy={busy}
      error={editorProblem}
      onSave={onSave}
      onCancel={onToggleEdit}
      onRemove={onRemove}
    />
  );
  const personCell = person ? (
    person.displayName
  ) : (
    <span
      className="station-devices__none"
      role="img"
      aria-label="Not linked to a person"
    >
      —
    </span>
  );
  const problemNote = rowProblem ? (
    <DeviceProblem>{rowProblem}</DeviceProblem>
  ) : null;
  if (mobile)
    return (
      <li className="station-device-card">
        <div className="station-device-card__head">
          {nameCell}
          {actions}
        </div>
        <dl className="station-device-card__facts">
          {showPerson && person ? (
            <div>
              <dt>Person</dt>
              <dd>{personCell}</dd>
            </div>
          ) : null}
          <div>
            <dt>Last used</dt>
            <dd>{lastUsed}</dd>
          </div>
          <div>
            <dt>Access</dt>
            <dd>{accessText}</dd>
          </div>
          {shareLoad && (
            <div>
              <dt aria-hidden="true">Share machine load</dt>
              <dd>{shareLoad}</dd>
            </div>
          )}
        </dl>
        {capNote && !editing ? (
          <p className="station-devices__note">{capNote}</p>
        ) : null}
        {problemNote}
        {editor}
      </li>
    );
  return (
    <>
      <tr>
        <td>{nameCell}</td>
        {showPerson ? <td>{personCell}</td> : null}
        <td className="station-devices__last-used">{lastUsed}</td>
        <td>
          {accessText}
          {capNote && !editing ? (
            <span className="station-devices__note">{capNote}</span>
          ) : null}
        </td>
        <td>{actions}</td>
      </tr>
      {editor ? (
        <tr className="station-devices__editor-row">
          <td colSpan={columns}>{editor}</td>
        </tr>
      ) : null}
      {problemNote ? (
        <tr className="station-devices__problem-row">
          <td colSpan={columns}>{problemNote}</td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * Your devices, as a table: device, person, last used and access, with
 * the access editor under the row. Raising or lowering access, renaming and
 * removing all go to the Station's existing routes with their existing
 * guards; an operator session confirms each one with a passkey
 * ("Confirm it's you"). People caps what a person's device may be given.
 * A refusal or a cancelled confirmation shows beside the device it concerns.
 */
export function StationDevices() {
  const scope = useHostRequestAuthorityScope();
  if (!scope?.isCurrent())
    return (
      <ErrorState
        variant="compact"
        title="Reconnect to this Station to manage access"
      />
    );
  // A dialog or passkey review belongs to one sign-in, even at the same address.
  return (
    <DeviceInventory
      key={JSON.stringify([scope.apiBase, scope.authorityKey])}
      scope={scope}
    />
  );
}

/** A first answer still on its way. A failed or paused read holds nothing. */
function arriving(read: { isLoading: boolean; failureCount: number }) {
  return read.isLoading && read.failureCount === 0;
}

function DeviceInventory({
  scope,
}: {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const request = useSyncExternalStore(
    navigationStore.subscribe,
    () => new URLSearchParams(window.location.search).get('request'),
    () => null,
  );
  const isMobile = useIsMobile();
  const section = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const list = section.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    // A sidebar or dock may leave less than a table's width on desktop.
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < 840);
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  const cards = isMobile || narrow;
  const { query, devices } = useDevicesWithAccess(scope);
  const people = useStationPeopleQuery();
  // Requests sit above the devices and people add a line to each. Wait for
  // both, so neither moves a device's buttons as someone reaches for them.
  const attention = useAttentionQuery(scope.apiBase);
  const loading = query.isPending || arriving(attention) || arriving(people);
  const admin = useDeviceAdmin(scope);
  const stationName = useThisStationName() ?? 'This Station';
  const thisDeviceId = useThisDeviceId();
  const onBrowserRemoved = useContext(BrowserSessionRemoved);
  // Switching between cards and rows remounts the editors. Keep the original
  // scope with the selection so a resize cannot refresh the save precondition.
  const [editing, setEditing] = useState<AccessDraft | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [confirmRemove, setConfirmRemove] = useState<PairedDevice | null>(null);
  const canContinueEdit =
    !editing ||
    devices?.some(
      (device) => device.id === editing.id && mayChangeAccess(device),
    );
  useLayoutEffect(() => {
    if (canContinueEdit) return;
    setEditing(null);
    setConfirmRemove(null);
  }, [canContinueEdit]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const now = Date.now();
  // The Person column exists only when the Station let this device read
  // People: without it there is nobody to name, and a guess would be a claim.
  const showPerson = people.data !== undefined;

  const setProblem = (id: string, message: string | null) =>
    setProblems((current) => {
      const { [id]: _dropped, ...rest } = current;
      return message === null ? rest : { ...rest, [id]: message };
    });

  async function act(
    device: PairedDevice,
    work: () => Promise<Response>,
    what: 'rename' | 'access' | 'remove' | 'share',
    attemptedName = '',
  ): Promise<boolean> {
    setProblem(device.id, null);
    setBusy(device.id);
    try {
      const response = await work();
      if (!response.ok) {
        const body: { error?: unknown } | null = await response
          .json()
          .catch(() => null);
        // Keep the draft's original precondition. Reopening reads the new grant.
        if (
          what === 'access' &&
          response.status === 409 &&
          body?.error === 'scope_changed' &&
          scope.isCurrent()
        )
          await query.refetch();
        setProblem(
          device.id,
          changeFailure(
            response.status,
            typeof body?.error === 'string' ? body.error : undefined,
            device.name,
            what,
            attemptedName,
          ),
        );
        return false;
      }
      if (what === 'remove' && device.id === thisDeviceId && onBrowserRemoved) {
        // A late approval belongs to the sign-in that requested it.
        if (scope.isCurrent()) onBrowserRemoved();
      } else {
        await admin.refresh();
      }
      return true;
    } catch (error) {
      setProblem(
        device.id,
        error instanceof DeviceAdminError
          ? error.message
          : describeStationFailure(error).body,
      );
      return false;
    } finally {
      setBusy((current) => (current === device.id ? null : current));
    }
  }

  const save = (
    device: PairedDevice,
    scope: PairingScope[],
    expected: string,
  ) =>
    act(
      device,
      () =>
        admin.request(`/api/pairing/devices/${device.id}/scope`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope, expectedScope: expected }),
        }),
      'access',
    ).then((done) => {
      if (done) setEditing((current) => (current === editing ? null : current));
    });

  const rename = (device: PairedDevice, name: string) =>
    act(
      device,
      () =>
        admin.request(`/api/pairing/devices/${device.id}/name`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      'rename',
      name,
    );

  const shareLoad = (device: PairedDevice, shared: boolean) =>
    act(
      device,
      () =>
        admin.request(`/api/pairing/devices/${device.id}/machine-load`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shared }),
        }),
      'share',
    );

  const remove = (device: PairedDevice) =>
    act(
      device,
      () =>
        admin.request(`/api/pairing/devices/${device.id}`, {
          method: 'DELETE',
        }),
      'remove',
    ).then((done) => {
      setConfirmRemove(null);
      if (done)
        setEditing((current) => (current?.id === device.id ? null : current));
    });

  let body: React.ReactNode;
  if (loading) body = <SkeletonList count={3} label="Loading devices" />;
  else if (
    query.error instanceof StationHttpError &&
    query.error.status === 403
  )
    body = (
      <Empty
        variant="compact"
        icon={<LockGlyph />}
        label="Device list restricted"
        description="To review other devices, open Your devices on the computer running Station."
      />
    );
  else if (query.isError || !devices)
    body = (
      <ErrorState
        variant="compact"
        title="Devices could not be loaded"
        description={
          query.error instanceof StationHttpError && query.error.status === 401
            ? 'Sign in again to view devices.'
            : 'Check your connection to the Station and try again.'
        }
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
      />
    );
  else if (devices.length === 0)
    body = (
      <Empty
        variant="compact"
        label="Devices appear here once you approve them"
        description="Add your phone, or sign in from another browser."
      />
    );
  else {
    const entry = (device: PairedDevice, columns: number, person: boolean) => (
      <DeviceEntry
        key={device.id}
        device={device}
        person={holderOf(device, people.data)}
        showPerson={person}
        now={now}
        mobile={cards}
        columns={columns}
        menuColumn={devices.some((other) => other.viewerCanRename === true)}
        thisDevice={device.id === thisDeviceId}
        editing={editing?.id === device.id ? editing : null}
        onChoose={setEditing}
        nameDraft={renaming?.id === device.id ? renaming.name : null}
        onDraft={(name) => setRenaming({ id: device.id, name })}
        busy={busy === device.id}
        problem={problems[device.id] ?? null}
        onToggleEdit={() => {
          setProblem(device.id, null);
          setEditing(
            editing?.id === device.id
              ? null
              : { id: device.id, openedScope: device.scope },
          );
        }}
        onStartRename={() => {
          setProblem(device.id, null);
          setRenaming({ id: device.id, name: device.name });
        }}
        onCancelRename={() => {
          setProblem(device.id, null);
          setRenaming((current) => (current === renaming ? null : current));
        }}
        onSave={(scope, expected) => void save(device, scope, expected)}
        onRename={(name) => rename(device, name)}
        onRemove={() => setConfirmRemove(device)}
        onShareLoad={(shared) => void shareLoad(device, shared)}
      />
    );
    const own = devices.filter((device) =>
      isOwn(device, holderOf(device, people.data)),
    );
    const others = devices.filter((device) => !own.includes(device));
    const list = (items: PairedDevice[], person: boolean, label: string) => {
      const columns = person ? 5 : 4;
      return cards ? (
        <ul className="station-devices__stack" aria-label={label}>
          {items.map((device) => entry(device, columns, person))}
        </ul>
      ) : (
        <table className="station-devices__table" aria-label={label}>
          <thead>
            <tr>
              <th scope="col">Device</th>
              {person ? <th scope="col">Person</th> : null}
              <th scope="col" className="station-devices__last-used">
                Last used
              </th>
              <th scope="col">Access</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>{items.map((device) => entry(device, columns, person))}</tbody>
        </table>
      );
    };
    // Somebody alone sees one plain list. Devices linked to a person and other
    // Stations get their own, once there are any.
    body = (
      <>
        {own.length > 0 ? list(own, false, 'Your devices') : null}
        {others.length > 0 ? (
          <>
            <h2 className="station-devices__group">
              Linked to a person or another Station
            </h2>
            {list(others, showPerson, 'Linked to a person or another Station')}
          </>
        ) : null}
      </>
    );
  }

  // Nearby discovery is the Station's own setting: it is offered only where
  // this device is on the Station's computer, and not under a managed policy
  // that allows no remote clients.
  const platform = usePlatformProfile();
  const managedRemoteClientsLimit = useManagedRemoteClientsLimit();
  const nearbyDiscoveryOffered =
    hasLocalStationForProfile(platform) && !managedRemoteClientsLimit;
  const removingThisDevice =
    confirmRemove !== null && confirmRemove.id === thisDeviceId;
  return (
    <div ref={section} className="station-section station-devices">
      <PageCreateAction
        label={PAIRING_LABELS.connectDevice}
        headerLabel="Add"
        headerClassName="station-devices__connect"
        phone="header"
        onClick={() => openConnectionsModal({ mode: 'pair-host' })}
      />
      <div className="station-devices__layout">
        <div className="station-devices__main">
          <PendingAccessRequests focusRequest={request} />
          {body}
        </div>
        <div className="station-devices__side">
          <AllowedAddresses stationName={stationName} admin={admin} />
          {nearbyDiscoveryOffered ? (
            <NearbyDiscovery stationName={stationName} />
          ) : null}
          {/* Loads late, so it stays last: nothing below it can move. */}
          {!managedRemoteClientsLimit && devices && !query.isError ? (
            <ConversationMcpPreview
              local={hasLocalStationForProfile(platform)}
            />
          ) : null}
        </div>
      </div>
      <ConfirmModal
        isOpen={confirmRemove !== null}
        title={
          confirmRemove?.kind === 'delegation'
            ? `Revoke access for ${confirmRemove.name}?`
            : removingThisDevice
              ? 'Sign out this device?'
              : confirmRemove
                ? `Remove ${confirmRemove.name}?`
                : 'Remove?'
        }
        message={
          confirmRemove?.kind === 'delegation'
            ? `${confirmRemove.name} loses this grant on ${stationName} immediately. Running work may continue, and the sending Station keeps its saved connection.`
            : confirmRemove
              ? removingThisDevice
                ? `${currentDeviceNoun().sentenceStart} loses access to ${stationName} immediately. To use it here again you will need a new sign-in link or code.`
                : `${confirmRemove.name} loses access to ${stationName} immediately. It can connect again later.`
              : ''
        }
        confirmLabel={
          confirmRemove?.kind === 'delegation'
            ? 'Revoke access'
            : removingThisDevice
              ? 'Sign out'
              : PAIRING_LABELS.removeDevice
        }
        variant="danger"
        // The same bottom sheet "Confirm it's you" uses on a phone.
        overlayClassName="responsive-sheet"
        pending={busy !== null}
        onConfirm={() => confirmRemove && void remove(confirmRemove)}
        onCancel={() => setConfirmRemove(null)}
      />
      {admin.review ? (
        <ConfirmWithPasskey
          stationName={stationName}
          reviewUrl={admin.review.reviewUrl}
          onClose={admin.review.close}
        />
      ) : null}
    </div>
  );
}

const loadConversationMcpAccess = () => import('./ConversationMcpAccess');
const mcpSurface = { id: 'conversation-mcp', label: 'Station in other apps' };

function ConversationMcpPreview({ local }: { local: boolean }) {
  const scope = useHostRequestAuthorityScope();
  const enabled = !!scope?.isCurrent();
  const previews = useFeaturePreviewsQuery(scope?.apiBase, { enabled }, scope);
  if (
    !enabled ||
    previews.isError ||
    !previews.data?.some((p) => p.id === mcpSurface.id && p.enabled)
  )
    return null;
  return (
    <LazyBoundary
      load={loadConversationMcpAccess}
      componentProps={{ local }}
      surface={mcpSurface}
      pending={<SkeletonList count={1} label="Loading MCP setup" />}
      shareAcrossMounts
    />
  );
}
