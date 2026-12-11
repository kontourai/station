import { isInterruptionPreferenceKey } from '@kontourai/station-contracts/account-preferences';
import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { INTERRUPTION_CHOICES } from '@kontourai/station-contracts/interruptions';
import type { WriteState } from '../hooks/useConfirmedWrite';
import { isShallowEqual } from '../utils/isShallowEqual';
import {
  interruptionMemberPatch,
  useAccountPreferenceWrite,
} from './adapters/account';
import { useDevicePreference } from './adapters/device';
import type {
  PreferenceDescriptor,
  PreferenceStorage,
} from './preference-descriptor';

const IDLE: WriteState = { kind: 'idle' };

export function usePreference(
  descriptor: PreferenceDescriptor,
  storage: Extract<PreferenceStorage, { adapter: 'account' | 'device' }>,
  confirm: boolean,
) {
  const { key, path = [] } = storage;
  const definition = DEVICE_SETTINGS_REGISTRY.find(
    (entry) => entry.key === key,
  );
  const defaultValue = descriptor.default ?? definition?.defaultValue;
  const device = useDevicePreference(key, path, defaultValue);
  const { account, confirmation } = useAccountPreferenceWrite();
  const { status } = account;
  const interruptionPreference = isInterruptionPreferenceKey(key);
  const accountRow =
    storage.adapter === 'account' && (confirm || interruptionPreference);
  const useAccount = accountRow && status === 'account';
  const locked =
    accountRow &&
    ((status !== 'account' && status !== 'device') ||
      (useAccount &&
        interruptionPreference &&
        account.data?.supportsInterruptionPreferences !== true));
  const kind = key === 'interruptions' ? path[0] : undefined;
  const submit = (patch: Parameters<typeof account.save>[0]) => {
    if (confirm) void confirmation.run(patch);
    else account.save(patch);
  };

  return {
    value: device.value,
    defaultValue,
    status,
    isDefault: isShallowEqual(device.value, defaultValue),
    disabled: locked || (useAccount && confirmation.pending),
    writeState: useAccount ? confirmation.state : IDLE,
    check: confirmation.check,
    write(value: unknown) {
      if (locked) return;
      if (!useAccount) {
        device.write(value);
        return;
      }
      if (kind) {
        const choice = INTERRUPTION_CHOICES.find((choice) => choice === value);
        if (choice) submit(interruptionMemberPatch(kind, choice));
      } else {
        submit({
          [key]: key === 'theme' && value === 'system' ? null : value,
        });
      }
    },
    reset() {
      if (locked) return;
      if (!useAccount) device.reset();
      else submit(kind ? interruptionMemberPatch(kind, null) : { [key]: null });
    },
  };
}
