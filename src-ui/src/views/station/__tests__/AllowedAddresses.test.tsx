// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  query: {
    data: undefined as unknown,
    isPending: false,
    isError: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
}));

vi.mock('@kontourai/station-sdk', async () => {
  const actual = await vi.importActual<typeof import('@kontourai/station-sdk')>(
    '@kontourai/station-sdk',
  );
  return { ...actual, useAllowedAddressesQuery: () => state.query };
});

import { StationHttpError } from '@kontourai/station-sdk';
import { AllowedAddresses } from '../AllowedAddresses';

const respond = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const LIST = {
  addresses: [
    { origin: 'https://studio.example.net', kind: 'own' },
    { origin: 'http://localhost:3141', kind: 'own' },
    { origin: 'https://start-up.example.net', kind: 'startup' },
    {
      origin: 'https://notes-box.example.net',
      kind: 'added',
      addedAt: new Date(2026, 10, 20, 12).getTime(),
    },
  ],
  limit: 32,
  viewerCanChange: true,
};

function admin(request = vi.fn(async () => respond(201))) {
  return {
    request,
    review: null,
    refresh: vi.fn(),
  };
}

/** The list is folded to its heading until it is opened. */
function openList() {
  fireEvent.click(screen.getByRole('button', { name: 'Allowed addresses' }));
}

function renderAddresses(channel = admin()) {
  render(<AllowedAddresses stationName="Studio Mac" admin={channel} />);
  openList();
  return channel;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.query.data = LIST;
  state.query.isPending = false;
  state.query.isError = false;
  state.query.error = null;
  state.query.refetch.mockResolvedValue({});
});

