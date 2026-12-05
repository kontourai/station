// @vitest-environment jsdom
import {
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
    refetch: vi.fn(),
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAllowedAddressesQuery: () => state.query,
}));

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
    cancelReview: vi.fn(),
    refresh: vi.fn(),
  };
}

function renderAddresses(channel = admin()) {
  render(<AllowedAddresses stationName="Studio Mac" admin={channel} />);
  return channel;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.query.data = LIST;
  state.query.isPending = false;
  state.query.isError = false;
  state.query.refetch.mockResolvedValue({});
});

describe('Allowed addresses', () => {
  it('lists each address with where it came from, and only an added one can be removed', () => {
    renderAddresses();
    expect(
      screen.getByRole('heading', { name: /Allowed addresses/ }).textContent,
    ).toContain('Web addresses Studio Mac accepts a sign-in request from');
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
    expect(screen.getByText(/refused until you add it here/)).toBeTruthy();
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
      'Devices on https://notes-box.example.net are refused until you add it again.',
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
    expect(
      screen.getByRole('status', { name: 'Loading addresses' }),
    ).toBeTruthy();
    unmount();
    state.query.isPending = false;
    state.query.isError = true;
    render(<AllowedAddresses stationName="Studio Mac" admin={admin()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.query.refetch).toHaveBeenCalled();
    expect(
      screen.getByText('Allowed addresses could not be loaded'),
    ).toBeTruthy();
  });
});
