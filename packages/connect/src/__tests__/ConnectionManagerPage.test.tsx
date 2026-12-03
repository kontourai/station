// @vitest-environment jsdom

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import type { SavedConnection, StorageAdapter } from '../core/types';
import {
  ConnectionManagerModal,
  ConnectionManagerPage,
} from '../react/ConnectionManagerModal';
import { ConnectionsProvider } from '../react/ConnectionsContext';

vi.mock('qrcode', () => ({ toCanvas: vi.fn(async () => undefined) }));

function memoryAdapter(): StorageAdapter {
  const values: Record<string, string> = {};
  return {
    get: (key) => values[key] ?? null,
    set: (key, value) => {
      values[key] = value;
    },
    remove: (key) => {
      delete values[key];
    },
  };
}

function seededStore() {
  const store = new ConnectionStore({ storage: memoryAdapter() });
  store.add('Default', 'https://studio.example.test');
  store.add('Build Box', 'https://build.example.test');
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage(
  onOpenStep = vi.fn(),
  connectionLabel?: (connection: SavedConnection) => string | undefined,
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ requests: [] })),
  );
  const view = render(
    <ConnectionsProvider store={seededStore()}>
      <ConnectionManagerPage
        checkHealth={vi.fn(async () => false)}
        onOpenStep={onOpenStep}
        hasLocalStation
        connectionLabel={connectionLabel}
      />
    </ConnectionsProvider>,
  );
  return { ...view, onOpenStep };
}

describe('the manager panels on a page', () => {
  it('lists the saved Stations in the page itself: no dialog, no overlay, no title bar', async () => {
    const { container } = renderPage();
    expect(
      await screen.findByRole('button', {
        name: 'View details for Build Box',
      }),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      container.querySelector('.station-connect-modal-overlay'),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Close Station manager/ }),
    ).toBeNull();
    expect(container.querySelector('.station-connect-page')).not.toBeNull();
  });

  it('keeps the dialog-only groups off the page: this Station’s devices have their own section', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'View details for Build Box' });
    expect(
      screen.queryByRole('region', { name: 'Manage access to this Station' }),
    ).toBeNull();
    expect(screen.queryByText('Connect another device')).toBeNull();
    expect(screen.queryByText('Paired devices')).toBeNull();
    // The same panel in the dialog still carries them.
    render(
      <ConnectionsProvider store={seededStore()}>
        <ConnectionManagerModal
          isOpen
          onClose={vi.fn()}
          checkHealth={vi.fn(async () => false)}
          hasLocalStation
        />
      </ConnectionsProvider>,
    );
    expect(await screen.findByText('Connect another device')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows Open another Station inline, and sends a code or a scan to the dialog step', async () => {
    const { onOpenStep } = renderPage();
    const form = await screen.findByRole('region', {
      name: 'Open another Station',
    });
    expect(within(form).getByText('Address')).toBeTruthy();
    expect(within(form).getByText('Name on this device')).toBeTruthy();
    expect(
      within(form).getByRole('button', { name: 'Request access' }),
    ).toHaveProperty('disabled', true);
    fireEvent.click(within(form).getByRole('button', { name: 'Enter a code' }));
    expect(onOpenStep).toHaveBeenCalledWith('pair-code');
  });

  it('does not take focus when it opens, so the page keeps the reader’s place', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Open another Station' });
    expect(document.activeElement).toBe(document.body);
  });

  it('names the active Station the way every other surface does, not "Default"', async () => {
    const store = seededStore();
    const active = store.getAll().find((c) => c.name === 'Default');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ requests: [] })),
    );
    render(
      <ConnectionsProvider store={store}>
        <ConnectionManagerPage
          checkHealth={vi.fn(async () => false)}
          onOpenStep={vi.fn()}
          connectionLabel={(connection) =>
            connection.id === active?.id ? 'Studio Mac' : undefined
          }
        />
      </ConnectionsProvider>,
    );
    await waitFor(() => expect(screen.getByText('Studio Mac')).toBeTruthy());
    expect(screen.queryByText('Default')).toBeNull();
    // A Station this device named itself keeps the name it was given.
    expect(screen.getByText('Build Box')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'View details for Studio Mac' }),
    ).toBeTruthy();
  });
});