describe('Allowed addresses', () => {
  it('stays folded to its heading until it is opened, or linked to', () => {
    render(<AllowedAddresses stationName="Studio Mac" admin={admin()} />);
    expect(
      screen.getByRole('region', { name: /Allowed addresses/ }),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Add an address')).toBeNull();
    openList();
    expect(screen.getByLabelText('Add an address')).toBeTruthy();
    cleanup();

    window.history.replaceState(null, '', '#allowed-addresses');
    try {
      render(<AllowedAddresses stationName="Studio Mac" admin={admin()} />);
      expect(screen.getByLabelText('Add an address')).toBeTruthy();
    } finally {
      window.history.replaceState(null, '', window.location.pathname);
    }
  });

  it('lists each address with where it came from, and only an added one can be removed', () => {
    renderAddresses();
    expect(
      screen.getByRole('heading', { name: /Allowed addresses/ }).textContent,
    ).toContain(
      'Other web addresses whose Station pages may connect to Studio Mac with a code',
    );
    const rows = (origin: string) =>
      screen.getByText(origin).closest('.page-row') as HTMLElement;
    expect(
      within(rows('https://studio.example.net')).getByText(
        'This Station’s own address',
      ),
    ).toBeTruthy();
    expect(
      within(rows('http://localhost:3141')).getByText('This computer'),
    ).toBeTruthy();
    expect(
      within(rows('https://start-up.example.net')).getByText(
        'Set when Station started',
      ),
    ).toBeTruthy();
    expect(
      within(rows('https://notes-box.example.net')).getByText(
        'Added by you · Nov 20',
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(1);
    expect(
      screen.getByRole('button', {
        name: 'Remove https://notes-box.example.net',
      }),
    ).toBeTruthy();
    // The note says adding asks for a passkey, to a person who may add.
    expect(
      screen.getByText(
        'A device whose page is on another address is refused until you add it here. Adding one asks for your passkey.',
      ),
    ).toBeTruthy();
  });

  it('adds an address through the Station and lists the list again', async () => {
    const channel = renderAddresses();
    fireEvent.change(screen.getByLabelText('Add an address'), {
      target: { value: ' https://laptop.example.net ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(channel.request).toHaveBeenCalledTimes(1));
    expect(channel.request).toHaveBeenCalledWith(
      '/api/pairing/allowed-addresses',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ origin: 'https://laptop.example.net' }),
      }),
    );
    await waitFor(() => expect(state.query.refetch).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Add an address') as HTMLInputElement).value,
      ).toBe(''),
    );
  });

  it.each([
    [400, 'invalid_address', /such as https:\/\/laptop\.example\.net/],
    [409, 'address_exists', /already allowed/],
    [409, 'address_limit_reached', /up to 32 added addresses/],
    [403, undefined, /Only the Station’s operator/],
  ])(
    'says in the Station’s own words why a %s %s was refused, and keeps what was typed',
    async (status, code, words) => {
      const channel = renderAddresses(
        admin(vi.fn(async () => respond(status, code ? { error: code } : {}))),
      );
      fireEvent.change(screen.getByLabelText('Add an address'), {
        target: { value: 'https://laptop.example.net/app' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(words);
      expect(
        (screen.getByLabelText('Add an address') as HTMLInputElement).value,
      ).toBe('https://laptop.example.net/app');
      expect(channel.request).toHaveBeenCalledTimes(1);
    },
  );

  it('confirms before removing an address, then removes only that one', async () => {
    const channel = renderAddresses(admin(vi.fn(async () => respond(200))));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove https://notes-box.example.net',
      }),
    );
    expect(channel.request).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain(
      'Pages on https://notes-box.example.net can no longer reach Studio Mac. Devices connected from there stop working until you add it again.',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(channel.request).toHaveBeenCalledTimes(1));
    expect(channel.request).toHaveBeenCalledWith(
      '/api/pairing/allowed-addresses/remove',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ origin: 'https://notes-box.example.net' }),
      }),
    );
  });

  it('offers no add field and no Remove when this reader may not change the list', () => {
    state.query.data = { ...LIST, viewerCanChange: false };
    renderAddresses();
    expect(screen.queryByLabelText('Add an address')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    expect(
      screen.getByText('Only the Station’s operator can change this list.'),
    ).toBeTruthy();
    // The list itself is still there to read.
    expect(screen.getByText('https://notes-box.example.net')).toBeTruthy();
  });

  it('shows a loading list, then a retry when the Station would not give it', () => {
    state.query.isPending = true;
    state.query.data = undefined;
    const { unmount } = render(
      <AllowedAddresses stationName="Studio Mac" admin={admin()} />,
    );
    openList();
    expect(
      screen.getByRole('status', { name: 'Loading addresses' }),
    ).toBeTruthy();
    unmount();
    state.query.isPending = false;
    state.query.isError = true;
    render(<AllowedAddresses stationName="Studio Mac" admin={admin()} />);
    openList();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.query.refetch).toHaveBeenCalled();
    expect(screen.getByText("Couldn't load allowed addresses")).toBeTruthy();
  });

  describe('Opus’s 2.5 fixes', () => {
    it('does not say "Added by you" about an address another person added, and gives the year when it is not this year', () => {
      state.query.data = {
        ...LIST,
        viewerCanChange: false,
        addresses: [
          ...LIST.addresses.slice(0, 3),
          {
            origin: 'https://notes-box.example.net',
            kind: 'added',
            addedAt: new Date(2026, 10, 20, 12).getTime(),
          },
          {
            origin: 'https://old-box.example.net',
            kind: 'added',
            addedAt: new Date(2025, 10, 20, 12).getTime(),
          },
        ],
      };
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 6));
      try {
        renderAddresses();
        expect(screen.getByText('Added Nov 20')).toBeTruthy();
        expect(screen.getByText('Added Nov 20, 2025')).toBeTruthy();
        expect(screen.queryByText(/Added by you/)).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('asks the same question for every address, the one this page is on included', () => {
      // Every removal reads one confirm. A page on an added-only address never
      // sees Remove (it holds no session), so there is no lock-out to warn of.
      state.query.data = {
        ...LIST,
        addresses: [
          ...LIST.addresses.slice(0, 3),
          {
            origin: window.location.origin,
            kind: 'added',
            addedAt: new Date(2026, 10, 20, 12).getTime(),
          },
        ],
      };
      renderAddresses();
      fireEvent.click(
        screen.getByRole('button', {
          name: `Remove ${window.location.origin}`,
        }),
      );
      const confirm = screen.getByRole('alertdialog').textContent;
      expect(confirm).toContain(
        `Pages on ${window.location.origin} can no longer reach Studio Mac. Devices connected from there stop working until you add it again.`,
      );
      expect(confirm).not.toContain('You’re on this address now');
    });

    it('answers a typed address with Station’s own error, not the browser’s validation bubble', async () => {
      const channel = renderAddresses(
        admin(vi.fn(async () => respond(400, { error: 'invalid_address' }))),
      );
      const form = screen.getByLabelText('Add an address').closest('form');
      expect(form?.hasAttribute('novalidate')).toBe(true);
      fireEvent.change(screen.getByLabelText('Add an address'), {
        target: { value: 'laptop.example.net' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Enter a web address such as https://laptop.example.net',
      );
      // It reached the Station: the browser did not block it first.
      expect(channel.request).toHaveBeenCalledTimes(1);
    });

    it('puts what went wrong inside the card under the field, and ties it to the field', async () => {
      renderAddresses(
        admin(vi.fn(async () => respond(400, { error: 'invalid_address' }))),
      );
      const field = screen.getByLabelText('Add an address');
      expect(field.getAttribute('placeholder')).toBe(
        'https://laptop.example.net',
      );
      fireEvent.change(field, { target: { value: 'laptop' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      const alert = await screen.findByRole('alert');
      expect(field.getAttribute('aria-describedby')).toBe(alert.id);
      // Under the field in its own block, not in the slot the note uses.
      expect(alert.closest('.station-address-field')).toBe(
        field.closest('.station-address-field'),
      );
      expect(alert.closest('.station-address-field')).not.toBeNull();
    });

    it('says in plain words that another tab already removed the address, and reads the list again', async () => {
      const channel = renderAddresses(
        admin(vi.fn(async () => respond(404, { error: 'address_not_found' }))),
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Remove https://notes-box.example.net',
        }),
      );
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Remove',
        }),
      );
      expect((await screen.findByRole('alert')).textContent).toBe(
        'That address was already removed.',
      );
      expect(screen.queryByText(/HTTP 404/)).toBeNull();
      expect(channel.request).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(state.query.refetch).toHaveBeenCalled());
    });

    it('hides the whole group from a reader the Station does not let read it', () => {
      state.query.data = undefined;
      state.query.isError = true;
      state.query.error = new StationHttpError(403, 'refused');
      const { container } = render(
        <AllowedAddresses stationName="Studio Mac" admin={admin()} />,
      );
      expect(container.textContent).toBe('');
    });

    it('names the real cause when the list fails to load for any other reason', () => {
      state.query.data = undefined;
      state.query.isError = true;
      state.query.error = new TypeError('Failed to fetch');
      render(<AllowedAddresses stationName="Studio Mac" admin={admin()} />);
      openList();
      expect(screen.getByText("Couldn't load allowed addresses")).toBeTruthy();
      expect(screen.queryByText(/Manage device access/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    });
  });
});
