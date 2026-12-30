import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { enUSCatalog } from './catalog.en-US';
import { createLocaleValue, LocaleContext } from './LocaleContext';
import {
  type Language,
  type LanguagePreference,
  resolveLanguage,
  type Translation,
} from './language';
import { pseudoLocalize } from './pseudo';
import { messageFormatter, UiMessages } from './UiMessages';

const loaders = {
  es: () => import('./catalog.es'),
  ja: () => import('./catalog.ja'),
  ar: () => import('./catalog.ar'),
} satisfies Record<Language, () => Promise<{ default: Translation }>>;

function subscribeDeviceLanguages(onChange: () => void) {
  window.addEventListener('languagechange', onChange);
  return () => window.removeEventListener('languagechange', onChange);
}

const deviceLanguages = () => navigator.languages.join(',');

/**
 * Replaces the English provider in builds with STATION_UI_LANGUAGES=1.
 * English shows until a word list arrives, and for each sentence it lacks.
 */
export function LanguageProvider({
  children,
  preference,
  pseudo,
}: {
  children: ReactNode;
  preference: LanguagePreference;
  pseudo: boolean;
}) {
  const device = useSyncExternalStore(
    subscribeDeviceLanguages,
    deviceLanguages,
  );
  const { language, locale } = resolveLanguage(preference, device.split(','));
  const [loaded, setLoaded] = useState<{
    language: Language;
    translation: Translation;
  }>();

  useEffect(() => {
    if (pseudo || language === 'en') return;
    let current = true;
    loaders[language]().then(
      ({ default: translation }) => {
        if (current) setLoaded({ language, translation });
      },
      // A failed download leaves the page in English.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [language, pseudo]);

  const translation =
    !pseudo && loaded?.language === language ? loaded.translation : undefined;
  const shownLocale = pseudo
    ? 'en-XA'
    : translation || language === 'en'
      ? locale
      : 'en-US';
  const [value, messages] = useMemo(() => {
    const rtl = translation !== undefined && language === 'ar';
    const lookup = (text: string) => {
      if (pseudo) return pseudoLocalize(text);
      const words = translation?.interface;
      return (words && Object.hasOwn(words, text) && words[text]) || text;
    };
    const catalog = { ...enUSCatalog };
    for (const key of Object.keys(enUSCatalog) as (keyof typeof enUSCatalog)[])
      Object.assign(catalog, {
        [key]: pseudo
          ? pseudoLocalize(enUSCatalog[key])
          : translation?.messages[key] || enUSCatalog[key],
      });
    return [
      createLocaleValue(shownLocale, catalog, rtl),
      messageFormatter(lookup, rtl),
    ] as const;
  }, [language, pseudo, shownLocale, translation]);

  // The language tag changes in the same commit as the text it describes.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.lang;
    root.lang = shownLocale;
    return () => {
      root.lang = previous;
    };
  }, [shownLocale]);

  return (
    <LocaleContext.Provider value={value}>
      <UiMessages.Provider value={messages}>{children}</UiMessages.Provider>
    </LocaleContext.Provider>
  );
}
