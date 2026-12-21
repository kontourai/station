import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { Select } from '@kontourai/ui/react';
import { Toggle } from '../../components/Toggle';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useLocale } from '../../i18n/LocaleContext';
import { isTranslationLanguage } from '../../i18n/language';
import { SettingsPageRow } from './SettingsPageRow';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  settingsRow,
} from './settings-catalog';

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
  const title = localizedSettingsTargetLabel('experimental-language', locale);
  return (
    <div className="settings__experimental-features">
      <h3 {...locale.textProps}>{locale.ui('Developer previews')}</h3>
      <SettingsPageRow
        {...settingsRow('experimental-language')}
        title={<span {...locale.textProps}>{title}</span>}
        description={
          locale.loadFailed ? (
            <span role="status">
              Couldn't load this language. Station is using English.
            </span>
          ) : (
            <span {...locale.textProps}>
              {formatSettingsMessage('languageDescription', locale)}
              {locale.translation && (
                <>
                  <br />
                  <bdi>
                    {locale.formatDate(Date.now(), { dateStyle: 'long' })}
                  </bdi>
                  {' · '}
                  <bdi>{locale.formatNumber(12345.67)}</bdi>
                </>
              )}
            </span>
          )
        }
        control={
          <Select
            className="editor-select"
            {...locale.textProps}
            aria-label={title}
            value={settings.experimentalLanguage ?? 'off'}
            onChange={(event) => {
              const choice = event.target.value;
              if (
                choice === 'off' ||
                choice === 'auto' ||
                isTranslationLanguage(choice)
              ) {
                setDeviceSetting('experimentalLanguage', choice);
              }
            }}
          >
            <option value="off" lang="en" dir="ltr">
              Off (English)
            </option>
            <option value="auto">
              {formatSettingsMessage('deviceLanguages', locale)}
            </option>
            <option value="es" lang="es" dir="ltr">
              Español
            </option>
            <option value="ja" lang="ja" dir="ltr">
              日本語
            </option>
            <option value="ar" lang="ar" dir="rtl">
              العربية
            </option>
          </Select>
        }
      />
      {FEATURES.map(([key, id]) => {
        const definition = DEVICE_SETTINGS_REGISTRY.find(
          (entry) => entry.key === key,
        )!;
        return (
          <SettingsPageRow
            key={key}
            {...settingsRow(id)}
            description={definition.description}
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
