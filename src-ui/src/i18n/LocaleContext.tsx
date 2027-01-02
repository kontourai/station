import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { preinit } from 'react-dom';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { enUSCatalog, type MessageKey } from './catalog.en-US';
import {
  compareStrings,
  formatDate,
  formatNumber,
  type IntlLocale,
} from './formatters';
import {
  type Language,
  type LanguagePreference,
  resolveLanguage,
  type Translation,
} from './language';
import { pseudoLocalize } from './pseudo';
import { messageFormatter, UiMessages } from './UiMessages';

type MessageTemplate = (typeof enUSCatalog)[MessageKey];
type PlaceholderName<Template extends string> =
  Template extends `${string}{${infer Name}}${infer Rest}`
    ? Name | PlaceholderName<Rest>
    : never;
type MessageValues<Key extends MessageKey> = [
  PlaceholderName<(typeof enUSCatalog)[Key]>,
] extends [never]
  ? []
  : [
      values: Record<
        PlaceholderName<(typeof enUSCatalog)[Key]>,
        string | number
      >,
    ];

type Catalog = Readonly<Record<MessageKey, string>>;

export interface LocaleContextValue {
  readonly locale: IntlLocale;
  readonly loadFailed: boolean;
  text(source: string): string;
  message<Key extends MessageKey>(
    key: Key,
    ...values: MessageValues<Key>
  ): string;
  formatDate(
    value: Date | number | string,
    options?: Intl.DateTimeFormatOptions,
  ): string;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
  compare(left: string, right: string, options?: Intl.CollatorOptions): number;
}

export function interpolate(
  template: string,
  values?: Record<string, string | number>,
  isolate = false,
): string {
  const names = [...template.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)].map(
    (match) => match[1],
  );
  if (names.length === 0) return template;
  if (!values || names.some((name) => !(name in values))) {
    throw new Error(`Missing named message placeholder in ${template}`);
  }
  if (Object.keys(values).some((name) => !names.includes(name))) {
    throw new Error(`Unexpected named message placeholder in ${template}`);
  }
  return template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_, name: string) =>
    isolate ? `\u2068${values[name]}\u2069` : String(values[name]),
  );
}

function createLocaleValue(
  locale: IntlLocale,
  catalog: Catalog,
  rtl = false,
  text: (source: string) => string = (source) => source,
  loadFailed = false,
): LocaleContextValue {
  return {
    locale,
    text,
    loadFailed,
    message: <Key extends MessageKey>(
      key: Key,
      ...values: MessageValues<Key>
    ) => interpolate(catalog[key], values[0], rtl),
    formatDate: (value, options) => formatDate(locale, value, options),
    formatNumber: (value, options) => formatNumber(locale, value, options),
    compare: (left, right, options) =>
      compareStrings(locale, left, right, options),
  };
}

const englishLocaleValue = createLocaleValue('en-US', enUSCatalog);
const LocaleContext = createContext<LocaleContextValue>(englishLocaleValue);

export function resolveDevelopmentLocale(
  search: string,
  isDevelopment: boolean,
): 'en-XA' | undefined {
  if (!isDevelopment) return undefined;
  return new URLSearchParams(search).get('locale') === 'en-XA'
    ? 'en-XA'
    : undefined;
}

interface LocaleProviderProps {
  children: ReactNode;
  /** Test and development harnesses may request this. Production ignores it. */
  developmentLocale?: 'en-XA';
  language?: LanguagePreference;
}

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

// Load the fallback stylesheet only when displaying native script.
export function loadLanguageFonts() {
  preinit(new URL('./fonts.css', import.meta.url).href, { as: 'style' });
}

function preference() {
  return deviceSettingsStore.get('experimentalLanguage') ?? 'off';
}

export function LocaleProvider({
  language: override,
  developmentLocale,
  children,
}: LocaleProviderProps) {
  const saved = useSyncExternalStore(
    deviceSettingsStore.subscribe,
    preference,
    preference,
  );
  const pseudo = import.meta.env.DEV && developmentLocale === 'en-XA';
  const device = useSyncExternalStore(
    subscribeDeviceLanguages,
    deviceLanguages,
  );
  const { language, locale } = resolveLanguage(
    override ?? saved,
    device.split(','),
  );
  const [loaded, setLoaded] = useState<{
    language: Language;
    translation?: Translation;
  }>();

  useEffect(() => {
    if (pseudo || language === 'en') return;
    let current = true;
    if (language === 'ja' || language === 'ar') loadLanguageFonts();
    loaders[language]().then(
      ({ default: translation }) => {
        if (current) setLoaded({ language, translation });
      },
      // A failed download leaves the page in English.
      () => {
        if (current) setLoaded({ language });
      },
    );
    return () => {
      current = false;
    };
  }, [language, pseudo]);

  const translation =
    !pseudo && loaded?.language === language ? loaded.translation : undefined;
  const loadFailed = !pseudo && loaded?.language === language && !translation;
  const shownLocale = pseudo
    ? 'en-XA'
    : translation || language === 'en'
      ? locale
      : 'en-US';
  const [value, messages] = useMemo(() => {
    const rtl = translation !== undefined && language === 'ar';
    const lookup = (text: string) => {
      if (import.meta.env.DEV && pseudo) return pseudoLocalize(text);
      const words = translation?.interface;
      return (words && Object.hasOwn(words, text) && words[text]) || text;
    };
    const catalog = { ...enUSCatalog };
    for (const key of Object.keys(enUSCatalog) as (keyof typeof enUSCatalog)[])
      Object.assign(catalog, {
        [key]:
          import.meta.env.DEV && pseudo
            ? pseudoLocalize(enUSCatalog[key])
            : translation?.messages[key] || enUSCatalog[key],
      });
    return [
      createLocaleValue(shownLocale, catalog, rtl, lookup, loadFailed),
      messageFormatter(lookup, rtl),
    ] as const;
  }, [language, pseudo, shownLocale, translation, loadFailed]);

  // The language tag changes in the same commit as the text it describes.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.lang;
    const previousDir = root.dir;
    root.dir = shownLocale.split('-')[0] === 'ar' ? 'rtl' : 'ltr';
    root.lang = shownLocale;
    return () => {
      root.dir = previousDir;
      root.lang = previous;
    };
  }, [shownLocale]);

  return (
    <LocaleContext.Provider value={value}>
      <UiMessages.Provider value={messages}>{children}</UiMessages.Provider>
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}

export type { MessageKey, MessageTemplate, MessageValues };
