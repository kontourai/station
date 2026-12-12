import { describeDeviceAccountBinding } from '@kontourai/station-connect';
import type { PairedDevice } from '@kontourai/station-contracts';
import { Input } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Tag } from '../../components/Tag';

/** The longest device name the Station accepts. */
const DEVICE_NAME_MAX_LENGTH = 64;

function DeviceIdentity({
  device,
  thisDevice,
}: {
  device: PairedDevice;
  thisDevice: boolean;
}) {
  const account = describeDeviceAccountBinding(device);
  return (
    <>
      <span className="station-device-name__line">
        <strong>{device.name}</strong>
        {thisDevice ? <Tag>This device</Tag> : null}
      </span>
      {account ? (
        <bdi className="station-device-name__account">{account}</bdi>
      ) : null}
    </>
  );
}

/**
 * A device's name and when it connected, with an inline rename where the
 * Station would take one. The Station names a device by its browser and system
 * when it connects, and only its operator (or a device allowed to manage
 * access, and then never its own record) can change that name; the Station
 * refuses a name another device already has.
 *
 * The draft stays open, as typed, until the Station accepts it: a refused
 * name (taken, malformed, not allowed) says why under the field and keeps what
 * was written.
 */
export function DeviceName({
  device,
  connectedLabel,
  thisDevice,
  canRename,
  busy,
  renaming,
  error,
  onStartRename,
  onCancelRename,
  onRename,
}: {
  device: PairedDevice;
  connectedLabel: string;
  /** This browser's own device: marked, so nobody removes it by mistake. */
  thisDevice: boolean;
  /**
   * Whether the Station would accept a rename from this browser: Rename is
   * offered only then, because a refused request is not worth offering. It is
   * the Station's own answer for this device, not a guess from the tag above.
   */
  canRename: boolean;
  busy: boolean;
  renaming: boolean;
  /** Why the last rename was not applied, shown under the field. */
  error: string | null;
  onStartRename: () => void;
  onCancelRename: () => void;
  /** Resolves true once the Station applied the name. */
  onRename: (name: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(device.name);
  if (!renaming)
    return (
      <div className="station-device-name">
        <DeviceIdentity device={device} thisDevice={thisDevice} />
        <span className="station-device-name__meta">
          {connectedLabel}
          {canRename ? (
            <>
              {' '}
              ·{' '}
              <Button
                variant="ghost"
                tone="link"
                aria-label={`Rename ${device.name}`}
                disabled={busy}
                onClick={() => {
                  setDraft(device.name);
                  onStartRename();
                }}
              >
                Rename
              </Button>
            </>
          ) : null}
        </span>
      </div>
    );
  const trimmed = draft.trim();
  const inputId = `device-name-${device.id}`;
  return (
    <form
      className="station-device-name station-device-name--editing"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed === '' || busy) return;
        if (trimmed === device.name) return onCancelRename();
        void onRename(trimmed).then((applied) => {
          if (applied) onCancelRename();
        });
      }}
    >
      <label htmlFor={inputId} className="station-device-name__label">
        New name for {device.name}
      </label>
      <div className="station-device-name__field">
        <Input
          id={inputId}
          type="text"
          value={draft}
          maxLength={DEVICE_NAME_MAX_LENGTH}
          invalid={error !== null}
          aria-describedby={error ? `${inputId}-error` : undefined}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={busy || trimmed === ''}
        >
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={onCancelRename}
        >
          Cancel
        </Button>
      </div>
      {error ? (
        <p
          id={`${inputId}-error`}
          role="alert"
          className="station-devices__error"
        >
          {error}
        </p>
      ) : null}
    </form>
  );
}
