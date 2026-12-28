/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openExternalLink = vi.fn(async (_url: string) => true);
vi.mock('../../../platform/openExternalLink', () => ({
  openExternalLink: (url: string) => openExternalLink(url),
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isTauri: false,
    isDevBuild: false,
    productName: 'Station Nightly',
    channel: 'nightly',
  }),
}));
vi.mock('../../../contexts/AccountPreferencesContext', () => ({
  useAccountPreferences: () => ({ status: 'device', saving: false }),
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
}));
const copyToClipboard = vi.hoisted(() => vi.fn(async (_: string) => true));
vi.mock('../../../lib/clipboard', () => ({ copyToClipboard }));
vi.mock('../../../build-info', () => ({
  buildInfo: { version: '0.2.0', commit: '3f2a1c9d0e' },
  verifiedBuildLabel: 'v0.2.0 · 3f2a1c9d0e',
}));

import { AboutSection } from '../AboutSection';

const fetchMock = vi.fn<typeof fetch>();

function renderAbout(onOpenSection = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AboutSection onOpenSection={onOpenSection} />
    </QueryClientProvider>,
  );
  return onOpenSection;
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  openExternalLink.mockClear();
});

describe('Settings → About', () => {
  it('lists the bundled packages only once opened, with each license text', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        packages: [
          {
            name: 'react',
            version: '19.0.0',
            license: 'MIT',
            text: 'MIT License — react',
          },
          { name: 'tiny', version: '1.0.0', license: 'ISC' },
        ],
      }),
    );
    renderAbout();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Bundled packages' }));
    expect(
      await screen.findByRole('button', { name: '2 packages' }),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/third-party-licenses.json',
      expect.anything(),
    );
    expect(screen.getByText('MIT License — react')).toBeTruthy();
    expect(screen.getByText('No license file included.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Filter open source packages'), {
      target: { value: 'isc' },
    });
    expect(screen.queryByText('react')).toBeNull();
    expect(screen.getByText('tiny')).toBeTruthy();
  });

  it('offers a retry that refetches when the list is missing', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }));
    renderAbout();
    fireEvent.click(screen.getByRole('button', { name: 'Bundled packages' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('License list unavailable')).toBeTruthy();

    fetchMock.mockResolvedValueOnce(
      Response.json({
        packages: [{ name: 'tiny', version: '1.0.0', license: 'ISC' }],
      }),
    );
    fireEvent.click(retry);
    expect(await screen.findByText('tiny')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the commit behind Build details, one click from being copied', async () => {
    renderAbout();
    expect(screen.getByText('Station Nightly 0.2.0 · Nightly')).toBeTruthy();
    const commit = screen.getByText('3f2a1c9d0e');
    expect(commit.closest('details')?.open).toBe(false);
    fireEvent.click(screen.getByText('Copy'));
    expect(copyToClipboard).toHaveBeenCalledWith('3f2a1c9d0e');
    expect(await screen.findByText('Copied')).toBeTruthy();
    fireEvent.click(screen.getByText('Build of the connected Station'));
    expect(navigate).toHaveBeenCalledWith(
      '/settings?view=advanced&highlight=deployed-build',
    );
  });

  it('opens legal links outside the app and routes to diagnostics', () => {
    const onOpenSection = renderAbout();
    const legal = screen.getByRole('list', { name: 'Legal links' });
    fireEvent.click(
      within(legal).getByRole('link', { name: 'Privacy policy' }),
    );
    expect(openExternalLink).toHaveBeenCalledWith(
      'https://kontourai.io/privacy/station/',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }));
    expect(onOpenSection).toHaveBeenCalledWith('diagnostics');
  });
});
