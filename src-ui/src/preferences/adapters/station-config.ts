import type { AppConfig } from '@kontourai/station-contracts/config';
import { APP_SETTINGS_REGISTRY } from '@kontourai/station-contracts/settings-registry';
import {
  useConfigActions,
  useConfigSnapshot,
} from '../../contexts/ConfigContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';

export function useStationConfigPreference(key: keyof AppConfig) {
  const { config, error } = useConfigSnapshot();
  const { updateConfig } = useConfigActions();
  const confirmation = useConfirmedWrite({
    write: (next: unknown) => updateConfig({ [key]: next }),
  });
  const defaultValue = APP_SETTINGS_REGISTRY.find(
    (entry) => entry.key === key,
  )?.defaultValue;
  const value = config?.[key] ?? defaultValue;
  return {
    value,
    isDefault: value === defaultValue,
    disabled: !config || !!error || confirmation.pending,
    writeState: confirmation.state,
    check: confirmation.check,
    write: (next: unknown) => {
      void confirmation.run(next);
    },
    reset: () => {
      void confirmation.run(null);
    },
  };
}
