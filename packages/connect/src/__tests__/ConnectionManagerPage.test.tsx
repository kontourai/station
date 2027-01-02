// @vitest-environment jsdom

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import { publishCurrentDevicePlatform } from '../core/currentDevice';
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

/**
 * Build Box is a Station this device already holds access to, so its row says
 * Online or Unreachable and offers Switch or Retry. A saved Station with no
 * access says Needs access and offers only Request access.
 */
function seededStore({ buildBoxAccess = true } = {}) {
  const store = new ConnectionStore({ storage: memoryAdapter() });
  store.add('Default', 'https://studio.example.test');
  store.add('Build Box', 'https://build.example.test');
  if (buildBoxAccess) {
    const buildBox = store.getAll().find((c) => c.name === 'Build Box');
    if (buildBox) store.setCredential(buildBox.id, 'build-box-credential');
  }
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  publishCurrentDevicePlatform({
    isTauri: false,
    isMobile: false,
    isDesktop: false,
  });
});

function renderPage(
  onOpenStep = vi.fn(),
  connectionLabel?: (connection: SavedConnection) => string | undefined,
  extra: Partial<ComponentProps<typeof ConnectionManagerPage>> = {},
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
        {...extra}
      />
    </ConnectionsProvider>,
  );
  return { ...view, onOpenStep };
}

/** A Station that answers its public handshake as a Station would. */
const STATION_HANDSHAKE = {
  environmentId: 'env-build-box',
  authentication: { scheme: 'bearer', protocolVersion: 1 },
};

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
    expect(
      screen.queryByRole('region', { name: 'Manage access to this Station' }),
    ).toBeNull();
    expect(screen.queryByText('Devices with access')).toBeNull();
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
    expect(
      await screen.findByRole('region', {
        name: 'Manage access to this Station',
      }),
    ).toBeTruthy();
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

describe('the saved Stations on the page', () => {
  it('checks every saved Station when it opens, once, with the same check the menu runs', async () => {
    const checkHealth = vi.fn(async (_url: string) => true);
    renderPage(undefined, undefined, { checkHealth });
    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(2));
    expect(checkHealth.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://build.example.test',
      'https://studio.example.test',
    ]);
    // Opening the list again is not another round of checks.
    await Promise.resolve();
    expect(checkHealth).toHaveBeenCalledTimes(2);
  });

  it('puts a visible Retry on a Station that did not answer and Switch on one that did', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('build.example.test')
          ? Response.json(STATION_HANDSHAKE)
          : Response.json({ requests: [] }),
      ),
    );
    const checkHealth = vi.fn(async (url: string) =>
      url.includes('build.example.test'),
    );
    render(
      <ConnectionsProvider store={seededStore()}>
        <ConnectionManagerPage
          checkHealth={checkHealth}
          onOpenStep={vi.fn()}
          hasLocalStation
        />
      </ConnectionsProvider>,
    );
    // Without opening any row: the answer for the Station that answered.
    expect(
      await screen.findByRole('button', { name: 'Switch to Build Box' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Switch to Build Box' }).textContent,
    ).toBe('Switch');
    fireEvent.click(
      screen.getByRole('button', { name: 'View details for Build Box' }),
    );
    expect(screen.getByRole('button', { name: 'Edit Station' })).toBeTruthy();
    expect(
      screen.getAllByRole('button', { name: 'Switch to Build Box' }),
    ).toHaveLength(1);
  });

  it('retries a Station that did not answer with the same check', async () => {
    const checkHealth = vi.fn(async (_url: string) => false);
    renderPage(undefined, undefined, { checkHealth });
    const retry = await screen.findByRole('button', {
      name: 'Retry Build Box',
    });
    expect(retry.textContent).toBe('Retry');
    fireEvent.click(
      screen.getByRole('button', { name: 'View details for Build Box' }),
    );
    expect(
      screen.queryByRole('button', { name: 'Switch to Build Box' }),
    ).toBeNull();
    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(2));
    fireEvent.click(retry);
    await waitFor(() => expect(checkHealth).toHaveBeenCalledTimes(3));
    expect(checkHealth.mock.calls.at(-1)?.[0]).toBe(
      'https://build.example.test',
    );
  });

  it('says Checking… on a Station still being checked, with no Switch to press yet', async () => {
    renderPage(undefined, undefined, {
      checkHealth: vi.fn(() => new Promise<boolean>(() => {})),
    });
    expect(await screen.findByText('Checking…')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Switch to Build Box' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Retry Build Box' }),
    ).toBeNull();
  });

  it('offers only Request access on a Station this device has no access to, never Retry or Switch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ requests: [] })),
    );
    // Reachable or not, the row's one action is the one that can work.
    for (const reachable of [true, false]) {
      const { unmount } = render(
        <ConnectionsProvider store={seededStore({ buildBoxAccess: false })}>
          <ConnectionManagerPage
            checkHealth={vi.fn(async () => reachable)}
            onOpenStep={vi.fn()}
            hasLocalStation
          />
        </ConnectionsProvider>,
      );
      expect(
        await screen.findByRole('button', {
          name: 'Request access to Build Box',
        }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Retry Build Box' }),
      ).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Switch to Build Box' }),
      ).toBeNull();
      unmount();
    }
  });

  it('has no main action on the current Station: it is already the one in use', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'View details for Build Box' });
    expect(
      screen.queryByRole('button', { name: /Switch to Default/ }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry Default/ })).toBeNull();
  });

  it('the dialog keeps its rows as they were, with no extra button on each', async () => {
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
    await screen.findByRole('dialog');
    expect(
      screen.queryByRole('button', { name: 'Retry Build Box' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Switch to Build Box' }),
    ).toBeNull();
  });
});

