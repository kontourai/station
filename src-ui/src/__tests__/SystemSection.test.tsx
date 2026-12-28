/** @vitest-environment jsdom */

import { fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectedServerUpdates } from '../views/settings/ConnectedServerUpdates';
import { SystemSection } from '../views/settings/SystemSection';

vi.mock('@kontourai/station-sdk', () => ({
  useSystemStatusForApiBaseQuery: () => ({ data: undefined }),
}));
vi.mock('../views/settings/BuildProvenance', () => ({
  BuildProvenance: () => null,
  InstalledAppBuildProvenance: () => null,
}));
vi.mock('../views/settings/ConnectedServerUpdates', () => ({
  // Model a server with staged updates so SystemSection's policy field mounts.
  ConnectedServerUpdates: ({
    headingId,
    downloadPolicy,
  }: ComponentProps<typeof ConnectedServerUpdates>) => (
    <>
      <h3 id={headingId}>Server · station</h3>
      {downloadPolicy}
    </>
  ),
}));
// The Station name row reads the name the active Station reports, which needs
// the app's ConnectionsProvider (Settings always renders under it) and the
// Station's cached status. The control's own behavior has its own test.
vi.mock('../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'Studio Mac',
}));
vi.mock('../views/settings/StationNameControl', () => ({
  StationNameControl: ({ currentName }: { currentName: string }) => (
    <div data-testid="station-name-control">{currentName}</div>
  ),
}));
const platform = { isDesktop: false, isTauri: false };
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => platform,
}));
vi.mock('../views/settings/DesktopUpdateCheck', () => ({
  DesktopUpdateCheck: () => (
    <button type="button">Check for desktop app updates</button>
  ),
}));

describe('SystemSection', () => {
  it('exposes separate desktop and server update cards', () => {
    const props = {
      apiBase: 'http://station.test',
      config: {} as never,
      onChange: vi.fn(),
      onExport: vi.fn(),
      onImport: vi.fn(async () => undefined),
      onResetToDefaults: vi.fn(),
    };
    const view = render(<SystemSection {...props} />);
    // Browser/web: no desktop card at all, but the server card keeps its own
    // label — the two update paths are distinct surfaces, not one row.
    expect(
      screen.queryByRole('button', { name: 'Check for desktop app updates' }),
    ).toBeNull();
    expect(screen.queryByText('Desktop app updates')).toBeNull();
    // The card's heading labels the row; no row title repeats the server.
    expect(
      screen
        .getByRole('region', { name: 'Server · station' })
        .getAttribute('data-catalog-id'),
    ).toBe('core-app-updates');
    expect(screen.queryByText('Connected Station server')).toBeNull();
    platform.isDesktop = true;
    platform.isTauri = true;
    try {
      view.rerender(<SystemSection {...props} />);
      expect(
        screen.getByRole('button', { name: 'Check for desktop app updates' }),
      ).not.toBeNull();
      // The desktop card is its own catalog row, rendered above the server.
      const desktopCard = screen
        .getByRole('button', { name: 'Check for desktop app updates' })
        .closest('[data-catalog-id]');
      const serverCard = screen.getByRole('region', {
        name: 'Server · station',
      });
      expect(desktopCard?.getAttribute('data-catalog-id')).toBe(
        'desktop-app-updates',
      );
      expect(serverCard?.getAttribute('data-catalog-id')).toBe(
        'core-app-updates',
      );
      expect(
        desktopCard!.compareDocumentPosition(serverCard!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      platform.isDesktop = false;
      platform.isTauri = false;
    }
  });
  it('distinguishes settings JSON from a full Station-home backup', () => {
    render(
      <SystemSection
        apiBase="http://station.test"
        config={{} as never}
        onChange={vi.fn()}
        onExport={vi.fn()}
        onImport={vi.fn(async () => undefined)}
        onResetToDefaults={vi.fn()}
      />,
    );

    expect(screen.getByText('Settings Export & Import')).not.toBeNull();
    expect(
      screen.getByText(
        /This does not include projects, sessions, or credentials/,
      ),
    ).not.toBeNull();
    expect(screen.getByText('station home backup')).not.toBeNull();
    // Projects lie outside Station's own data, so it doesn't promise them.
    expect(
      screen.getByText(/Files of Projects outside Station/),
    ).not.toBeNull();
  });

  it('starts the Station name from the name every device shows', () => {
    render(
      <SystemSection
        apiBase="http://station.test"
        config={{} as never}
        onChange={vi.fn()}
        onExport={vi.fn()}
        onImport={vi.fn(async () => undefined)}
        onResetToDefaults={vi.fn()}
      />,
    );
    const control = screen.getByTestId('station-name-control');
    expect(control.textContent).toBe('Studio Mac');
    expect(
      control.closest('[data-catalog-id]')?.getAttribute('data-catalog-id'),
    ).toBe('station-name');
  });

  it('reports a changed Log Level through the Settings save model', () => {
    const onChange = vi.fn();
    render(
      <SystemSection
        apiBase="http://station.test"
        config={{ logLevel: 'info' } as never}
        onChange={onChange}
        onExport={vi.fn()}
        onImport={vi.fn(async () => undefined)}
        onResetToDefaults={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText('Log Level'), {
      target: { value: 'debug' },
    });
    expect(onChange).toHaveBeenCalledWith({ logLevel: 'debug' });
  });
});

describe('SystemSection under a managed policy (#4517)', () => {
  it('disables and badges the locked log level and update policy', () => {
    render(
      <SystemSection
        apiBase="http://station.test"
        config={{ logLevel: 'error' } as never}
        onChange={vi.fn()}
        onExport={vi.fn()}
        onImport={vi.fn(async () => undefined)}
        onResetToDefaults={vi.fn()}
        provenance={{
          logLevel: { source: 'managed', locked: true, organization: 'Acme' },
          serverUpdateDownloadPolicy: {
            source: 'managed',
            locked: false,
            organization: 'Acme',
          },
        }}
      />,
    );
    expect(document.getElementById('logLevel')?.matches(':disabled')).toBe(
      true,
    );
    expect(screen.getByText('Managed by Acme')).toBeTruthy();
    // A managed default stays changeable.
    expect(
      document
        .getElementById('serverUpdateDownloadPolicy')
        ?.matches(':disabled'),
    ).toBe(false);
    expect(screen.getByText('Acme default')).toBeTruthy();
  });
});
