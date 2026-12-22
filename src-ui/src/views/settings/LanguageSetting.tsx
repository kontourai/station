import { Select } from '@kontourai/ui/react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { loadLanguageFonts, useLocale } from '../../i18n/LocaleContext';
import { isTranslationLanguage } from '../../i18n/language';
import { SettingsPageRow } from './SettingsPageRow';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  settingsRow,
} from './settings-catalog';

export function LanguageSetting() {
  // The picker displays native language names even when English is active.
  loadLanguageFonts();
  const settings = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const locale = useLocale();
  const title = localizedSettingsTargetLabel('experimental-language', locale);
  return (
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
  );
}
