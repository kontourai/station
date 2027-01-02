import type { PairedDevice } from '@kontourai/station-contracts';
import type { PairingScope } from '@kontourai/station-contracts/environment-security';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import { useState } from 'react';
import {
  describeDelegationStanding,
  describeDeviceAccountBinding,
  describeDeviceActivity,
  describeDeviceProvenance,
  describeDeviceRevocation,
  describeDeviceScope,
  partitionPairedDevices,
} from '../../core/deviceActivity';
import {
  asksWhoseBeforeDeleting,
  waitingForOwner,
} from '../../core/deviceOwnerRequests';
import { DeviceScopeEditor } from './DeviceScopeEditor';

interface PairedDeviceListProps {
  devices: readonly PairedDevice[];
  /** Passed in rather than read here so labels re-render on the owner's tick. */
  now: number;
  onRevoke: (device: PairedDevice) => void;
  onRemoveRevoked: (device: PairedDevice, wasMine?: boolean) => void;
  /** station#3816: apply a new scope to a live device. */
  onChangeScope: (
    device: PairedDevice,
    scope: PairingScope[],
    expectedScope: string,
  ) => void;
  /** Devices with a mutation in flight; their controls stay disabled. */
  busyIds: ReadonlySet<string>;
  /** Rendered in place of the list when the host has no devices at all. */
  emptyMessage?: string;
  readOnly?: boolean;
}

