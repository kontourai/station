import {
  defaultNotificationPreferences,
  type NotificationPreferencesPatch,
} from '@kontourai/station-contracts/notification-preferences';
import {
  useNotificationPreferencesQuery,
  usePatchNotificationPreferencesMutation,
} from '@kontourai/station-sdk';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';

export function useNotificationPreferenceSources() {
  return {
    preferences: useNotificationPreferencesQuery(),
    patch: usePatchNotificationPreferencesMutation(),
  };
}

export function useNotificationPreference(
  field: 'agentNotifications' | 'quietHours',
) {
  const { preferences, patch } = useNotificationPreferenceSources();
  const confirmation = useConfirmedWrite({
    write: (next: NotificationPreferencesPatch) => patch.mutateAsync(next),
  });
  const defaultValue = defaultNotificationPreferences()[field];
  const value = preferences.data?.[field] ?? defaultValue;
  function write(next: unknown) {
    void confirmation.run({ [field]: next });
  }
  return {
    value,
    isDefault: value === defaultValue,
    disabled: !preferences.data || !!preferences.error || confirmation.pending,
    writeState: confirmation.state,
    check: confirmation.check,
    write,
    reset: () => write(defaultValue ?? null),
  };
}
