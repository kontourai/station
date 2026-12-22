import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { Toggle } from '../../components/Toggle';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useLocale } from '../../i18n/LocaleContext';
import { SettingsPageRow } from './SettingsPageRow';
import { settingsRow } from './settings-catalog';

const FEATURES = [
  ['experimentalAccountEnabled', 'experimental-account'],
  ['experimentalFlowEnabled', 'experimental-flow'],
  ['experimentalReadinessEnabled', 'experimental-readiness'],
  ['experimentalTrustEnabled', 'experimental-trust'],
  ['experimentalStationRoutesEnabled', 'experimental-station-routes'],
  ['experimentalStationUpdatesEnabled', 'experimental-station-updates'],
  ['experimentalSheetGesturesEnabled', 'experimental-sheet-gestures'],
  ['experimentalInboxRowActionsEnabled', 'experimental-inbox-row-actions'],
  [
    'experimentalLinkedPullRequestsEnabled',
    'experimental-linked-pull-requests',
  ],
] as const;

export function DeveloperFeatures() {
  const settings = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const locale = useLocale();
  if (!settings.developerToolsEnabled) return null;
  return (
    <div className="settings__experimental-features">
      <h3 {...locale.textProps}>{locale.ui('Developer previews')}</h3>
      {FEATURES.map(([key, id]) => {
        const definition = DEVICE_SETTINGS_REGISTRY.find(
          (entry) => entry.key === key,
        )!;
        return (
          <SettingsPageRow
            key={key}
            {...settingsRow(id)}
            description={locale.builtIn(definition.description)}
            control={
              <Toggle
                label={locale.translation?.targets[id] ?? definition.label}
                checked={settings[key] === true}
                onChange={(enabled) => setDeviceSetting(key, enabled)}
              />
            }
          />
        );
      })}
    </div>
  );
}
