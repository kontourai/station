/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../../src-server/__test-utils__/temp-dirs';
import { AccountPreferencesStore } from '../../../src-server/services/identity/account-preferences';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { PreferenceRow } from '../preferences/PreferenceRow';

const makeTempDir = trackTempDirs();

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
});
afterEach(cleanup);

test('a stale account row patches one kind and shows the server confirmation', async () => {
  const store = new AccountPreferencesStore(
    makeTempDir('station-preference-row-'),
  );
  const owner = { principalId: 'fixture' };
  const staleView = await store.patch(owner, {
    interruptions: { mention: 'off' },
  });
  await store.patch(owner, { interruptions: { mention: 'popup' } });
  const release = deviceSettingsStore.bindAccountPreferences(
    staleView.values,
    () => {},
    true,
  );
  try {
    render(
      <AccountPreferencesContext.Provider
        value={{
          status: 'account',
          saving: false,
          retrying: false,
          waitingForConnection: false,
          error: false,
          conflict: false,
          data: staleView,
          retry: () => {},
          save: (patch, onlyMissing, onResult) => {
            void store.patch(owner, patch, onlyMissing).then(
              () => onResult?.(true),
              () => onResult?.(false),
            );
          },
        }}
      >
        <PreferenceRow id="interruption-chat-finished" />
      </AccountPreferencesContext.Provider>,
    );
    expect(screen.getByText('Account')).toBeTruthy();
    expect(
      (screen.getByRole('radio', { name: 'Bell only' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Pop up' }));
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(store.read(owner).values.interruptions).toEqual({
      mention: 'popup',
      'chat-finished': 'popup',
    });
  } finally {
    act(release);
  }
});

test('a portable row on a device without accounts resets only away from the default', () => {
  render(<PreferenceRow id="density" />);
  expect(screen.getByText('This device')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Reset Density to default' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Compact' }));
  expect(deviceSettingsStore.get('density')).toBe('compact');
  fireEvent.click(
    screen.getByRole('button', { name: 'Reset Density to default' }),
  );
  expect(deviceSettingsStore.get('density')).toBe('comfortable');
  expect(
    screen.queryByRole('button', { name: 'Reset Density to default' }),
  ).toBeNull();
  expect(screen.queryByText('Saved')).toBeNull();
});
