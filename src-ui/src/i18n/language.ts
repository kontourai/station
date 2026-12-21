import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';
import type {
  SettingsCatalogId,
  SettingsMessageKey,
  SettingsSectionId,
} from '../views/settings/settings-catalog';
import type { SETTINGS_PAGES } from '../views/settings/settings-pages';
import type { MessageKey } from './catalog.en-US';
import type { UiText } from './ui';

type Preference = NonNullable<DeviceSettings['experimentalLanguage']>;
export type Language = Exclude<Preference, 'auto' | 'off'>;

export function isTranslationLanguage(value: string): value is Language {
  return value === 'es' || value === 'ja' || value === 'ar';
}

export function isRightToLeft(locale: string) {
  return locale === 'ar' || locale.startsWith('ar-');
}

export type CountForms = Partial<Record<Intl.LDMLPluralRule, string>> & {
  other: string;
};

export interface Translation {
  ui: Readonly<Record<UiText, string>>;
  interface: Readonly<Record<string, string>>;
  messages: Readonly<Record<MessageKey, string>>;
  settings: Readonly<Record<SettingsMessageKey, string>>;
  pages: Readonly<Record<(typeof SETTINGS_PAGES)[number]['id'], string>>;
  sections: Readonly<Record<SettingsSectionId, string>>;
  targets: Readonly<Record<SettingsCatalogId, string>>;
  engines: CountForms;
  attention: CountForms;
  matches: CountForms;
}

/** Preserve regional conventions even when several locales share one catalog. */
export function resolveLanguage(
  preference: Preference,
  languages: readonly string[],
) {
  if (preference === 'auto') {
    for (const tag of languages) {
      let locale: Intl.Locale;
      try {
        locale = new Intl.Locale(tag);
      } catch {
        continue;
      }
      if (locale.baseName === 'en-XA') continue;
      const language = locale.language;
      if (language === 'en' || isTranslationLanguage(language)) {
        return { language, locale: locale.toString() } as const;
      }
    }
  } else if (isTranslationLanguage(preference)) {
    return { language: preference, locale: preference };
  }
  return { language: 'en', locale: 'en-US' } as const;
}
