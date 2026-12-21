// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedConnection } from '../core/types';
import { ConnectionListPanel } from '../react/connection-manager-modal/ConnectionListPanel';

afterEach(() => vi.unstubAllGlobals());

const connection: SavedConnection = {
  profileVersion: 4,
  id: 'station-one',
  name: 'Station One',
  url: 'https://station-one.example.ts.net',
  endpoints: [
    {
      endpointVersion: 1,
      id: 'station-one-endpoint',
      url: 'https://station-one.example.ts.net',
      kind: 'tailnet-https',
      priority: 0,
    },
  ],
  selectedEndpointId: 'station-one-endpoint',
  accessMethods: [
    {
      accessVersion: 1,
      id: 'station-one-access',
      kind: 'direct-http',
      endpointId: 'station-one-endpoint',
    },
  ],
  selectedAccessMethodId: 'station-one-access',
  environmentId: null,
  authProtocolVersion: null,
  credentialRef: {
    credentialVersion: 1,
    kind: 'connection',
    id: 'station-one-credential',
  },
  capabilities: null,
  credentialState: 'not-required',
};

/**
 * The desktop-supervised local server while it is NOT running:
 * `injectedConnectionStateLabel` returns 'Not running' for this shape, which is
 * the row's `isLocalServerDown` cue. Without a fixture in this state the row's
 * only conditional never evaluates true and nothing here has power over it.
 */
const downLocalServer: SavedConnection = {
  ...connection,
  id: 'local-server',
  name: 'Local Server',
  url: 'http://127.0.0.1:3141',
  injected: true,
  injectedSource: 'managed-loopback',
  injectedStatus: 'stopped',
  ownerId: 'sidecar-one',
};

function renderPanel(
  onSelect = vi.fn(),
  {
    connections = [connection],
    activeConnectionId = connection.id,
    onRestartInjectedConnection,
    localStationOwnerId,
    onMakeDefaultProfile,
    canEditSharedProfiles,
    canRemoveSharedProfiles,
    sharedProfilesVisibleToCli,
    onStartEdit = vi.fn(),
    onRemove = () => {},
    onRequestAccess = vi.fn(),
    onPairPhone,
    renderConnectionDetails,
  }: {
    renderConnectionDetails?: (connection: SavedConnection) => React.ReactNode;
    connections?: SavedConnection[];
    activeConnectionId?: string;
    onRestartInjectedConnection?: (connection: SavedConnection) => void;
    localStationOwnerId?: string;
    onMakeDefaultProfile?: (connection: SavedConnection) => void;
    canEditSharedProfiles?: boolean;
    canRemoveSharedProfiles?: boolean;
    sharedProfilesVisibleToCli?: boolean;
    onStartEdit?: (connection: SavedConnection) => void;
    onRemove?: (connectionId: string) => void;
    onRequestAccess?: (connection?: SavedConnection) => void;
    onPairPhone?: () => void;
  } = {},
) {
  render(
    <ConnectionListPanel
      connections={connections}
      renderConnectionDetails={renderConnectionDetails}
      activeConnectionId={activeConnectionId}
      onRestartInjectedConnection={onRestartInjectedConnection}
      localStationOwnerId={localStationOwnerId}
      canEditSharedProfiles={canEditSharedProfiles}
      canRemoveSharedProfiles={canRemoveSharedProfiles}
      sharedProfilesVisibleToCli={sharedProfilesVisibleToCli}
      editingId={null}
      editName=""
      editUrl=""
      credentialEntry=""
      getStatus={() => 'connected'}
      onSelect={onSelect}
      onCheck={() => {}}
      onStartEdit={onStartEdit}
      onRemove={onRemove}
      onEditNameChange={() => {}}
      onEditUrlChange={() => {}}
      onCredentialEntryChange={() => {}}
      onRemoveCredential={() => {}}
      onConfirmEndpoint={() => {}}
      onSaveEdit={() => {}}
      onCancelEdit={() => {}}
      onAddManual={() => {}}
      onRequestAccess={onRequestAccess}
      onPairPhone={onPairPhone}
      onMakeDefaultProfile={onMakeDefaultProfile}
      onScanQr={() => {}}
      onEnterPairingCode={() => {}}
      onViewDevices={() => {}}
      discoveryAvailable={false}
      onDiscover={() => {}}
    />,
  );
  return onSelect;
}

