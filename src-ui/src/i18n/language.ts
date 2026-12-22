import type { DeviceSettings } from '@kontourai/station-contracts/device-settings';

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

type Entries = Readonly<Partial<Record<string, string>>>;

/**
 * Keys are open so adding or removing a setting never waits for a translator.
 * Every reader falls back to English. `npm run i18n:check` reports missing and
 * unused entries.
 */
export interface Translation {
  ui: Entries;
  interface: Readonly<Record<string, string>>;
  messages: Entries;
  settings: Entries;
  pages: Entries;
  sections: Entries;
  targets: Entries;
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
