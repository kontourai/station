/**
 * @vitest-environment jsdom
 *
 * The one "Add computer" entry point and its three branches (audit CI-R9:
 * three differently-shaped ways to add a machine within 300px, one of which
 * bypassed the chooser whose copy exists to explain the difference).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  create: vi.fn(),
  isTauri: false,
}));

vi.mock('@kontourai/station-sdk', () => ({
  authenticatedFetch: vi.fn(),
  useOpenSshHostsQuery: () => ({ data: { hosts: [], unavailableAliases: [] } }),
  useProbeSshEnvironmentMutation: () => ({
    isPending: false,
    mutateAsync: mocks.probe,
  }),
  useCreateSshEnvironmentMutation: () => ({
    isPending: false,
    mutateAsync: mocks.create,
  }),
  // `undefined` is the SDK hook's own "the server has not answered yet" shape,
  // and its docblock says a consumer must make no device claim in that state —
  // so it is the honest default for a file that stands up no server.
  useDevicePresentation: () => undefined,
}));

vi.mock('@kontourai/station-connect', () => ({
  // The control goal fires the shared open-connections event instead of
  // mounting this package's modal (composition boundary: the chooser lives
  // in the replaceable protected tree). The SSH branch renders
  // SshComputerCreatorDialog, which reads the device presentation and so
  // reaches `useConnections` for the active api base. A factory mock makes
  // any unlisted export a hard throw, so this owes the line even though
  // nothing here asserts on the connection.
  useConnections: () => ({ apiBase: 'http://station.test' }),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isTauri: mocks.isTauri,
    isDesktop: mocks.isTauri,
  }),
}));

vi.mock('../platform/native/haptics', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../lib/compatibilityLoader', () => ({
  checkHostCompatibility: vi.fn(),
}));
vi.mock('../lib/serverHealth', () => ({ checkServerHealthDetailed: vi.fn() }));

// #4519: the managed limit, set per test.
const managed = vi.hoisted(() => ({
  limit: undefined as
    | import('@kontourai/station-contracts/managed-policy-status').ManagedPolicySummary
    | undefined,
}));
vi.mock('../hooks/useManagedRemoteClientsRefusal', () => ({
  useManagedRemoteClientsLimit: () => managed.limit,
}));

vi.mock('../views/connections-hub/ComputersSection', () => ({
  ComputersSection: () => null,
}));

import { AddMachineModal } from '../views/connections-hub/AddMachineModal';
import { ComputersPage } from '../views/connections-hub/ComputersPage';

describe('AddMachineModal', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.probe.mockReset();
    mocks.create.mockReset();
    mocks.isTauri = false;
  });

  test('asks the goal first, offering all three mechanisms', () => {
    render(<AddMachineModal isOpen onClose={vi.fn()} />);
    expect(screen.getByText('What do you want to do?')).toBeTruthy();
    expect(screen.getByText('Connect a device')).toBeTruthy();
    expect(screen.getByText('Connect a Station')).toBeTruthy();
    expect(
      screen.getByText('Run work on another computer over SSH'),
    ).toBeTruthy();
  });

  test('the control branch hands off to the stable recovery modal instead of mounting its own', async () => {
    // Composition boundary: this chooser lives in the replaceable
    // protected tree, so mounting a `ConnectionManagerModal` here would
    // unmount the open access-request flow on the next authority
    // activation transition. The control goal fires the shared
    // open-connections event (the recovery shell owns the one modal state
    // machine) and closes the chooser.
    const { consumePendingConnectionsModal } = await import(
      '../lib/connectionModalEvents'
    );
    const onClose = vi.fn();
    render(<AddMachineModal isOpen onClose={onClose} />);
    fireEvent.click(screen.getByText('Connect a device'));
    expect(consumePendingConnectionsModal()).toEqual({ mode: 'pair-host' });
    // The chooser hands off and asks its owner to close (in production the
    // owner flips `isOpen`; here `onClose` is a stub, so the chooser itself
    // is still rendered — assert the handoff, not the owner's close).
    expect(onClose).toHaveBeenCalled();
  });

  test('#4519: under the managed limit the control choice cannot be chosen and says why, with a Get help link', async () => {
    const { consumePendingConnectionsModal } = await import(
      '../lib/connectionModalEvents'
    );
    managed.limit = {
      organization: 'Acme',
      supportUrl: 'https://help.acme.example/station',
      lockedSettings: [],
      limits: { clients: ['desktop', 'local-browser'] },
    };
    try {
      render(<AddMachineModal isOpen onClose={vi.fn()} />);
      const title = screen.getByText('Connect a device');
      expect(title.closest('button')).toBeNull();
      const card = title.closest('[aria-disabled="true"]') as HTMLElement;
      expect(card.textContent).toContain(
        "Acme's policy manages remote access: only this computer can connect to Station.",
      );
      expect(card.textContent).not.toContain('That device can control');
      expect(
        screen.getByRole('link', { name: 'Get help' }).getAttribute('href'),
      ).toBe('https://help.acme.example/station');
      fireEvent.click(card);
      expect(consumePendingConnectionsModal()).toBeNull();
      // The other choices are unaffected.
      fireEvent.click(screen.getByText('Connect a Station'));
      expect(consumePendingConnectionsModal()).toEqual({
        mode: 'connect-station',
      });
    } finally {
      managed.limit = undefined;
    }
  });

  test('Station setup hands off to the stable shell without adding or selecting an address', async () => {
    const { consumePendingConnectionsModal } = await import(
      '../lib/connectionModalEvents'
    );
    const onClose = vi.fn();
    render(<AddMachineModal isOpen onClose={onClose} />);
    fireEvent.click(screen.getByText('Connect a Station'));
    expect(consumePendingConnectionsModal()).toEqual({
      mode: 'connect-station',
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(localStorage.getItem('station-known-environments')).toBeNull();
  });

  test('the native chooser opens the separate broker-route profile editor', () => {
    mocks.isTauri = true;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AddMachineModal isOpen onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Save an encrypted broker route'));
    expect(
      screen.getByRole('heading', { name: 'Save broker route' }),
    ).toBeTruthy();
    expect(screen.getByLabelText(/Station application address/)).toBeTruthy();
    expect(screen.getByLabelText(/Broker address/)).toBeTruthy();
    expect(
      screen.getByText(
        'Save connection details. Access is approved separately.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save route' })).toBeTruthy();
  });

  test('the SSH dialog returns focus to Add computer after replacing the chooser', async () => {
    render(<ComputersPage />);
    const add = screen.getByRole('button', { name: 'Add computer' });
    add.focus();
    fireEvent.click(add);
    const goal = screen.getByRole('button', {
      name: /Run work on another computer over SSH/,
    });
    goal.focus();
    fireEvent.click(goal);

    expect(
      screen.getByRole('heading', {
        name: 'Run work on another computer over SSH',
      }),
    ).toBeTruthy();
    // The shared surface, not the old bespoke uncentred panel with no scrim.
    expect(document.querySelector('.station-dialog__overlay')).toBeTruthy();
    expect(document.querySelector('.ssh-environment-modal')).toBeNull();

    // Let the chooser finish its own focus cleanup while the creator is open.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.click(cancel);
    await waitFor(() => expect(document.activeElement === add).toBe(true));
  });
});
