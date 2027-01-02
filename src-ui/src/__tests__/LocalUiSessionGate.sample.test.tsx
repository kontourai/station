/** @vitest-environment jsdom */

import { screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';
import { accessRequests } from './accessRequests';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

vi.mock('../lib/serverHealth', () => ({
  checkServerHealth: vi.fn(),
  checkServerHealthDetailed: vi.fn(),
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionManagerModal: () => null,
}));

function ProtectedDataProbe({ onMount }: { onMount: () => void }) {
  useEffect(onMount, [onMount]);
  return <div>Protected application mounted</div>;
}

afterEach(() => {
  resetLocalUiBootstrapForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('LocalUiSessionGate unpaired browser', () => {
  test('offers pairing without a sample or protected application data', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 401 }));
    const protectedMount = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    renderWithIsolatedConnections(
      <LocalUiSessionGate apiBase="http://127.0.0.1:42693">
        <ProtectedDataProbe onMount={protectedMount} />
      </LocalUiSessionGate>,
    );

    await screen.findByRole('heading', { name: 'Connect to your Station' });
    expect(screen.getByRole('textbox', { name: 'Pairing code' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'look around a sample' }),
    ).toBeNull();
    expect(protectedMount).not.toHaveBeenCalled();
    expect(accessRequests(fetchMock)).toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://127.0.0.1:42693/api/system/identity',
    );
  });
});