function DeviceRow({
  device,
  now,
  onRevoke,
  onRemoveRevoked,
  onChangeScope,
  busy,
}: {
  device: PairedDevice;
  now: number;
  onRevoke: (device: PairedDevice) => void;
  onRemoveRevoked: (device: PairedDevice, wasMine?: boolean) => void;
  onChangeScope: (
    device: PairedDevice,
    scope: PairingScope[],
    expectedScope: string,
  ) => void;
  busy: boolean;
}) {
  // Revoking is destructive and security-relevant, so it takes two deliberate
  // clicks. An inline confirm rather than window.confirm: a native dialog
  // blocks the page, and the repo's own guidance rules it out for prompts.
  const [confirming, setConfirming] = useState(false);
  // station#3816: the scope editor and the revoke confirm are mutually
  // exclusive — one question at a time in a row this small.
  const [editingScope, setEditingScope] = useState(false);
  const [askingWhose, setAskingWhose] = useState(false);
  const activity = describeDeviceActivity(device, now);
  const provenance = describeDeviceProvenance(device);
  const accountBinding = describeDeviceAccountBinding(device);
  const revocation = describeDeviceRevocation(device);
  const activityDetail =
    activity.revokedLabel ??
    (device.connectedClients
      ? null
      : activity.recentlyActive
        ? 'Recent request activity'
        : activity.lastUsedLabel);
  // station#3845: what this device can delegate NOW, not what it was minted
  // for — its scope is editable, so the claim has to be re-derived.
  const delegation = describeDelegationStanding(device);
  const waiting = waitingForOwner(device);

  return (
    <div className="station-connect-row station-connect-row--static">
      <div className="station-connect-row__body">
        <div className="station-connect-row__name-line">
          <div className="station-connect-row__name">{device.name}</div>
          {delegation && (
            <span className="station-connect-chip" title={delegation.title}>
              {delegation.label}
            </span>
          )}
          {device.connectedClients && (
            <span className="station-connect-chip">
              Connected now
              {device.connectedClients.sessionCount > 1
                ? ` · ${device.connectedClients.sessionCount} sessions`
                : ''}
            </span>
          )}
          {!device.connectedClients && activity.recentlyActive && (
            <span className="station-connect-chip">Active recently</span>
          )}
          {/* #4519: suspended by a managed policy is not access, and not
              revocation either: the device keeps its Revoke action. */}
          {device.revokedAt === null && device.suspended && (
            <span className="station-connect-chip">
              Suspended by {device.suspended.organization}’s policy
            </span>
          )}
          {device.revokedAt === null &&
            !device.suspended &&
            (waiting !== undefined || !device.connectedClients) && (
              <span className="station-connect-chip">
                {waiting ?? 'Has access'}
              </span>
            )}
        </div>
        <div className="station-connect-row__meta">
          {describeDeviceScope(device.scope)} · {activity.pairedLabel}
          {provenance ? ` · ${provenance}` : ''}
          {accountBinding ? ` · ${accountBinding}` : ''}
        </div>
        {(activityDetail || revocation) && (
          <div className="station-connect-row__meta">
            {[activityDetail, revocation].filter(Boolean).join(' · ')}
          </div>
        )}
      </div>
      {device.revokedAt === null ? (
        <div className="station-connect-row__actions station-connect-row__actions--static">
          {confirming ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirming(false);
                  onRevoke(device);
                }}
                className="station-connect-btn station-connect-btn--danger station-connect-btn--inline"
              >
                Confirm
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(false)}
                className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
              >
                Cancel
              </button>
            </>
          ) : editingScope ? null : (
            <>
              {/* Its question comes first; what it may do is asked after. */}
              {!(waiting && device.viewerCanAnswerOwner) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditingScope(true)}
                  aria-label={`Change access for ${device.name}`}
                  className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
                >
                  Change access
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                aria-label={`${PAIRING_LABELS.removeDevice} ${device.name}`}
                className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
              >
                {PAIRING_LABELS.removeDevice}
              </button>
            </>
          )}
        </div>
      ) : askingWhose ? null : (
        <div className="station-connect-row__actions station-connect-row__actions--static">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              asksWhoseBeforeDeleting(device)
                ? setAskingWhose(true)
                : onRemoveRevoked(device)
            }
            aria-label={`Remove the record for ${device.name}`}
            className="station-connect-btn station-connect-btn--secondary station-connect-btn--inline"
          >
            Remove record
          </button>
        </div>
      )}
      {askingWhose && (
        <fieldset className="station-connect-whose">
          <legend>Was this your device?</legend>
          <p className="station-connect-row__meta">
            If it was, its older chats stay yours. If not, you can’t open them
            any more. You can’t change this later.
          </p>
          <div className="station-connect-footer">
            {(
              [
                ['It was mine', () => onRemoveRevoked(device, true)],
                ['Somebody else’s', () => onRemoveRevoked(device)],
                ['Cancel', undefined],
              ] as const
            ).map(([label, remove]) => (
              <button
                key={label}
                type="button"
                disabled={busy}
                className="station-connect-btn station-connect-btn--secondary"
                onClick={() => {
                  setAskingWhose(false);
                  remove?.();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {editingScope && device.revokedAt === null && (
        <DeviceScopeEditor
          deviceName={device.name}
          currentScope={device.scope}
          busy={busy}
          accountBound={describeDeviceAccountBinding(device) !== null}
          onApply={(scope, expectedScope) => {
            setEditingScope(false);
            onChangeScope(device, scope, expectedScope);
          }}
          onCancel={() => setEditingScope(false)}
        />
      )}
    </div>
  );
}

/**
 * The paired devices of one Station host, split into what still has access and
 * what has been turned off.
 *
 * Shared by the host pairing flow and the standalone devices panel so the two
 * cannot drift into showing different things about the same registry.
 */
export function PairedDeviceList({
  devices,
  now,
  onRevoke,
  onRemoveRevoked,
  onChangeScope,
  busyIds,
  readOnly = false,
  emptyMessage = 'No devices are paired with this Station yet.',
}: PairedDeviceListProps) {
  const { active, revoked } = partitionPairedDevices(devices);

  if (devices.length === 0) {
    return <p className="station-connect-empty">{emptyMessage}</p>;
  }

  return (
    <>
      <section
        aria-label="Devices with access"
        className="station-connect-list"
      >
        <strong className="station-connect-section-title">
          Devices with access
        </strong>
        {active.length === 0 ? (
          <p className="station-connect-empty">
            No device currently has access.
          </p>
        ) : (
          active.map((device) => (
            <DeviceRow
              key={device.id}
              device={device}
              now={now}
              onRevoke={onRevoke}
              onRemoveRevoked={onRemoveRevoked}
              onChangeScope={onChangeScope}
              busy={readOnly || busyIds.has(device.id)}
            />
          ))
        )}
      </section>

      {revoked.length > 0 && (
        <section aria-label="Removed devices" className="station-connect-list">
          <strong className="station-connect-section-title">Removed</strong>
          {revoked.map((device) => (
            <DeviceRow
              key={device.id}
              device={device}
              now={now}
              onRevoke={onRevoke}
              onRemoveRevoked={onRemoveRevoked}
              onChangeScope={onChangeScope}
              busy={readOnly || busyIds.has(device.id)}
            />
          ))}
        </section>
      )}
    </>
  );
}
