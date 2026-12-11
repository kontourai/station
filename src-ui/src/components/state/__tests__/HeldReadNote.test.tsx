/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { HiddenWarningsPreviewContext } from '../../../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { HiddenWarnings } from '../../../views/settings/HiddenWarnings';
import { HideableHeldReadNote } from '../../notifications/HideableHeldReadNote';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

test('a held-read warning returns for a different failure and clears after recovery', () => {
  const label = 'List could not be refreshed';
  const id = 'held-list';
  const ui = (reason: string, failed = true) => (
    <HiddenWarningsPreviewContext.Provider value={true}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'held-read-test',
          observation: null,
        }}
      >
        <HideableHeldReadNote
          since={1000}
          failed={failed}
          warning={{ id, label, facts: [reason] }}
        />
        <HiddenWarnings />
      </AuthorityPersistenceContext.Provider>
    </HiddenWarningsPreviewContext.Provider>
  );
  const { rerender } = render(ui('Could not reach Station'));
  const hide = { name: 'Hide until it changes' };
  const again = { name: `Show again: ${label}` };
  fireEvent.click(screen.getByRole('button', hide));
  expect(screen.queryByRole('button', hide)).toBeNull();
  expect(screen.getByRole('button', again)).toBeTruthy();

  rerender(ui('Could not reach Station'));
  expect(screen.queryByRole('button', hide)).toBeNull();
  rerender(ui('Station refused access'));
  expect(screen.getByRole('button', hide)).toBeTruthy();
  expect(screen.queryByRole('button', again)).toBeNull();

  fireEvent.click(screen.getByRole('button', hide));
  rerender(ui('', false));
  expect(screen.queryByRole('button', again)).toBeNull();
});