describe('ConnectionListPanel', () => {
  it('shows the app lifetime on the managed local Station row', () => {
    renderPanel(vi.fn(), {
      connections: [downLocalServer],
      localStationOwnerId: 'sidecar-one',
    });
    expect(screen.getByTestId('local-station-lifetime').textContent).toBe(
      'Runs only while the Station app is open.',
    );
  });

  it('shows the app lifetime on the saved profile coalesced with its sidecar', () => {
    renderPanel(vi.fn(), {
      connections: [{ ...connection, ownerId: 'sidecar-one' }],
      localStationOwnerId: 'sidecar-one',
    });
    expect(screen.getByTestId('local-station-lifetime').textContent).toBe(
      'Runs only while the Station app is open.',
    );
  });

  it('does not apply the app lifetime detail to unrelated or CLI connections', () => {
    renderPanel(vi.fn(), {
      connections: [
        { ...connection, id: 'remote-profile', ownerId: 'another-sidecar' },
        {
          ...downLocalServer,
          id: 'cli-base',
          ownerId: undefined,
          injectedSource: 'cli-base',
        },
      ],
      localStationOwnerId: 'sidecar-one',
    });
    expect(screen.queryByTestId('local-station-lifetime')).toBeNull();
  });

  it('copies the complete address and enables managed edits only with the owner capability', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const onStartEdit = vi.fn();
    const profile = {
      ...connection,
      id: 'station-profile:remote',
      url: 'https://a-very-long-saved-station-address.example.test:8443',
    };
    renderPanel(vi.fn(), {
      connections: [profile],
      canEditSharedProfiles: true,
      onStartEdit,
    });
    const more = screen.getByRole('button', {
      name: 'More actions for Station One',
    });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy address' }));
    expect(writeText).toHaveBeenCalledWith(profile.url);
    await screen.findByText('Address copied');
    fireEvent.click(more);
    const edit = screen.getByRole('menuitem', {
      name: 'Edit Station',
    }) as HTMLButtonElement;
    expect(edit.disabled).toBe(false);
    fireEvent.click(edit);
    expect(onStartEdit).toHaveBeenCalledWith(profile);
  });

  it('does not claim success when the clipboard rejects copying', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    renderPanel();
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for Station One' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy address' }));
    await screen.findByText('Could not copy. The full address is shown above.');
    expect(screen.queryByText('Address copied')).toBeNull();
  });
  it('makes a pending approval the row status, with its countdown and a way to stop waiting', () => {
    const pending = { ...connection, credentialState: 'required' as const };
    const now = Date.now();
    // The exact record shape the pairing panel persists for a code request.
    globalThis.localStorage.setItem(
      `station-pairing-pending-exchange:v1:${pending.url}:code`,
      JSON.stringify({
        endpoint: pending.url,
        offerId: 'offer-1',
        proof: 'ABCDE12345',
        requestId: 'request-1',
        requestedAt: now,
        expiresAt: now + 150_000,
        browserSession: false,
        requestKind: 'code',
        targetConnectionId: pending.id,
        targetConnectionLabel: pending.name,
      }),
    );
    const onCancelPendingApproval = vi.fn();
    const renderConnectionDetails = vi.fn(() => (
      <p>Extensions from Station One are off on this device.</p>
    ));
    try {
      render(
        <ConnectionListPanel
          connections={[pending]}
          activeConnectionId={pending.id}
          pendingConnectionId={pending.id}
          onCancelPendingApproval={onCancelPendingApproval}
          renderConnectionDetails={renderConnectionDetails}
          editingId={null}
          editName=""
          editUrl=""
          credentialEntry=""
          // Every probe fails while this device has no access yet.
          getStatus={() => 'error'}
          onSelect={() => {}}
          onCheck={() => {}}
          onStartEdit={() => {}}
          onRemove={() => {}}
          onEditNameChange={() => {}}
          onEditUrlChange={() => {}}
          onCredentialEntryChange={() => {}}
          onRemoveCredential={() => {}}
          onConfirmEndpoint={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onAddManual={() => {}}
          onRequestAccess={() => {}}
          onScanQr={() => {}}
          onEnterPairingCode={() => {}}
          onViewDevices={() => {}}
          discoveryAvailable={false}
          onDiscover={() => {}}
        />,
      );

      expect(document.body.textContent).not.toContain("Can't connect");
      // One status: the status line says it, and nothing repeats it.
      expect(screen.getByText('Current · Waiting for approval')).toBeTruthy();
      expect(document.body.textContent?.match(/approv/gi)).toHaveLength(1);
      // The countdown and the one action share the row under it.
      const countdown = screen.getByText(/^Expires in 2m 30s$/);
      const stop = screen.getByRole('button', {
        name: 'Stop waiting for Station One',
      });
      expect(countdown.parentElement).toBe(stop.parentElement);
      expect(
        screen.queryByRole('button', { name: 'Request access to Station One' }),
      ).toBeNull();

      // Station-scoped cards wait for access instead of crowding the row.
      fireEvent.click(
        screen.getByRole('button', { name: 'View details for Station One' }),
      );
      expect(renderConnectionDetails).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toContain('Extensions from');

      fireEvent.click(
        screen.getByRole('button', { name: 'Stop waiting for Station One' }),
      );
      expect(onCancelPendingApproval).toHaveBeenCalledOnce();
    } finally {
      globalThis.localStorage.clear();
    }
  });

  it('keeps every connection method visible without an advanced disclosure', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
    try {
      renderPanel();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }

    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Add a Station address' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan a QR code' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /advanced/i })).toBeNull();
  });

  it('does not offer QR scanning without a camera API, keeping code entry', () => {
    expect(navigator.mediaDevices).toBeUndefined();
    renderPanel();

    expect(screen.queryByRole('button', { name: 'Scan a QR code' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Add a Station address' }),
    ).toBeTruthy();
  });

  it('hides the host-only Station-access section on a client-only device', () => {
    render(
      <ConnectionListPanel
        connections={[connection]}
        activeConnectionId={connection.id}
        hasLocalStation={false}
        editingId={null}
        editName=""
        editUrl=""
        credentialEntry=""
        getStatus={() => 'connected'}
        onSelect={() => {}}
        onCheck={() => {}}
        onStartEdit={() => {}}
        onRemove={() => {}}
        onEditNameChange={() => {}}
        onEditUrlChange={() => {}}
        onCredentialEntryChange={() => {}}
        onRemoveCredential={() => {}}
        onConfirmEndpoint={() => {}}
        onSaveEdit={() => {}}
        onCancelEdit={() => {}}
        onAddManual={() => {}}
        onRequestAccess={() => {}}
        onScanQr={() => {}}
        onEnterPairingCode={() => {}}
        onViewDevices={() => {}}
        discoveryAvailable={false}
        onDiscover={() => {}}
      />,
    );

    expect(
      screen.queryByRole('region', { name: 'Manage access to this Station' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Devices with access' }),
    ).toBeNull();
    // The client-side sections stay: joining another Station and requesting
    // access to one are the phone's real capabilities (station#2205).
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Enter a pairing code' }),
    ).toBeTruthy();
  });

  it('names the Station whose device access will change', () => {
    renderPanel();
    expect(
      screen.getByRole('heading', { name: 'Access to Station One' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Manage access to this Station' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Devices with access' }),
    ).toBeTruthy();
  });

  it('opens row details without switching, then switches only from its explicit action', () => {
    const onSelect = renderPanel(vi.fn(), {
      activeConnectionId: 'another-station',
    });
    const details = screen.getByRole('button', {
      name: 'View details for Station One',
    });
    fireEvent.click(details);
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(onSelect).not.toHaveBeenCalled();
    const change = screen.getByRole('button', {
      name: 'Switch to Station One',
    });
    fireEvent.click(change);
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith(connection);
  });

  it('keeps reconnect explicit in the saved Station actions', () => {
    const requestAccess = vi.fn();
    renderPanel(vi.fn(), { onRequestAccess: requestAccess });
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for Station One' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reconnect' }));
    expect(requestAccess).toHaveBeenCalledExactlyOnceWith(connection);
  });

  it('requires switching before reconnecting an inactive Station', () => {
    const requestAccess = vi.fn();
    const select = vi.fn();
    renderPanel(select, {
      activeConnectionId: 'other',
      onRequestAccess: requestAccess,
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'More actions for Station One' }),
    );
    expect(screen.queryByRole('menuitem', { name: 'Reconnect' })).toBeNull();
    expect(requestAccess).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it('prioritizes restoring this device over inviting another one', () => {
    const target = { ...connection, credentialState: 'required' as const };
    const onRequestAccess = vi.fn();
    const onPairPhone = vi.fn();
    renderPanel(vi.fn(), {
      connections: [target],
      onRequestAccess,
      onPairPhone,
    });
    expect(screen.getByText('Current · Needs access')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'needs pairing' })).toBeTruthy();
    expect(screen.queryByText('Current · Connected')).toBeNull();
    const recover = screen.getByRole('button', {
      name: 'Request access to Station One',
    });
    expect(
      screen.getByRole('button', { name: 'Connect a device' }),
    ).toBeTruthy();
    expect(
      Array.from(document.querySelectorAll('.station-connect-btn--primary')),
    ).toEqual([recover]);
    fireEvent.click(recover);
    expect(onRequestAccess).toHaveBeenCalledExactlyOnceWith(target);
    expect(onPairPhone).not.toHaveBeenCalled();
  });

  it('does not offer an access request for an already usable connection', () => {
    renderPanel();
    expect(
      screen.queryByRole('region', { name: 'Connect this device' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
  });

  it('keeps the active Station name visible and reserves row width for its identity', () => {
    renderPanel();

    const name = screen.getByText('Station One');
    const row = name.closest('.station-connect-row');
    expect(row?.className).toContain('station-connect-row--active');
    expect(name.className).toContain('station-connect-row__name');
    expect(screen.queryByText('Active')).toBeNull();
    expect(row?.querySelector('.station-connect-row__url')?.textContent).toBe(
      connection.url,
    );
  });

  it('puts reachability, edit, and Forget behind a keyboard-operable overflow', () => {
    const onCheck = vi.fn();
    const onStartEdit = vi.fn();
    const onRemove = vi.fn();
    render(
      <ConnectionListPanel
        connections={[connection]}
        activeConnectionId={connection.id}
        editingId={null}
        editName=""
        editUrl=""
        credentialEntry=""
        getStatus={() => 'connected'}
        onSelect={() => {}}
        onCheck={onCheck}
        onStartEdit={onStartEdit}
        onRemove={onRemove}
        onEditNameChange={() => {}}
        onEditUrlChange={() => {}}
        onCredentialEntryChange={() => {}}
        onRemoveCredential={() => {}}
        onConfirmEndpoint={() => {}}
        onSaveEdit={() => {}}
        onCancelEdit={() => {}}
        onAddManual={() => {}}
        onRequestAccess={() => {}}
        onScanQr={() => {}}
        onEnterPairingCode={() => {}}
        onViewDevices={() => {}}
        discoveryAvailable={false}
        onDiscover={() => {}}
      />,
    );

    expect(
      screen.queryByRole('menuitem', { name: 'Forget Station' }),
    ).toBeNull();
    const overflow = screen.getByRole('button', {
      name: 'More actions for Station One',
    });
    expect(overflow.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(overflow);
    expect(overflow.getAttribute('aria-expanded')).toBe('true');
    const check = screen.getByRole('menuitem', { name: 'Check reachability' });
    expect(document.activeElement).toBe(check);
    fireEvent.keyDown(check, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: 'Reconnect' }),
    );
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: 'Copy address' }),
    );
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: 'Edit Station' }),
    );
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(overflow);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Forget Station' }));
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm forgetting Station One' }),
    );
    expect(onRemove).toHaveBeenCalledWith(connection.id);
  });

  it('offers no selection control while the local server is down', () => {
    const onRestart = vi.fn();
    const onSelect = renderPanel(vi.fn(), {
      connections: [downLocalServer],
      onRestartInjectedConnection: onRestart,
    });

    // A not-running local server has no base to select or probe. The row must
    // not carry the selection overlay at all — not merely an inert one.
    expect(
      screen.queryByRole('button', { name: 'Select Local Server' }),
    ).toBeNull();

    const row = screen.getByText('Not running').closest('.station-connect-row');
    expect(row).not.toBeNull();
    expect(row?.className).toContain('station-connect-row--inactive');
    expect(row?.querySelector('.station-connect-row__select')).toBeNull();

    // Nothing reachable in the row can select it. This holds however the
    // control is spelled, so it survives a rename of the class or the label.
    const rowButtons = Array.from(row?.querySelectorAll('button') ?? []);
    expect(rowButtons.map((button) => button.textContent)).toEqual(['Restart']);
    for (const button of rowButtons) fireEvent.click(button);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onRestart).toHaveBeenCalledWith(downLocalServer);
  });

  it('still offers selection while the local server is running', () => {
    const onSelect = renderPanel(vi.fn(), {
      connections: [{ ...downLocalServer, injectedStatus: 'running' as const }],
    });

    const selectButton = screen.getByRole('button', {
      name: 'View details for Local Server',
    });
    fireEvent.click(selectButton);
    fireEvent.click(
      screen.getByRole('button', { name: 'Switch to Local Server' }),
    );
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('drives a starting local server dot from its lifecycle, not the health probe', () => {
    // `renderPanel` reports every row as connected, so only the lifecycle
    // mapping can put a connecting dot here.
    renderPanel(vi.fn(), {
      connections: [
        { ...downLocalServer, injectedStatus: 'starting' as const },
      ],
    });
    expect(screen.getByText('Starting…')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'connecting' })).toBeTruthy();
  });

  it('renders a CLI base like a reachable Station: URL, probe-driven dot, no status line', () => {
    // Injected with no lifecycle status. Even a mismatch or missing
    // credential on it never becomes a pairing prompt: the store cannot
    // re-pair an injected connection.
    const cliBase: SavedConnection = {
      ...connection,
      id: 'cli-base',
      name: 'CLI Station',
      url: 'http://127.0.0.1:3141',
      injected: true,
      injectedSource: 'cli-base',
      credentialState: 'required',
      lastError: { reason: 'identity-mismatch', at: Date.now() },
    };
    renderPanel(vi.fn(), { connections: [cliBase] });

    expect(screen.getByText('http://127.0.0.1:3141')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'connected' })).toBeTruthy();
    expect(
      document.querySelector('.station-connect-row__meta--warning'),
    ).toBeNull();
  });

  it('offers an explicit CLI-default action only for a shared saved Station', () => {
    const onMakeDefaultProfile = vi.fn();
    const sharedProfile = { ...connection, id: 'station-profile:kontour' };
    renderPanel(vi.fn(), {
      connections: [sharedProfile],
      onMakeDefaultProfile,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Make Station One the CLI default',
      }),
    );
    expect(onMakeDefaultProfile).toHaveBeenCalledWith(sharedProfile);
  });

  /**
   * station#1776 — the row's failure copy names the actual saved connection,
   * not a generic "this address" (constraint #1 of the connection-truth
   * plan: never invent a placeholder, thread the real label through).
   */
  it('names the connection in its failure copy row', () => {
    renderPanel(vi.fn(), {
      connections: [
        {
          ...connection,
          lastError: { reason: 'unreachable', at: Date.now() },
        },
      ],
    });

    // `role="status"` is also used elsewhere (e.g. the local-server state
    // label); scope to the failure-copy element by its warning class.
    const failureRow = document.querySelector(
      '.station-connect-row__meta--warning',
    );
    expect(failureRow).not.toBeNull();
    expect(failureRow?.textContent).toContain('Station One');
    expect(failureRow?.textContent).toContain(
      'https://station-one.example.ts.net',
    );
    // A failure with nothing for this device to do offers no action.
    expect(failureRow?.querySelector('button')).toBeNull();
  });

  /**
   * station#1713 — a healthy host awaiting device approval is never
   * rendered as a row failure; there is nothing wrong to explain.
   */
  it('renders no failure row for a connection merely awaiting approval', () => {
    renderPanel(vi.fn(), {
      connections: [
        {
          ...connection,
          lastError: { reason: 'awaiting-approval', at: Date.now() },
        },
      ],
    });

    expect(
      document.querySelector('.station-connect-row__meta--warning'),
    ).toBeNull();
  });

  // station#4513 — a card carrying more than one problem at once used to
  // stack every prose block it had; it now shows exactly one status line
  // (and one action) for its DOMINANT state, precedence pending-approval >
  // identity-mismatch > credential-required.
  describe('one status line per card (station#4513)', () => {
    const compound: SavedConnection = {
      ...connection,
      id: 'station-profile:kontour',
      credentialState: 'required',
      lastError: { reason: 'identity-mismatch', at: Date.now() },
    };

    function warningRows() {
      return Array.from(
        document.querySelectorAll('.station-connect-row__meta--warning'),
      );
    }

    it('shows only the pending line for a card carrying mismatch + credential + pending', () => {
      render(
        <ConnectionListPanel
          connections={[compound]}
          activeConnectionId={compound.id}
          pendingConnectionId={compound.id}
          editingId={null}
          editName=""
          editUrl=""
          credentialEntry=""
          getStatus={() => 'connecting'}
          onSelect={() => {}}
          onCheck={() => {}}
          onStartEdit={() => {}}
          onRemove={() => {}}
          onEditNameChange={() => {}}
          onEditUrlChange={() => {}}
          onCredentialEntryChange={() => {}}
          onRemoveCredential={() => {}}
          onConfirmEndpoint={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onAddManual={() => {}}
          onRequestAccess={() => {}}
          onScanQr={() => {}}
          onEnterPairingCode={() => {}}
          onViewDevices={() => {}}
          discoveryAvailable={false}
          onDiscover={() => {}}
        />,
      );

      // The pending state is the status line itself; no warning prose
      // block renders under it.
      expect(screen.getByText('Current · Waiting for approval')).toBeTruthy();
      const rows = warningRows();
      expect(rows).toHaveLength(0);
      // The retired copy: none of the other three prose blocks render
      // alongside it — including the identity-mismatch explanation this
      // same connection also carries in `lastError`.
      expect(document.body.textContent).not.toContain('Credential required');
      expect(document.body.textContent).not.toContain(
        "isn't the one this device paired with",
      );
      // No action without a way to stop waiting: waiting is all there is.
      expect(screen.queryByRole('button', { name: /Stop waiting/ })).toBeNull();
    });

    it('shows only the mismatch line (short summary + Connect again) when nothing is pending', () => {
      renderPanel(vi.fn(), { connections: [compound] });

      const rows = warningRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toContain(
        "isn't the one this device paired with",
      );
      // The SHORT summary only — the full explanation sentence moved to the
      // edit view and must not render on the collapsed card.
      expect(document.body.textContent).not.toContain('Credential required');
      expect(
        screen.getByRole('button', { name: /Connect .* again/ }),
      ).toBeTruthy();
    });

    it('falls back to Credential required when nothing outranks it', () => {
      renderPanel(vi.fn(), {
        connections: [{ ...connection, credentialState: 'required' as const }],
      });

      const rows = warningRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toBe('Credential requiredRequest access');
      expect(
        screen.getByRole('button', {
          name: 'Request access to Station One',
        }),
      ).toBeTruthy();
    });

    it('ranks a missing credential above a generic failure on the same card', () => {
      renderPanel(vi.fn(), {
        connections: [
          {
            ...connection,
            credentialState: 'required' as const,
            lastError: { reason: 'unreachable', at: Date.now() },
          },
        ],
      });

      const rows = warningRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toBe('Credential requiredRequest access');
    });

    it('renders no status line at all for a healthy connection', () => {
      renderPanel();
      expect(warningRows()).toHaveLength(0);
    });

    it('moves the full mismatch explanation to the edit view, not the row', () => {
      render(
        <ConnectionListPanel
          connections={[
            {
              ...connection,
              lastError: { reason: 'identity-mismatch', at: Date.now() },
            },
          ]}
          activeConnectionId={connection.id}
          editingId={connection.id}
          editName={connection.name}
          editUrl={connection.url}
          credentialEntry=""
          getStatus={() => 'error'}
          onSelect={() => {}}
          onCheck={() => {}}
          onStartEdit={() => {}}
          onRemove={() => {}}
          onEditNameChange={() => {}}
          onEditUrlChange={() => {}}
          onCredentialEntryChange={() => {}}
          onRemoveCredential={() => {}}
          onConfirmEndpoint={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onAddManual={() => {}}
          onRequestAccess={() => {}}
          onScanQr={() => {}}
          onEnterPairingCode={() => {}}
          onViewDevices={() => {}}
          discoveryAvailable={false}
          onDiscover={() => {}}
        />,
      );

      const rows = warningRows();
      expect(rows).toHaveLength(1);
      // The FULL explanation — summary AND action sentence — only in the
      // edit view, which is the one place it renders.
      expect(rows[0]?.textContent).toContain(
        "isn't the one this device paired with",
      );
      expect(rows[0]?.textContent).toMatch(/connect again, or remove/i);
    });

    /**
     * station#4512 review (H2/L5) — `tests/connect-remote-auth-recovery.spec.ts`
     * locates the row by `getByText('Credential required', { exact: true })`.
     * The old single-`div` shape concatenated the status text and the
     * button's own label into one string ("Credential requiredRequest
     * access"), so no element's exact text was ever "Credential required" —
     * the status line now has its own `<span role="status">`, and the
     * action button is a SIBLING of it, not a descendant, so an assistive
     * technology's live-region announcement is the status alone.
     */
    it('gives the status text its own exact-text, live-region span, separate from the action button', () => {
      renderPanel(vi.fn(), {
        connections: [{ ...connection, credentialState: 'required' as const }],
      });

      const statusSpan = screen.getByText('Credential required', {
        exact: true,
      });
      expect(statusSpan.tagName).toBe('SPAN');
      expect(statusSpan.getAttribute('role')).toBe('status');

      const actionButton = screen.getByRole('button', {
        name: 'Request access to Station One',
      });
      // The button must not be a descendant of the status span — it is
      // outside the announced live region.
      expect(statusSpan.contains(actionButton)).toBe(false);
      expect(actionButton.closest('[role="status"]')).toBeNull();
    });

    // station#4512 review (M4) — `authentication-failed` used to fall into
    // the same generic "Credential required" bucket as a connection that
    // never had a credential at all, which lost the #3903 insight this row
    // used to carry: the address is fine, only this device isn't
    // authorised. It is its own line now, ahead of the generic bucket.
    it('names an authentication failure distinctly from a bare missing credential', () => {
      renderPanel(vi.fn(), {
        connections: [
          {
            ...connection,
            lastError: { reason: 'authentication-failed', at: Date.now() },
          },
        ],
      });

      const rows = warningRows();
      expect(rows).toHaveLength(1);
      expect(
        screen.getByText("This device isn't authorised on this Station", {
          exact: true,
        }),
      ).toBeTruthy();
      expect(rows[0]?.textContent).not.toBe('Credential required');
      expect(
        screen.getByRole('button', {
          name: 'Request access to Station One',
        }),
      ).toBeTruthy();
    });

    it('moves the full #3903 explanation for an authentication failure to the edit view', () => {
      render(
        <ConnectionListPanel
          connections={[
            {
              ...connection,
              lastError: { reason: 'authentication-failed', at: Date.now() },
            },
          ]}
          activeConnectionId={connection.id}
          editingId={connection.id}
          editName={connection.name}
          editUrl={connection.url}
          credentialEntry=""
          getStatus={() => 'error'}
          onSelect={() => {}}
          onCheck={() => {}}
          onStartEdit={() => {}}
          onRemove={() => {}}
          onEditNameChange={() => {}}
          onEditUrlChange={() => {}}
          onCredentialEntryChange={() => {}}
          onRemoveCredential={() => {}}
          onConfirmEndpoint={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onAddManual={() => {}}
          onRequestAccess={() => {}}
          onScanQr={() => {}}
          onEnterPairingCode={() => {}}
          onViewDevices={() => {}}
          discoveryAvailable={false}
          onDiscover={() => {}}
        />,
      );

      const rows = warningRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toContain("isn't accepting this device");
      expect(rows[0]?.textContent).toMatch(
        /the address is fine.*isn't authorised there/i,
      );
    });
  });

  /**
   * station#4512 review (M6) — Forget used to remove a saved connection on
   * a single tap. Two deliberate taps now, matching `PairedDeviceList.tsx`'s
   * `DeviceRow` revoke confirm (`confirming ? <Confirm/Cancel> : <normal
   * actions>`) — the same mechanism `ConnectionBannerSource.tsx` names as
   * its own "Remove connection" control's origin. The confirm step also
   * restores the sheet's only remaining statement of Forget's blast radius
   * (station#4513 deleted the header subtitle that used to carry it).
   */
  // #2525: a shared saved Station (the profile file the station CLI also
  // reads) could only be forgotten "in the CLI", which a phone does not have.
  describe('forgetting a shared saved Station (#2525)', () => {
    const sharedProfile = { ...connection, id: 'station-profile:kontour' };

    it('stays a pointer to the CLI when the host cannot remove shared profiles', () => {
      renderPanel(vi.fn(), { connections: [sharedProfile] });
      fireEvent.click(
        screen.getByRole('button', { name: 'More actions for Station One' }),
      );
      const forget = screen.getByRole('menuitem', {
        name: 'Forget in the CLI',
      }) as HTMLButtonElement;
      expect(forget.disabled).toBe(true);
    });

    it('confirms, says what it removes, and hands the shared id to the host', () => {
      const onRemove = vi.fn();
      renderPanel(vi.fn(), {
        connections: [sharedProfile],
        canRemoveSharedProfiles: true,
        sharedProfilesVisibleToCli: true,
        onRemove,
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'More actions for Station One' }),
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Forget Station' }));
      expect(onRemove).not.toHaveBeenCalled();
      expect(
        screen.getByText(
          'Removes it from this device, including from the station CLI if you use it here.',
        ),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', {
          name: `Confirm forgetting ${sharedProfile.name}`,
        }),
      );
      expect(onRemove).toHaveBeenCalledWith('station-profile:kontour');
    });

    it('does not mention the CLI where no CLI shares the saved Stations', () => {
      renderPanel(vi.fn(), {
        connections: [sharedProfile],
        canRemoveSharedProfiles: true,
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'More actions for Station One' }),
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Forget Station' }));
      expect(
        screen.getByText('Removes it from this device only.'),
      ).toBeTruthy();
      expect(screen.queryByText(/station CLI/)).toBeNull();
    });
  });

  describe('Forget confirmation (station#4512 M6)', () => {
    it('arms on the first tap without removing anything, then requires a second, explicit tap', () => {
      const onRemove = vi.fn();
      render(
        <ConnectionListPanel
          connections={[connection]}
          activeConnectionId={connection.id}
          editingId={null}
          editName=""
          editUrl=""
          credentialEntry=""
          getStatus={() => 'connected'}
          onSelect={() => {}}
          onCheck={() => {}}
          onStartEdit={() => {}}
          onRemove={onRemove}
          onEditNameChange={() => {}}
          onEditUrlChange={() => {}}
          onCredentialEntryChange={() => {}}
          onRemoveCredential={() => {}}
          onConfirmEndpoint={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onAddManual={() => {}}
          onRequestAccess={() => {}}
          onScanQr={() => {}}
          onEnterPairingCode={() => {}}
          onViewDevices={() => {}}
          discoveryAvailable={false}
          onDiscover={() => {}}
        />,
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: 'More actions for Station One',
        }),
      );
      const forgetButton = screen.getByRole('menuitem', {
        name: 'Forget Station',
      });
      fireEvent.click(forgetButton);
      // Arming must not remove anything by itself.
      expect(onRemove).not.toHaveBeenCalled();
      // The scope statement the deleted subtitle used to carry, restored
      // here — the moment it is actually relevant.
      expect(
        screen.getByText('Removes it from this device only.'),
      ).toBeTruthy();
      // The plain Forget affordance is gone; Confirm/Cancel replace it.
      expect(
        screen.queryByRole('menuitem', { name: 'Forget Station' }),
      ).toBeNull();

      const confirmButton = screen.getByRole('button', {
        name: `Confirm forgetting ${connection.name}`,
      });
      fireEvent.click(confirmButton);
      expect(onRemove).toHaveBeenCalledWith(connection.id);
    });

    it('Cancel disarms without removing anything, and restores the plain Forget control', () => {
      const onRemove = vi.fn();
      render(
        <ConnectionListPanel
          connections={[connection]}
          activeConnectionId={connection.id}
          editingId={null}
          editName=""
          editUrl=""
          credentialEntry=""
          getStatus={() => 'connected'}
          onSelect={() => {}}
          onCheck={() => {}}
          onStartEdit={() => {}}
          onRemove={onRemove}
          onEditNameChange={() => {}}
          onEditUrlChange={() => {}}
          onCredentialEntryChange={() => {}}
          onRemoveCredential={() => {}}
          onConfirmEndpoint={() => {}}
          onSaveEdit={() => {}}
          onCancelEdit={() => {}}
          onAddManual={() => {}}
          onRequestAccess={() => {}}
          onScanQr={() => {}}
          onEnterPairingCode={() => {}}
          onViewDevices={() => {}}
          discoveryAvailable={false}
          onDiscover={() => {}}
        />,
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: 'More actions for Station One',
        }),
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Forget Station' }));
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(onRemove).not.toHaveBeenCalled();
      expect(
        screen.queryByText('Removes it from this device only.'),
      ).toBeNull();
      expect(
        screen.getByRole('button', {
          name: 'More actions for Station One',
        }),
      ).toBeTruthy();
    });
  });
});

it('shows host extension management only inside the expanded Station details', () => {
  renderPanel(vi.fn(), {
    renderConnectionDetails: (station) => (
      <button type="button">Extensions from {station.name}</button>
    ),
  });
  expect(
    screen.queryByRole('button', { name: 'Extensions from Station One' }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for Station One' }),
  );
  expect(
    screen.getByRole('button', { name: 'Extensions from Station One' }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for Station One' }),
  );
  expect(
    screen.queryByRole('button', { name: 'Extensions from Station One' }),
  ).toBeNull();
});
