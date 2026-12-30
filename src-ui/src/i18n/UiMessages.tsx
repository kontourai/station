import { createContext, useContext } from 'react';

type UiMessage = {
  (source: string | TemplateStringsArray, ...values: unknown[]): string;
  readonly direction?: 'auto';
  withSuffix(
    index: number,
  ): (source: TemplateStringsArray, ...values: unknown[]) => string;
};

export function messageFormatter(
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

export const UiMessages = /* @__PURE__ */ createContext<UiMessage>(
  /* @__PURE__ */ messageFormatter((text) => text, false),
);

/** Used by the Station JSX transform. Only literal message text reaches the lookup. */
export function useUiMessages() {
  return useContext(UiMessages);
}

// Tagged templates pass cooked segments. Reassemble them without a catalog
// or React context in the default English build.
function englishLabel(
  source: string | TemplateStringsArray,
  ...values: unknown[]
) {
  return typeof source === 'string'
    ? source
    : String.raw({ raw: source }, ...values);
}

export const useUiLabels: () => typeof englishLabel =
  import.meta.env?.PROD && !import.meta.env.STATION_UI_LANGUAGES
    ? () => englishLabel
    : useUiMessages;
