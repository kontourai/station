import type { PairedDevice } from '@kontourai/station-contracts';
import { useState } from 'react';
import { Button } from '../../components/Button';

/** The longest device name the Station accepts. */
const DEVICE_NAME_MAX_LENGTH = 64;

/**
 * A device's name and when it connected, with an inline rename. The Station
 * names a device by its browser and system when it connects, and only its
 * operator (or a device allowed to manage access) can change that name; the
 * Station refuses a name another device already has.
 */
export function DeviceName({
  device,
  pairedLabel,
  busy,
  onRename,
}: {
  device: PairedDevice;
  pairedLabel: string;
  busy: boolean;
  onRename: (name: string) => Promise<boolean | undefined | void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null)
    return (
      <div className="station-device-name">
        <span className="station-device-name__line">
          <strong>{device.name}</strong>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Rename ${device.name}`}
            disabled={busy}
            onClick={() => setDraft(device.name)}
          >
            Rename
          </Button>
        </span>
        <span className="station-device-name__meta">{pairedLabel}</span>
      </div>
    );
  const trimmed = draft.trim();
  return (
    <form
      className="station-device-name station-device-name--editing"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed === '' || busy) return;
        if (trimmed === device.name) return setDraft(null);
        void Promise.resolve(onRename(trimmed)).then(() => setDraft(null));
      }}
    >
      <input
        type="text"
        value={draft}
        maxLength={DEVICE_NAME_MAX_LENGTH}
        aria-label={`New name for ${device.name}`}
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
        onClick={() => setDraft(null)}
      >
        Cancel
      </Button>
    </form>
  );
}
