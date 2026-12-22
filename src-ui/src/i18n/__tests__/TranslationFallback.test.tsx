/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { SettingsSection } from '../../views/settings/SettingsSection';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
} from '../../views/settings/settings-catalog';
import { LocaleProvider, useLocale } from '../LocaleContext';

// A catalog from before these entries existed, as when a change adds a
// setting and nobody has translated it yet.
vi.mock('../catalog.es', async (importOriginal) => {
  const { default: es } =
    await importOriginal<typeof import('../catalog.es')>();
  const { 'route.loading': _message, ...messages } = es.messages;
  const { reset: _setting, ...settings } = es.settings;
  const { appearance: _section, ...sections } = es.sections;
  const { 'app-version': _target, ...targets } = es.targets;
  return { default: { ...es, messages, settings, sections, targets } };
});

afterEach(() => {
  cleanup();
  deviceSettingsStore.resetMany(['experimentalLanguage']);
});

function Probe() {
  const locale = useLocale();
  return (
    <>
      <p data-testid="language">{locale.ui('Every day')}</p>
      <p data-testid="message">{locale.message('route.loading')}</p>
      <p data-testid="setting">{formatSettingsMessage('reset', locale)}</p>
      <p data-testid="target">
        {localizedSettingsTargetLabel('app-version', locale)}
      </p>
      <SettingsSection id="section-appearance" title="Unused" icon={null}>
        {null}
      </SettingsSection>
    </>
  );
}

test('entries without a translation render in English beside translated text', async () => {
  render(
    <LocaleProvider>
      <Probe />
    </LocaleProvider>,
  );
  const englishMessage = screen.getByTestId('message').textContent;
  act(() => {
    deviceSettingsStore.set('experimentalLanguage', 'es');
  });

  expect(await screen.findByText('Todos los días')).toBeTruthy();
  expect(englishMessage).toBeTruthy();
  expect(screen.getByTestId('message').textContent).toBe(englishMessage);
  expect(screen.getByTestId('setting').textContent).toBe('Reset');
  expect(screen.getByTestId('target').textContent).toBe('Version');
  expect(screen.getByRole('heading', { name: /Appearance/ })).toBeTruthy();
});
