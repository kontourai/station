import { createContext, useContext } from 'react';
import type { LocaleContextValue } from './LocaleContext';

type UiMessage = {
  (source: string | TemplateStringsArray, ...values: unknown[]): string;
  readonly direction?: 'auto';
  withSuffix(
    index: number,
  ): (source: TemplateStringsArray, ...values: unknown[]) => string;
};

function messageFormatter(
  lookup: (key: string) => string,
  rtl: boolean,
): UiMessage {
  function render(
    source: TemplateStringsArray,
    values: unknown[],
    suffix?: number,
  ) {
    const template = source.reduce((text, next, i) => {
      const index = i - 1;
      return text + (index === suffix ? values[index] : `{${index}}`) + next;
    });
    return lookup(template).replace(/\{(\d+)\}/g, (token, index) => {
      if (Number(index) >= values.length) return token;
      const value = String(values[Number(index)]);
      return rtl ? `\u2068${value}\u2069` : value;
    });
  }
  const format = (
    source: string | TemplateStringsArray,
    ...values: unknown[]
  ) => (typeof source === 'string' ? lookup(source) : render(source, values));
  return Object.assign(format, {
    direction: rtl ? ('auto' as const) : undefined,
    withSuffix:
      (index: number) =>
      (source: TemplateStringsArray, ...values: unknown[]) =>
        render(source, values, index),
  });
}

const english = messageFormatter((text) => text, false);
export const UiMessages = createContext<UiMessage>(english);

export function uiMessagesFor(locale: LocaleContextValue): UiMessage {
  return locale.translation || locale.locale === 'en-XA'
    ? messageFormatter(locale.builtIn, locale.textProps.dir === 'rtl')
    : english;
}

/** Used by the Station JSX transform. Only literal message text reaches the lookup. */
export function useUiMessages() {
  return useContext(UiMessages);
}
