import {
  COLLABORATOR_MANAGEMENT_CHOICE,
  closestBasePreset,
  describeDeviceAccountBinding,
  describeDeviceActivity,
  describeDeviceScope,
  type ScopeBaseChoice,
  scopeChoiceTokens,
} from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts';
import {
  PAIRING_SCOPE_PRESETS,
  type PairingScope,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import {
  capScopeToGroup,
  STATION_GROUP_LABELS,
  type StationGroup,
  type StationPerson,
} from '@kontourai/station-contracts/station-groups';
import { useStationPeopleQuery } from '@kontourai/station-sdk';
import { useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageCreateAction } from '../../components/PageCreateAction';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { useIsMobile } from '../../hooks/useIsMobile';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { describeStationFailure } from '../../utils/stationFailure';
import { DeviceName } from './DeviceName';
import { DeviceAdminError, useDeviceAdmin } from './device-admin';
import { PendingAccessRequests } from './PendingAccessRequests';
import { useDevicesWithAccess } from './useStationData';

/** The four choices the editor offers; the labels and meanings are the Station's. */
const ACCESS_OPTIONS: ReadonlyArray<{
  choice: ScopeBaseChoice;
  label: string;
  detail: string;
}> = [
  {
    choice: 'read-only',
    label: 'Read-only',
    detail: 'Can view and stream state. Cannot change anything.',
  },
  {
    choice: 'delegation',
    label: 'Delegation',
    detail: 'Can read and operate. No terminal.',
  },
  {
    choice: 'standard',
    label: 'Standard',
    detail: 'Can read, operate, and open a terminal.',
  },
  {
    choice: COLLABORATOR_MANAGEMENT_CHOICE,
    label: 'Participate in shared Projects',
    detail:
      'Lets this browser send replies and take actions its person’s Project role allows.',
  },
];

/** The scope a base choice grants, before any other permission the device keeps. */
function choiceScope(choice: ScopeBaseChoice): PairingScope[] {
  return choice === COLLABORATOR_MANAGEMENT_CHOICE
    ? [...PAIRING_SCOPE_PRESETS.delegation]
    : [...PAIRING_SCOPE_PRESETS[choice]];
}

/**
 * Whether a person's role lets a device of theirs hold every permission in
 * `tokens`: the Station's own cap (`capScopeToGroup`) removes the governed
 * permissions the role does not allow, so an option that would lose one is
 * capped.
 */
function groupAllows(group: StationGroup, tokens: PairingScope[]): boolean {
  const kept = parsePairingScope(capScopeToGroup(tokens.join(' '), group));
  return kept !== null && tokens.every((token) => kept.includes(token));
}

/** The person's own words for a device's holder: "You", or their name. */
function holderOf(
  device: PairedDevice,
  people: readonly StationPerson[] | undefined,
): StationPerson | undefined {
  return people?.find((person) =>
    person.devices.some((tied) => tied.id === device.id),
  );
}

function AccessEditor({
  device,
  person,
  busy,
  onSave,
  onRemove,
  onCancel,
}: {
  device: PairedDevice;
  person: StationPerson | undefined;
  busy: boolean;
  onSave: (scope: PairingScope[], expectedScope: string) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const accountBound = describeDeviceAccountBinding(device) !== null;
  const [openedScope] = useState(device.scope);
  const [choice, setChoice] = useState<ScopeBaseChoice | null>(() =>
    closestBasePreset(device.scope),
  );
  // Whatever else the device was granted (home control, device
  // administration and the rest) is kept: this editor chooses the base level,
  // and removing a permission it does not show would be a silent change.
  const kept = useMemo(
    () =>
      new Set(
        (parsePairingScope(device.scope) ?? []).filter(
          (token) =>
            !PAIRING_SCOPE_PRESETS.standard.includes(
              token as (typeof PAIRING_SCOPE_PRESETS.standard)[number],
            ),
        ),
      ),
    [device.scope],
  );
  const tokens =
    choice === null ? [] : scopeChoiceTokens(choice, new Set(kept));
  return (
    <div className="station-access-editor">
      <fieldset
        className="station-access-editor__options"
        disabled={busy}
        aria-label={`Access for ${device.name}`}
      >
        {ACCESS_OPTIONS.map((option) => {
          const capped =
            person !== undefined &&
            !groupAllows(person.group, choiceScope(option.choice));
          const needsAccount =
            option.choice === COLLABORATOR_MANAGEMENT_CHOICE && !accountBound;
          const disabled = capped || needsAccount;
          return (
            <label
              key={option.choice}
              className={`station-access-option${disabled ? ' station-access-option--disabled' : ''}`}
            >
              <input
                type="radio"
                name={`access-${device.id}`}
                checked={choice === option.choice}
                disabled={disabled}
                onChange={() => setChoice(option.choice)}
              />
              <span>
                <strong>{option.label}</strong>
                <span className="station-access-option__detail">
                  {capped && person
                    ? `${person.displayName}’s ${STATION_GROUP_LABELS[person.group].label} role caps this.`
                    : needsAccount
                      ? 'Only for a browser signed in to an account.'
                      : option.detail}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <div className="station-access-editor__actions">
        <Button size="sm" variant="danger" disabled={busy} onClick={onRemove}>
          Remove device
        </Button>
        <Button size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={busy || tokens.length === 0}
          onClick={() => onSave(tokens, openedScope)}
        >
          Save access
        </Button>
      </div>
    </div>
  );
}

/** What a refused or failed change says, by what the Station answered. */
function changeFailure(status: number, deviceName: string, what: string) {
  if (status === 401) return `Sign in as operator to ${what} with a passkey.`;
  if (status === 403)
    return `Changing ${what === 'remove this device' ? 'devices' : 'device access'} needs Manage device access and a principal this Station’s account policy allows. Only the Station operator can grant that.`;
  if (status === 404) return `“${deviceName}” is no longer on this Station.`;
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
  now,
  mobile,
  editing,
  busy,
  onToggleEdit,
  onSave,
  onRename,
  onRemove,
}: {
  device: PairedDevice;
  person: StationPerson | undefined;
  now: number;
  mobile: boolean;
  editing: boolean;
  busy: boolean;
  onToggleEdit: () => void;
  onSave: (scope: PairingScope[], expectedScope: string) => void;
  onRename: (name: string) => Promise<boolean | undefined | void>;
  onRemove: () => void;
}) {
  const activity = describeDeviceActivity(device, now);
  const lastUsed = activity.lastUsedLabel.replace(/^Last used /, '');
  const effective = person?.devices.find(
    (tied) => tied.id === device.id,
  )?.effectiveScope;
  const capNote =
    person && effective !== undefined && effective !== device.scope
      ? `${person.displayName}’s ${STATION_GROUP_LABELS[person.group].label} role caps this device to ${describeDeviceScope(effective)}.`
      : null;
  const nameCell = (
    <DeviceName
      device={device}
      pairedLabel={activity.pairedLabel}
      busy={busy}
      onRename={onRename}
    />
  );
  const accessButton = (
    <Button
      size="sm"
      aria-expanded={editing}
      aria-label={`Change access for ${device.name}`}
      disabled={busy}
      onClick={onToggleEdit}
    >
      {describeDeviceScope(device.scope)}
    </Button>
  );
  const editor = editing ? (
    <AccessEditor
      device={device}
      person={person}
      busy={busy}
      onSave={onSave}
      onRemove={onRemove}
      onCancel={onToggleEdit}
    />
  ) : null;
  if (mobile)
    return (
      <li className="station-device-card">
        {nameCell}
        <dl className="station-device-card__facts">
          <div>
            <dt>Person</dt>
            <dd>{person?.displayName ?? 'You'}</dd>
          </div>
          <div>
            <dt>Last used</dt>
            <dd>{lastUsed}</dd>
          </div>
          <div>
            <dt>Access</dt>
            <dd>{accessButton}</dd>
          </div>
        </dl>
        {capNote ? <p className="station-devices__note">{capNote}</p> : null}
        {editor}
      </li>
    );
  return (
    <>
      <tr>
        <td>{nameCell}</td>
        <td>{person?.displayName ?? 'You'}</td>
        <td>{lastUsed}</td>
        <td>
          {accessButton}
          {capNote ? (
            <span className="station-devices__note">{capNote}</span>
          ) : null}
        </td>
      </tr>
      {editor ? (
        <tr className="station-devices__editor-row">
          <td colSpan={4}>{editor}</td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * Devices with access, as a table: device, person, last used and access, with
 * the access editor under the row. Raising or lowering access, renaming and
 * removing all go to the Station's existing routes with their existing
 * guards; an operator session confirms each one with a passkey
 * ("Confirm it's you"). People caps what a person's device may be given.
 */
export function StationDevices() {
  const isMobile = useIsMobile();
  const { query, devices } = useDevicesWithAccess();
  const people = useStationPeopleQuery();
  const admin = useDeviceAdmin();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<PairedDevice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const now = Date.now();

  async function act(
    device: PairedDevice,
    work: () => Promise<Response>,
    what: string,
  ): Promise<boolean> {
    setProblem(null);
    setBusy(device.id);
    try {
      const response = await work();
      if (!response.ok) {
        setProblem(changeFailure(response.status, device.name, what));
        return false;
      }
      await admin.refresh();
      return true;
    } catch (error) {
      setProblem(
        error instanceof DeviceAdminError
          ? error.message
          : describeStationFailure(error).body,
      );
      return false;
    } finally {
      setBusy(null);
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
      'change device access',
    ).then((done) => done && setEditing(null));

  const rename = (device: PairedDevice, name: string) =>
    act(
      device,
      () =>
        admin.request(`/api/pairing/devices/${device.id}/name`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      'rename this device',
    );

  const remove = (device: PairedDevice) =>
    act(
      device,
      () =>
        admin.request(`/api/pairing/devices/${device.id}`, {
          method: 'DELETE',
        }),
      'remove this device',
    ).then((done) => {
      if (done) {
        setConfirmRemove(null);
        setEditing(null);
      }
    });

  let body: React.ReactNode;
  if (query.isPending)
    body = <SkeletonList count={3} label="Loading devices" />;
  else if (query.isError || !devices)
    body = (
      <ErrorState
        variant="compact"
        title="Devices could not be loaded"
        description="Listing devices needs Manage device access. Ask the Station operator to review this device."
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
        label="No device has access yet"
        description="Connect a phone or computer, and it appears here once you approve it."
      />
    );
  else {
    const entries = devices.map((device) => (
      <DeviceEntry
        key={device.id}
        device={device}
        person={holderOf(device, people.data)}
        now={now}
        mobile={isMobile}
        editing={editing === device.id}
        busy={busy === device.id}
        onToggleEdit={() =>
          setEditing(editing === device.id ? null : device.id)
        }
        onSave={(scope, expected) => void save(device, scope, expected)}
        onRename={(name) => rename(device, name)}
        onRemove={() => setConfirmRemove(device)}
      />
    ));
    body = isMobile ? (
      <ul className="station-devices__stack">{entries}</ul>
    ) : (
      <table className="station-devices__table">
        <thead>
          <tr>
            <th scope="col">Device</th>
            <th scope="col">Person</th>
            <th scope="col">Last used</th>
            <th scope="col">Access</th>
          </tr>
        </thead>
        <tbody>{entries}</tbody>
      </table>
    );
  }

  return (
    <div className="station-section">
      <PageCreateAction
        label="Connect a device"
        phone="inline"
        onClick={() => openConnectionsModal({ mode: 'pair-host' })}
      />
      <PendingAccessRequests />
      {body}
      {devices && devices.length > 0 ? (
        <p className="station-devices__footnote">
          Removing a device or raising its access asks you to confirm with your
          passkey.
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="station-devices__error">
          {problem}
        </p>
      ) : null}
      <ConfirmModal
        isOpen={confirmRemove !== null}
        title="Remove this device?"
        message={
          confirmRemove
            ? `${confirmRemove.name} loses access to this Station immediately. It can connect again later.`
            : ''
        }
        confirmLabel="Remove"
        variant="danger"
        pending={busy !== null}
        onConfirm={() => confirmRemove && void remove(confirmRemove)}
        onCancel={() => setConfirmRemove(null)}
      />
      <Dialog
        open={admin.review !== null}
        title="Confirm it’s you"
        closeLabel="Cancel confirmation"
        onClose={admin.cancelReview}
        footer={<Button onClick={admin.cancelReview}>Cancel</Button>}
      >
        <p>
          Confirm with your passkey to finish. Nothing is applied until you do.
        </p>
        {admin.review ? (
          <p>
            <a href={admin.review.reviewUrl} target="_blank" rel="noreferrer">
              Open the confirmation
            </a>
          </p>
        ) : null}
      </Dialog>
    </div>
  );
}
