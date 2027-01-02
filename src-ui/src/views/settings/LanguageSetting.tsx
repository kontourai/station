import { ChoiceMenu } from '../../components/ChoiceMenu';
import { PageRow } from '../../components/PageRow';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { loadLanguageFonts, useLocale } from '../../i18n/LocaleContext';
import type { LanguagePreference } from '../../i18n/language';
import { SettingsPageRow } from './SettingsPageRow';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  settingsRow,
} from './settings-catalog';

export function LanguageSetting({
  standalone = false,
}: {
  standalone?: boolean;
}) {
  // The picker displays native language names even in English.
  loadLanguageFonts();
  const settings = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const locale = useLocale();
  const title = localizedSettingsTargetLabel('experimental-language', locale);
  const Row = standalone ? PageRow : SettingsPageRow;
  return (
    <Row
      {...settingsRow('experimental-language')}
      title={title}
      description={
        locale.loadFailed ? (
          <span role="status">
            {formatSettingsMessage('languageLoadFailed', locale)}
          </span>
        ) : (
          formatSettingsMessage('languageDescription', locale)
        )
      }
      control={
        <ChoiceMenu<LanguagePreference>
          fieldId="interface-language"
          label={title}
          value={settings.experimentalLanguage ?? 'off'}
          options={[
            { id: 'off', label: 'English', lang: 'en' },
            {
              id: 'auto',
              label: formatSettingsMessage('deviceLanguages', locale),
            },
            { id: 'es', label: 'Español', lang: 'es' },
            { id: 'ja', label: '日本語', lang: 'ja' },
            { id: 'ar', label: 'العربية', lang: 'ar' },
          ]}
          onChange={(choice) =>
            setDeviceSetting('experimentalLanguage', choice)
          }
        />
      }
    />
  );
}
