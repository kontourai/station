// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  active: 'remote' as 'remote' | 'native' | 'local',
  bundled: undefined as
    | { ownership: 'sidecar'; instanceId: string }
    | undefined,
}));

const SAVED = {
  remote: {
    id: 'remote',
    name: 'Build Box',
    url: 'https://build-box.example.net',
  },
  native: {
    id: 'native',
    name: 'local-bundled',
    url: 'http://127.0.0.1:43141',
    ownerId: 'instance-1',
  },
  local: { id: 'local', name: 'Default', url: 'http://127.0.0.1:3141' },
};

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    activeConnection: SAVED[state.active],
    apiBase: SAVED[state.active].url,
    connections: Object.values(SAVED),
  }),
}));
vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => state.bundled,
}));

import {
  useActiveStationName,
  useConnectionLabel,
} from '../hooks/useActiveStationName';

function Probe() {
  const active = useActiveStationName();
  const label = useConnectionLabel();
  return (
    <div>
      <p data-testid="active">{active ?? '—'}</p>
      {Object.values(SAVED).map((connection) => (
        <p key={connection.id} data-testid={`label-${connection.id}`}>
          {label(connection as never) ?? connection.name}
        </p>
      ))}
    </div>
  );
}

function client() {
  const queryClient = new QueryClient();
  // What each Station said about itself, cached under its own address.
  queryClient.setQueryData(['system-status', SAVED.remote.url], {
    devicePresentation: { hostName: 'build-box', stationName: 'Studio Build' },
  });
  queryClient.setQueryData(['system-status', SAVED.native.url], {
    devicePresentation: { hostName: 'laptop', stationName: 'Laptop' },
  });
  queryClient.setQueryData(['system-status', SAVED.local.url], {
    devicePresentation: { hostName: 'desktop-win' },
  });
  return queryClient;
}

function mount() {
  return render(
    <QueryClientProvider client={client()}>
      <Probe />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.active = 'remote';
  state.bundled = undefined;
});

describe('the active Station’s name (#5413 station-16.1)', () => {
  it('is the name the remote Station reports, though this browser saved it under another label', () => {
    state.active = 'remote';
    mount();
    expect(screen.getByTestId('active').textContent).toBe('Studio Build');
    // The saved entry keeps the label this browser gave it.
    expect(screen.getByTestId('label-remote').textContent).toBe('Build Box');
  });

  it('is the name the native Station reports, not "This computer", even when its entry is the generated local one', () => {
    state.active = 'native';
    state.bundled = { ownership: 'sidecar', instanceId: 'instance-1' };
    mount();
    expect(screen.getByTestId('active').textContent).toBe('Laptop');
    // The entry itself keeps reading as this computer in the saved list.
    expect(screen.getByTestId('label-native').textContent).toBe(
      'This computer',
    );
  });

  it('follows a switch between Stations, each reading its own Station’s name and labels staying put', () => {
    const { rerender } = mount();
    expect(screen.getByTestId('active').textContent).toBe('Studio Build');

    state.active = 'native';
    state.bundled = { ownership: 'sidecar', instanceId: 'instance-1' };
    rerender(
      <QueryClientProvider client={client()}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('active').textContent).toBe('Laptop');

    state.active = 'local';
    state.bundled = undefined;
    rerender(
      <QueryClientProvider client={client()}>
        <Probe />
      </QueryClientProvider>,
    );
    // No saved name on that Station: its computer's name, the seeded "Default"
    // read as it.
    expect(screen.getByTestId('active').textContent).toBe('desktop-win');
    expect(screen.getByTestId('label-local').textContent).toBe('desktop-win');
    // The other entries still carry this browser's own labels.
    expect(screen.getByTestId('label-remote').textContent).toBe('Build Box');
  });

  it('follows status writes and removal without fetching a Station name', async () => {
    const cache = new QueryClient();
    const key = ['system-status', SAVED.remote.url];
    render(
      <QueryClientProvider client={cache}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
    cache.setQueryData(key, {
      devicePresentation: { stationName: 'Workshop' },
    });
    await screen.findByText('Workshop');
    cache.removeQueries({ queryKey: key });
    await screen.findByText('Build Box', {
      selector: '[data-testid="active"]',
    });
  });

  it('reads this browser’s own label for the entry until the Station has answered', () => {
    state.active = 'remote';
    const unanswered = new QueryClient();
    render(
      <QueryClientProvider client={unanswered}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('active').textContent).toBe('Build Box');
  });
});