describe('opening another Station from the page: what to allow', () => {
  const peerSetup = (onSetUp = vi.fn()) => ({
    controllerName: 'Studio Mac',
    onSetUp,
  });

  async function openForm(
    extra: Partial<ComponentProps<typeof ConnectionManagerPage>> = {},
  ) {
    const view = renderPage(undefined, undefined, extra);
    const form = await screen.findByRole('region', {
      name: 'Open another Station',
    });
    return { ...view, form };
  }
  const address = (form: HTMLElement) =>
    within(form).getByLabelText('Address') as HTMLInputElement;

  it('offers both choices, in words that name the Station, with only "use it from this device" ticked', async () => {
    const { form } = await openForm({ peerSetup: peerSetup() });
    fireEvent.change(address(form), {
      target: { value: 'notes-box.example.net' },
    });
    const group = within(form).getByRole('group', {
      name: 'What should be allowed?',
    });
    const use = within(group).getByRole('checkbox', {
      name: /Use notes-box\.example\.net from this device/,
    }) as HTMLInputElement;
    const send = within(group).getByRole('checkbox', {
      name: /Let Studio Mac send work to notes-box\.example\.net/,
    }) as HTMLInputElement;
    expect(use.checked).toBe(true);
    expect(send.checked).toBe(false);
    expect(
      within(group).getByText(
        'Ask for access in a new tab at the Station’s own address. Use a code to add it here.',
      ),
    ).toBeTruthy();
    expect(
      within(group).getByText(
        'A separate consent, kept on Studio Mac. You can turn it on later under Other Stations.',
      ),
    ).toBeTruthy();
  });

  it('names the Station by the name typed for it, and by "it" while there is nothing to call it', async () => {
    const { form } = await openForm({ peerSetup: peerSetup() });
    expect(
      within(form).getByRole('checkbox', { name: /Use it from this device/ }),
    ).toBeTruthy();
    // A sentence that starts with the placeholder starts with a capital.
    expect(
      within(form).getByText('Saves it here. It approves this browser first.'),
    ).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Name on this device'), {
      target: { value: 'Notes box' },
    });
    expect(
      within(form).getByRole('checkbox', {
        name: /Let Studio Mac send work to Notes box/,
      }),
    ).toBeTruthy();
  });

  it('says the phone app approves this device, not a browser', async () => {
    publishCurrentDevicePlatform({
      isTauri: true,
      isMobile: true,
      isDesktop: false,
    });
    const { form } = await openForm();
    expect(
      within(form).getByText('Saves it here. It approves this device first.'),
    ).toBeTruthy();
  });

  it('leaves the second choice out, not disabled, where this device cannot set it up', async () => {
    const { form } = await openForm();
    expect(within(form).getAllByRole('checkbox')).toHaveLength(1);
    expect(within(form).queryByText(/send work to/)).toBeNull();
  });

  it('links to the other origin without saving or requesting access on Enter', async () => {
    const checkCompatibility = vi.fn();
    const { form } = await openForm({ checkCompatibility });
    const field = address(form);
    fireEvent.change(field, {
      target: { value: 'notes.example.test:8443/path?query#fragment' },
    });
    const link = within(form).getByRole('link', { name: 'Open that address' });
    expect(link.getAttribute('href')).toBe('https://notes.example.test:8443');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('target')).toBe('_blank');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(checkCompatibility).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: window.location.origin } });
    expect(within(form).queryByRole('link')).toBeNull();
    expect(
      within(form).getByRole('button', { name: 'Request access' }),
    ).toHaveProperty('disabled', false);
  });

  it('requires consent before offering a link to an unencrypted Station', async () => {
    const { form } = await openForm();
    fireEvent.change(address(form), {
      target: { value: 'http://lab.example.test' },
    });
    expect(within(form).queryByRole('link')).toBeNull();
    const consent = within(form).getByRole('checkbox', {
      name: 'Allow an unencrypted connection',
    });
    fireEvent.click(consent);
    expect(within(form).getByRole('link').getAttribute('href')).toBe(
      'http://lab.example.test',
    );
    fireEvent.click(consent);
    expect(within(form).queryByRole('link')).toBeNull();
  });

  it('keeps Request access off until the address is valid and a choice is ticked', async () => {
    const { form } = await openForm({
      peerSetup: peerSetup(),
      hostAppName: 'Station',
    });
    const request = within(form).getByRole('button', {
      name: 'Request access',
    });
    expect(request).toHaveProperty('disabled', true);
    fireEvent.change(address(form), { target: { value: 'not a url' } });
    expect(request).toHaveProperty('disabled', true);
    fireEvent.change(address(form), {
      target: { value: 'https://notes-box.example.net' },
    });
    expect(request).toHaveProperty('disabled', false);
    fireEvent.click(
      within(form).getByRole('checkbox', { name: /Use .* from this device/ }),
    );
    expect(request).toHaveProperty('disabled', true);
    fireEvent.click(
      within(form).getByRole('checkbox', {
        name: /Let Studio Mac send work to/,
      }),
    );
    expect(request).toHaveProperty('disabled', false);
  });

  it('hands the address and both choices to the dialog when the second consent is ticked, and saves nothing itself', async () => {
    const onSetUp = vi.fn();
    const { form } = await openForm({ peerSetup: peerSetup(onSetUp) });
    fireEvent.change(address(form), {
      target: { value: 'https://notes-box.example.net' },
    });
    fireEvent.click(
      within(form).getByRole('checkbox', {
        name: /Let Studio Mac send work to/,
      }),
    );
    fireEvent.click(
      within(form).getByRole('button', { name: 'Request access' }),
    );
    expect(onSetUp).toHaveBeenCalledWith({
      address: 'https://notes-box.example.net',
      name: '',
      deviceSelected: true,
      peerSelected: true,
    });
    // Nothing was saved or switched to: the dialog owns what follows.
    expect(
      screen.queryByRole('button', {
        name: 'View details for notes-box.example.net',
      }),
    ).toBeNull();
  });

  it('hands over only the second consent when the first is cleared', async () => {
    const onSetUp = vi.fn();
    const { form } = await openForm({ peerSetup: peerSetup(onSetUp) });
    fireEvent.change(address(form), {
      target: { value: 'https://notes-box.example.net' },
    });
    fireEvent.click(
      within(form).getByRole('checkbox', { name: /Use .* from this device/ }),
    );
    fireEvent.click(
      within(form).getByRole('checkbox', {
        name: /Let Studio Mac send work to/,
      }),
    );
    fireEvent.click(
      within(form).getByRole('button', { name: 'Request access' }),
    );
    expect(onSetUp).toHaveBeenCalledWith(
      expect.objectContaining({ deviceSelected: false, peerSelected: true }),
    );
  });

  it('in the app, with only the first choice, saves the Station here and asks it for access', async () => {
    const onSetUp = vi.fn();
    const checkCompatibility = vi.fn(async () => ({
      verdict: 'compatible',
      blocking: false,
      reason: 'ok',
    }));
    const { form } = await openForm({
      peerSetup: peerSetup(onSetUp),
      hostAppName: 'Station',
      checkCompatibility: checkCompatibility as never,
    });
    fireEvent.change(address(form), {
      target: { value: 'https://notes-box.example.net' },
    });
    fireEvent.click(
      within(form).getByRole('button', { name: 'Request access' }),
    );
    await waitFor(() =>
      expect(checkCompatibility).toHaveBeenCalledWith(
        'https://notes-box.example.net',
      ),
    );
    expect(onSetUp).not.toHaveBeenCalled();
  });
});
