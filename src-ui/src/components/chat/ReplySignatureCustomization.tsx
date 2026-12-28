import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { Dialog } from '../Dialog';
import { PageRow } from '../PageRow';
import { Toggle } from '../Toggle';
import {
  DEFAULT_REPLY_SIGNATURE,
  useReplySignature,
} from './reply-signature-fields';

const fields = [
  ['model', 'Model'],
  ['cost', 'Cost'],
  ['estimates', 'Estimated costs'],
  ['duration', 'Duration'],
  ['tokens', 'Tokens'],
  ['time', 'Settled at'],
] as const satisfies ReadonlyArray<
  readonly [keyof DeviceSettings['replySignature'], string]
>;

export default function ReplySignatureCustomization({
  onClose,
  returnFocusTarget,
  estimatesOnly = false,
}: {
  onClose: () => void;
  returnFocusTarget?: HTMLElement;
  estimatesOnly?: boolean;
}) {
  const replySignature = useReplySignature();
  return (
    <Dialog
      title="Under each answer"
      closeLabel="Close answer details"
      onClose={onClose}
      returnFocusTarget={returnFocusTarget}
    >
      {fields
        .filter(([field]) => !estimatesOnly || field === 'estimates')
        .map(([field, label]) => (
          <PageRow
            key={field}
            className="page-row--control-inline"
            title={label}
            description={
              field === 'estimates' ? 'Also applies to Usage.' : undefined
            }
            control={
              <Toggle
                label={label}
                checked={
                  replySignature[field] ?? DEFAULT_REPLY_SIGNATURE[field]
                }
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
