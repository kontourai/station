import { Select } from '@kontourai/ui/react';
import { PageRow } from '../../components/PageRow';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { loadLanguageFonts, useLocale } from '../../i18n/LocaleContext';
import { isLanguage } from '../../i18n/language';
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
        <Select
          className="editor-select"
          aria-label={title}
          value={settings.experimentalLanguage ?? 'off'}
          onChange={(event) => {
            const choice = event.target.value;
            if (choice === 'off' || choice === 'auto' || isLanguage(choice)) {
              setDeviceSetting('experimentalLanguage', choice);
            }
          }}
        >
          <option value="off" lang="en" dir="ltr">
            English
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
  );
}
