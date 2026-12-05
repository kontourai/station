// @vitest-environment jsdom
/**
 * Scanner leftovers (first-release 2.6): when the camera API exists but a scan
 * attempt finds no camera, the dialog's title and the list's helper line stop
 * offering a scan, the code field takes focus, and a polite status says why.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import type { StorageAdapter } from '../core/types';
import { ConnectionManagerModal } from '../react/ConnectionManagerModal';
import { ConnectionsProvider } from '../react/ConnectionsContext';
import type { ConnectionManagerPanel } from '../react/connection-manager-modal-utils';
import { QRScanner } from '../react/QRScanner';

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

function cameraThatIsMissing() {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error('Requested device not found'), {
          name: 'NotFoundError',
        });
      }),
      enumerateDevices: vi.fn(async () => []),
    },
  });
}

async function renderModal(initialPanel: ConnectionManagerPanel) {
  await import('../react/ConnectionManagerModalContent');
  const store = new ConnectionStore({ storage: memoryAdapter() });
  store.add('Desk Station', 'https://station.example.test');
  return render(
    <ConnectionsProvider store={store}>
      <ConnectionManagerModal
        isOpen
        onClose={vi.fn()}
        checkHealth={vi.fn(async () => true)}
        initialPanel={initialPanel}
      />
    </ConnectionsProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ requests: [], devices: [] })),
  );
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a scan that finds no camera', () => {
  it('retitles the dialog, takes the code field, and says why in a polite status', async () => {
    cameraThatIsMissing();
    await renderModal('pair-device');
    // The camera API is there, so the dialog starts out offering a scan and
    // changes its mind only once the capture attempt finds nothing.
    const status = await screen.findByText(
      'No camera here. Type the code instead.',
    );
    expect(status.closest('[role="status"]')?.getAttribute('aria-live')).toBe(
      'polite',
    );
    expect(
      screen.getByRole('heading', { name: 'Enter a pairing code' }),
    ).toBeTruthy();
    const code = screen.getByLabelText('Pairing code');
    await waitFor(() => expect(document.activeElement).toBe(code));
  });

  it('stops mentioning a QR code on the list once no camera was found', async () => {
    cameraThatIsMissing();
    await renderModal('pair-device');
    await screen.findByText('No camera here. Type the code instead.');
    // Back to the list the person came from.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    const helper = await screen.findByText(/Use its Station address/);
    expect(helper.textContent).toBe(
      'Use its Station address, or a pairing code created there.',
    );
    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
  });

  it('still offers the scan on the list where nothing has shown the camera missing', async () => {
    cameraThatIsMissing();
    await renderModal('list');
    const helper = await screen.findByText(/Use its Station address/);
    expect(helper.textContent).toContain('a QR code or pairing code');
    expect(screen.getByRole('button', { name: 'Scan a QR code' })).toBeTruthy();
  });
});

describe('the scanner’s error state', () => {
  it('keeps every action at least 44px tall', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw Object.assign(new Error('Permission dismissed'), {
            name: 'NotAllowedError',
          });
        }),
        enumerateDevices: vi.fn(async () => []),
      },
    });
    render(
      <QRScanner
        onScan={vi.fn()}
        onCancel={vi.fn()}
        onManualEntry={vi.fn()}
      />,
    );
    await screen.findByRole('alert');
    for (const name of [
      'Try camera again',
      'Enter the pairing code manually',
      'Cancel',
    ])
      expect(
        screen.getByRole('button', { name }).style.minHeight,
        name,
      ).toBe('44px');
  });
});
