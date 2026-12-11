import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { Dialog } from '../Dialog';
import { PageRow } from '../PageRow';
import { Toggle } from '../Toggle';
import { DEFAULT_REPLY_SIGNATURE } from './reply-signature-fields';

const fields = [
  ['model', 'Model'],
  ['cost', 'Cost'],
  ['duration', 'Duration'],
  ['tokens', 'Tokens'],
  ['time', 'Time of day'],
] as const satisfies ReadonlyArray<
  readonly [keyof DeviceSettings['replySignature'], string]
>;

export default function ReplySignatureCustomization({
  onClose,
  returnFocusTarget,
}: {
  onClose: () => void;
  returnFocusTarget?: HTMLElement;
}) {
  const { replySignature } = useDeviceSettings();
  return (
    <Dialog
      title="Reply signature"
      closeLabel="Close reply signature"
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
    >
      {fields.map(([field, label]) => (
        <PageRow
          key={field}
          title={label}
          control={
            <Toggle
              label={label}
              checked={replySignature[field] ?? DEFAULT_REPLY_SIGNATURE[field]}
              onChange={(checked) =>
                deviceSettingsStore.update('replySignature', (current) => ({
                  ...current,
                  [field]: checked,
                }))
              }
            />
          }
        />
      ))}
    </Dialog>
  );
}
