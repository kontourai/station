/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { HiddenWarningsPreviewContext } from '../../../components/notifications/hidden-warnings';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { HiddenWarnings } from '../../../views/settings/HiddenWarnings';
import { HeldReadNote } from '../ReadFailure';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

test.each([
  ['Home action list', 'home-work'],
  ['Home recent work', 'home-work'],
  ['Sidebar Projects', 'sidebar-projects'],
  ['Sidebar Apps', 'sidebar-apps'],
  ['Project Tasks', 'project-tasks:demo'],
  ['Schedule', 'automations'],
  ['Automation runs', 'automation-runs'],
  ['Job run history', 'automation-run-history:provider:job'],
])(
  '%s warning returns for a different failure and clears after recovery',
  (label, id) => {
    const ui = (reason: string, failed = true) => (
      <HiddenWarningsPreviewContext.Provider value={true}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'held-read-test',
            observation: null,
          }}
        >
          <HeldReadNote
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
  },
);
