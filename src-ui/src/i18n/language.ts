export type Language = 'es' | 'ja' | 'ar';
export type LanguagePreference = 'off' | 'auto' | Language;

/** A sentence without an entry shows in English, so lists may be incomplete. */
export interface Translation {
  /** Messages with stable IDs, as in `catalog.en-US.ts`. */
  messages: Readonly<Partial<Record<string, string>>>;
  /** Interface text keyed by its English sentence. */
  interface: Readonly<Partial<Record<string, string>>>;
}

export function isLanguage(value: string): value is Language {
  return value === 'es' || value === 'ja' || value === 'ar';
}

/** Keep the region of a device language, so dates and numbers follow it. */
export function resolveLanguage(
  preference: LanguagePreference,
  deviceLanguages: readonly string[],
): { language: 'en' | Language; locale: string } {
  if (isLanguage(preference))
    return { language: preference, locale: preference };
  if (preference === 'auto') {
    for (const tag of deviceLanguages) {
      let locale: Intl.Locale;
      try {
        locale = new Intl.Locale(tag);
      } catch {
        continue;
      }
      const { language } = locale;
      if (language === 'en' || isLanguage(language))
        return { language, locale: locale.toString() };
    }
  }
  return { language: 'en', locale: 'en-US' };
}
