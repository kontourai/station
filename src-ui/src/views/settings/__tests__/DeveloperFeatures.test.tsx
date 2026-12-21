/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RoutePendingSkeleton } from '../../../app-shell/RoutePendingSkeleton';
import { useAccountPreview } from '../../../hooks/useAccountPreview';
import { useDeveloperFeatures } from '../../../hooks/useDeveloperFeatures';
import { useInboxRowActionsPreview } from '../../../hooks/useInboxRowActionsPreview';
import { LocaleProvider, useLocale } from '../../../i18n/LocaleContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { DeveloperFeatures } from '../DeveloperFeatures';

const previewKeys = [
  'experimentalFlowEnabled',
  'experimentalAccountEnabled',
  'experimentalReadinessEnabled',
  'experimentalTrustEnabled',
  'experimentalSheetGesturesEnabled',
  'experimentalInboxRowActionsEnabled',
] as const;
beforeEach(() =>
  deviceSettingsStore.resetMany(['developerToolsEnabled', ...previewKeys]),
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  deviceSettingsStore.reset('experimentalLanguage');
  deviceSettingsStore.resetMany(['developerToolsEnabled', ...previewKeys]);
});

function PreviewStatus() {
  const features = useDeveloperFeatures();
  const account = useAccountPreview();
  const inboxRowActions = useInboxRowActionsPreview();
  return (
    <output>
      {Object.entries({ ...features, inboxRowActions, account })
        .filter(([, enabled]) => enabled)
        .map(([name]) => name)
        .join(',') || 'none'}
    </output>
  );
}

test('Developer tools reveals off-by-default independent opt-ins; disabling it withdraws previews without erasing choices', () => {
  render(
    <>
      <DeveloperFeatures />
      <PreviewStatus />
    </>,
  );
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('none');
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  expect(screen.getByRole('status').textContent).toBe('none');
  const flow = screen.getByRole('switch', { name: 'Flow delivery preview' });
  const readiness = screen.getByRole('switch', {
    name: 'Veritas readiness preview',
  });
  const trust = screen.getByRole('switch', { name: 'Trust preview' });
  const sheetGestures = screen.getByRole('switch', {
    name: 'Swipe actions preview',
  });
  const inboxRowActions = screen.getByRole('switch', {
    name: 'Inbox row actions preview',
  });
  for (const toggle of [flow, readiness, trust, sheetGestures, inboxRowActions])
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(flow);
  expect(screen.getByRole('status').textContent).toBe('flow');
  expect(deviceSettingsStore.get('experimentalFlowEnabled')).toBe(true);
  expect(readiness.getAttribute('aria-checked')).toBe('false');
  expect(trust.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(readiness);
  expect(screen.getByRole('status').textContent).toBe('flow,readiness');
  fireEvent.click(trust);
  expect(screen.getByRole('status').textContent).toBe('flow,readiness,trust');
  fireEvent.click(sheetGestures);
  expect(screen.getByRole('status').textContent).toBe(
    'flow,readiness,trust,sheetGestures',
  );
  fireEvent.click(inboxRowActions);
  expect(screen.getByRole('status').textContent).toBe(
    'flow,readiness,trust,sheetGestures,inboxRowActions',
  );
  const account = screen.getByRole('switch', {
    name: 'Account and usage preview',
  });
  expect(account.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(account);
  expect(screen.getByRole('status').textContent).toContain(
    'inboxRowActions,account',
  );
  act(() => deviceSettingsStore.set('developerToolsEnabled', false));
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('none');
  for (const key of previewKeys)
    expect(deviceSettingsStore.get(key)).toBe(true);
});

function LanguageExample() {
  const { formatCount, translation, message, textProps } = useLocale();
  return (
    <div {...textProps} data-testid="language-example">
      {message('route.chunk.description', { product: 'Station' })}
      {translation && formatCount(2, translation.matches)}
    </div>
  );
}

test('language selection updates the shell and persists across remounts, subject to Developer tools', async () => {
  const ui = (
    <LocaleProvider>
      <DeveloperFeatures />
      <RoutePendingSkeleton />
      <LanguageExample />
    </LocaleProvider>
  );
  const page = render(ui);
  expect(screen.queryByRole('combobox')).toBeNull();
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  const select = screen.getByRole('combobox', { name: 'Language preview' });
  expect(select).toHaveProperty('value', 'off');
  fireEvent.change(select, { target: { value: 'es' } });
  await screen.findByRole('status', { name: 'Cargando vista' });
  expect(screen.getByTestId('language-example').textContent).toContain(
    '2 ajustes encontrados',
  );
  fireEvent.change(select, { target: { value: 'ar' } });
  await screen.findByRole('status', { name: 'جارٍ تحميل العرض' });
  const example = screen.getByTestId('language-example');
  expect(example.dir).toBe('rtl');
  expect(example.lang).toBe('ar');
  expect(example.textContent).toContain('\u2068Station\u2069');
  expect(example.textContent).toContain('نتيجتان');
  expect(deviceSettingsStore.get('experimentalLanguage')).toBe('ar');
  page.unmount();
  render(ui);
  await screen.findByRole('combobox', { name: 'معاينة اللغة' });
  act(() => deviceSettingsStore.set('developerToolsEnabled', false));
  expect(screen.getByRole('status', { name: 'Loading view' })).toBeTruthy();
  expect(screen.getByTestId('language-example').dir).toBe('ltr');
  act(() => deviceSettingsStore.set('developerToolsEnabled', true));
  fireEvent.change(
    await screen.findByRole('combobox', { name: 'معاينة اللغة' }),
    { target: { value: 'off' } },
  );
  expect(screen.getByRole('status', { name: 'Loading view' })).toBeTruthy();
});

test('device mode follows supported regional preferences and language changes without exposing pseudo text', async () => {
  const languages = vi
    .spyOn(navigator, 'languages', 'get')
    .mockReturnValue(['bad tag', 'de', 'en-XA', 'es-MX', 'ja']);
  deviceSettingsStore.set('developerToolsEnabled', true);
  render(
    <LocaleProvider>
      <DeveloperFeatures />
      <RoutePendingSkeleton />
    </LocaleProvider>,
  );
  expect(screen.getByRole('status', { name: 'Loading view' })).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'auto' } });
  const picker = await screen.findByRole('combobox', {
    name: 'Vista previa del idioma',
  });
  expect(picker.lang).toBe('es-MX');
  expect(screen.getByText(/12,345\.67/)).toBeTruthy();
  languages.mockReturnValue(['ja-JP']);
  act(() => {
    window.dispatchEvent(new Event('languagechange'));
  });
  await screen.findByRole('status', { name: 'ビューを読み込み中' });
  languages.mockReturnValue(['fr-FR']);
  act(() => {
    window.dispatchEvent(new Event('languagechange'));
  });
  expect(screen.getByRole('status', { name: 'Loading view' })).toBeTruthy();
});
