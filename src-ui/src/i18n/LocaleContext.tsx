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
import { compareStrings, formatDate, formatNumber } from './formatters';
import {
  type CountForms,
  isRightToLeft,
  type Language,
  resolveLanguage,
  type Translation,
} from './language';

import { pseudoLocalize } from './pseudo';
import { UiMessages, uiMessagesFor } from './UiMessages';
import type { UiText } from './ui';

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

type Catalog = Readonly<Partial<Record<MessageKey, string>>>;

export interface LocaleContextValue {
  readonly locale: string;
  readonly textProps: { lang: string; dir: 'ltr' | 'rtl' };
  readonly translation?: Translation;
  readonly loadFailed: boolean;
  ui(text: UiText): string;
  /** For Station labels from registries with an English fallback. Never pass names supplied by users or plugins. */
  builtIn(text: string): string;
  formatCount(count: number, forms: CountForms): string;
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
  locale: string,
  catalog: Catalog,
  translation?: Translation,
  loadFailed = false,
): LocaleContextValue {
  const rtl = isRightToLeft(locale);
  const labels: Readonly<Partial<Record<string, string>>> | undefined =
    translation?.ui;
  function localize(text: string) {
    if (import.meta.env.DEV && locale === 'en-XA') return pseudoLocalize(text);
    if (labels && Object.hasOwn(labels, text)) return labels[text] ?? text;
    const messages = translation?.interface;
    return messages && Object.hasOwn(messages, text) ? messages[text] : text;
  }
  let pluralRules: Intl.PluralRules | undefined;
  return {
    locale,
    translation,
    loadFailed,
    ui: localize,
    builtIn: localize,
    textProps: { lang: locale, dir: rtl ? 'rtl' : 'ltr' },
    formatCount(count, forms) {
      pluralRules ??= new Intl.PluralRules(locale);
      const template = forms[pluralRules.select(count)] ?? forms.other;
      return interpolate(template, { count: formatNumber(locale, count) }, rtl);
    },
    message: <Key extends MessageKey>(
      key: Key,
      ...values: MessageValues<Key>
    ) => interpolate(catalog[key] ?? enUSCatalog[key], values[0], rtl),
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

const loaders = {
  es: () => import('./catalog.es'),
  ja: () => import('./catalog.ja'),
  ar: () => import('./catalog.ar'),
} satisfies Record<Language, () => Promise<{ default: Translation }>>;

async function loadCatalog(language: Language | 'en-XA') {
  if (language === 'en-XA') {
    const catalog = import.meta.env.DEV
      ? (await import('./catalog.en-XA')).enXACatalog
      : enUSCatalog;
    return { language, catalog } as const;
  }
  if (language === 'ja' || language === 'ar') loadLanguageFonts();
  const { default: translation } = await loaders[language]();
  return { language, catalog: translation.messages, translation };
}

// Keep the stylesheet a standalone asset. The browser resolves its public
// font URLs, and a missing font must not prevent a catalog from loading.
export function loadLanguageFonts() {
  preinit(new URL('./fonts.css', import.meta.url).href, { as: 'style' });
}

function preference() {
  return deviceSettingsStore.get('experimentalLanguage') ?? 'off';
}

function subscribeLanguages(onChange: () => void) {
  window.addEventListener('languagechange', onChange);
  return () => window.removeEventListener('languagechange', onChange);
}

function deviceLanguages() {
  return navigator.languages?.length
    ? navigator.languages.join(',')
    : navigator.language;
}

export function LocaleProvider({
  children,
  developmentLocale,
}: {
  children: ReactNode;
  developmentLocale?: 'en-XA';
}) {
  const choice = useSyncExternalStore(
    deviceSettingsStore.subscribe,
    preference,
    preference,
  );
  const languages = useSyncExternalStore(
    subscribeLanguages,
    choice === 'auto' ? deviceLanguages : () => '',
  );
  const resolved = resolveLanguage(choice, languages.split(','));
  const language =
    import.meta.env.DEV && developmentLocale === 'en-XA'
      ? 'en-XA'
      : resolved.language;
  const [loaded, setLoaded] = useState<{
    language: typeof language;
    catalog?: Catalog;
    translation?: Translation;
  }>();

  useEffect(() => {
    if (language === 'en') return;
    let current = true;
    void loadCatalog(language).then(
      (result) => {
        if (current) setLoaded(result);
      },
      () => {
        if (current) setLoaded({ language });
      },
    );
    return () => {
      current = false;
    };
  }, [language]);

  const value = useMemo(() => {
    if (language === 'en')
      return createLocaleValue(resolved.locale, enUSCatalog);
    if (loaded?.language !== language) return englishLocaleValue;
    if (!loaded.catalog)
      return createLocaleValue('en-US', enUSCatalog, undefined, true);
    return createLocaleValue(
      language === 'en-XA' ? language : resolved.locale,
      loaded.catalog,
      loaded.translation,
    );
  }, [language, resolved.locale, loaded]);
  const messages = useMemo(() => uiMessagesFor(value), [value]);
  // The language tag changes in the same commit as the text it describes.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.lang;
    root.lang = value.locale;
    return () => {
      root.lang = previous;
    };
  }, [value.locale]);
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
