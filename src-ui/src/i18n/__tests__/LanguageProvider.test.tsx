/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LocaleProvider, useLocale } from '../LocaleContext';
import { resolveLanguage } from '../language';
import { useUiMessages } from '../UiMessages';

// Control downloads independently of the wording of the shipped catalogs.
vi.mock('../catalog.es', () => ({
  default: {
    messages: {
      'route.chunk.description': 'No se pudo abrir esta vista de {product}.',
    },
    interface: { 'New chat': 'Chat nuevo', 'Open {0}': 'Abrir {0}' },
  },
}));
vi.mock('../catalog.ar', () => ({
  default: { messages: {}, interface: { 'Open {0}': 'فتح {0}' } },
}));
vi.mock('../catalog.ja', () => {
  throw new Error('download failed');
});

beforeEach(() => {
  document.documentElement.lang = 'en';
});
afterEach(() => {
  cleanup();
});

function Probe() {
  const { locale, message, formatNumber, loadFailed } = useLocale();
  const text = useUiMessages();
  return (
    <>
      <p data-testid="failed">{String(loadFailed)}</p>
      <p data-testid="locale">{locale}</p>
      <p data-testid="number">{formatNumber(1234567.5)}</p>
      <p data-testid="message">
        {message('route.chunk.description', { product: 'Station' })}
      </p>
      <p data-testid="new">{text('New chat')}</p>
      <p data-testid="open" dir={text.direction}>{text`Open ${'main.ts'}`}</p>
      <p data-testid="missing">{text('Not translated yet')}</p>
    </>
  );
}

const show = (props: Omit<ComponentProps<typeof LocaleProvider>, 'children'>) =>
  render(
    <LocaleProvider {...props}>
      <Probe />
    </LocaleProvider>,
  );
const shown = (id: string) => screen.getByTestId(id).textContent;

test('a translated sentence replaces English and a missing one stays English', async () => {
  show({ language: 'es' });
  expect(shown('new')).toBe('New chat');
  await waitFor(() => expect(shown('new')).toBe('Chat nuevo'));
  expect(shown('open')).toBe('Abrir main.ts');
  expect(shown('missing')).toBe('Not translated yet');
  expect(shown('message')).toBe('No se pudo abrir esta vista de Station.');
  expect(shown('number')).toBe('1.234.567,5');
  expect(document.documentElement.lang).toBe('es');
});

test('Arabic text follows its own direction and isolates inserted names', async () => {
  show({ language: 'ar' });
  await waitFor(() => expect(shown('open')).toBe('فتح \u2068main.ts\u2069'));
  expect(document.documentElement.dir).toBe('rtl');
  expect(screen.getByTestId('open').dir).toBe('auto');
  expect(shown('message')).toContain('\u2068Station\u2069');
});

test('a word list that cannot be downloaded leaves the page in English', async () => {
  show({ language: 'ja' });
  await waitFor(() => expect(shown('failed')).toBe('true'));
  expect(shown('new')).toBe('New chat');
  expect(shown('locale')).toBe('en-US');
  expect(document.documentElement.lang).toBe('en-US');
});

test('English is the default and unmounting restores the document direction', async () => {
  const before = document.documentElement.dir;
  const view = show({ language: 'ar' });
  await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));
  view.rerender(
    <LocaleProvider>
      <Probe />
    </LocaleProvider>,
  );
  expect(shown('locale')).toBe('en-US');
  expect(document.documentElement.dir).toBe('ltr');
  view.unmount();
  expect(document.documentElement.dir).toBe(before);
});

test('the pseudo locale expands interface text and keeps its placeholders', () => {
  show({ developmentLocale: 'en-XA' });
  expect(shown('locale')).toBe('en-XA');
  expect(shown('new')).not.toBe('New chat');
  expect(shown('open')).toMatch(/^［[^［］]+main\.ts~+］$/);
  expect(shown('open')).toContain('main.ts');
});

test.each([
  ['off', ['es-MX'], 'en', 'en-US'],
  ['auto', ['fr', 'es-MX', 'ja'], 'es', 'es-MX'],
  ['auto', ['en-GB', 'es'], 'en', 'en-GB'],
  ['auto', ['not a tag', 'ja'], 'ja', 'ja'],
  ['auto', ['de'], 'en', 'en-US'],
  ['ar', ['es'], 'ar', 'ar'],
] as const)(
  'preference %s with device languages %j shows %s',
  (preference, device, language, locale) => {
    expect(resolveLanguage(preference, device)).toEqual({ language, locale });
  },
);
