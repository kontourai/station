// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedConnection } from '../core/types';
import { ConnectionListPanel } from '../react/connection-manager-modal/ConnectionListPanel';
import type { ConnectionStatus } from '../react/connection-manager-modal-utils';

afterEach(() => vi.unstubAllGlobals());

function saved(
  id: string,
  name: string,
  extra: Partial<SavedConnection> = {},
): SavedConnection {
  const url = `https://${id}.example.test`;
  return {
    profileVersion: 4,
    id,
    name,
    url,
    endpoints: [
      {
        endpointVersion: 1,
        id: `${id}-endpoint`,
        url,
        kind: 'manual',
        priority: 0,
      },
    ],
    selectedEndpointId: `${id}-endpoint`,
    accessMethods: [
      {
        accessVersion: 1,
        id: `${id}-access`,
        kind: 'direct-http',
        endpointId: `${id}-endpoint`,
      },
    ],
    selectedAccessMethodId: `${id}-access`,
    environmentId: null,
    authProtocolVersion: null,
    credentialRef: {
      credentialVersion: 1,
      kind: 'connection',
      id: `${id}-credential`,
    },
    capabilities: null,
    credentialState: 'not-required',
    ...extra,
  };
}

const current = saved('studio', 'Studio Mac');
const online = saved('build', 'Build Box');
const unreachable = saved('home', 'Home Server', {
  lastError: { reason: 'unreachable', at: Date.now() },
});
const refused = saved('lab', 'Lab Box', { credentialState: 'required' });
const checking = saved('bot', 'Bot Runner');
const mismatch = saved('mirror', 'Mirror', {
  lastError: { reason: 'identity-mismatch', at: Date.now() },
});

const STATUS: Record<string, ConnectionStatus> = {
  studio: 'connected',
  build: 'connected',
  home: 'error',
  lab: 'error',
  bot: 'connecting',
  mirror: 'error',
};

function renderPanel(
  presentation: 'page' | 'dialog',
  connections: SavedConnection[],
) {
  render(
    <ConnectionListPanel
      connections={connections}
      activeConnectionId="studio"
      presentation={presentation}
      editingId={null}
      editName=""
      editUrl=""
      credentialEntry=""
      getStatus={(connection) => STATUS[connection.id] ?? 'idle'}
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
}

function row(name: string): HTMLElement {
  const element = screen
    .getByText(name, { selector: '.station-connect-row__name' })
    .closest('.station-connect-row');
  if (!(element instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return element;
}

describe('a saved Station row on the Station page', () => {
  it('says Online, Needs access or Unreachable, the words the header menu uses, in the row chip', () => {
    renderPanel('page', [current, online, unreachable, refused]);
    expect(
      row('Build Box').querySelector('.station-connect-chip')?.textContent,
    ).toBe('Online');
    expect(
      row('Home Server').querySelector('.station-connect-chip')?.textContent,
    ).toBe('Unreachable');
    expect(
      row('Lab Box').querySelector('.station-connect-chip')?.textContent,
    ).toBe('Needs access');
    // The Station in use is not a Switch candidate: it says Current.
    expect(
      row('Studio Mac').querySelector('.station-connect-chip')?.textContent,
    ).toBe('Current · Connected');
  });

  it('C3: an unreachable row says it once: no third line repeating its name and address', () => {
    renderPanel('page', [current, unreachable]);
    const home = row('Home Server');
    expect(within(home).queryByText(/Can.t reach/)).toBeNull();
    expect(
      home.querySelector('.station-connect-row__meta--warning'),
    ).toBeNull();
    // The address stays as the row's own second line.
    expect(home.querySelector('.station-connect-row__url')?.textContent).toBe(
      'https://home.example.test',
    );
  });

  it('C3: a row that needs access keeps its Request access button without repeating the state in a sentence', () => {
    renderPanel('page', [current, refused]);
    const lab = row('Lab Box');
    expect(within(lab).queryByText('Credential required')).toBeNull();
    expect(
      within(lab).getByRole('button', { name: 'Request access to Lab Box' }),
    ).toBeTruthy();
  });

  it('R5: a row that needs access draws the menu’s triangle, and Request access is its one action, with no Retry', () => {
    renderPanel('page', [current, refused]);
    const lab = row('Lab Box');
    // The same dot the header menu draws for the same Station, not a red one.
    expect(
      lab
        .querySelector('.station-connect-row__status [aria-label]')
        ?.getAttribute('aria-label'),
    ).toBe('needs pairing');
    const request = within(lab).getAllByRole('button', {
      name: 'Request access to Lab Box',
    });
    expect(request).toHaveLength(1);
    // In the action slot, where Switch and Retry go, not under the name.
    expect(request[0].closest('.station-connect-row__actions')).not.toBeNull();
    expect(request[0].closest('.station-connect-row__meta')).toBeNull();
    expect(
      within(lab).queryByRole('button', { name: 'Retry Lab Box' }),
    ).toBeNull();
    expect(
      within(lab).queryByRole('button', { name: 'Switch to Lab Box' }),
    ).toBeNull();
  });

  it('R5: the Station in use that needs access has the triangle too, and keeps its one Request access beside its name', () => {
    const refusedCurrent = saved('studio', 'Studio Mac', {
      credentialState: 'required',
    });
    renderPanel('page', [refusedCurrent, online]);
    const studio = row('Studio Mac');
    expect(
      studio
        .querySelector('.station-connect-row__status [aria-label]')
        ?.getAttribute('aria-label'),
    ).toBe('needs pairing');
    const request = within(studio).getAllByRole('button', {
      name: 'Request access to Studio Mac',
    });
    expect(request).toHaveLength(1);
    expect(request[0].closest('.station-connect-row__meta')).not.toBeNull();
  });

  it('C3: a different Station answering keeps its explanation, which no state word carries', () => {
    renderPanel('page', [current, mismatch]);
    const mirror = row('Mirror');
    expect(
      mirror.querySelector('.station-connect-row__meta--warning'),
    ).not.toBeNull();
    expect(
      within(mirror).getByRole('button', { name: 'Connect Mirror again' }),
    ).toBeTruthy();
  });

  it('C4: a row still checking says muted Checking… in place of a disabled Switch', () => {
    renderPanel('page', [current, checking]);
    const bot = row('Bot Runner');
    expect(within(bot).getByText('Checking…').className).toContain(
      'station-connect-row__checking',
    );
    expect(
      within(bot).queryByRole('button', { name: 'Switch to Bot Runner' }),
    ).toBeNull();
    // One word, not a chip beside it that says the same.
    expect(bot.querySelector('.station-connect-chip')).toBeNull();
  });

  it('offers Switch once the Station answered, and Retry when it did not', () => {
    renderPanel('page', [current, online, unreachable]);
    expect(
      within(row('Build Box')).getByRole('button', {
        name: 'Switch to Build Box',
      }),
    ).toHaveProperty('disabled', false);
    expect(
      within(row('Home Server')).getByRole('button', {
        name: 'Retry Home Server',
      }),
    ).toBeTruthy();
  });
});

describe('a saved Station row in the dialog', () => {
  it('keeps the chip and the sentence it always had', () => {
    renderPanel('dialog', [current, online, unreachable]);
    expect(
      row('Build Box').querySelector('.station-connect-chip')?.textContent,
    ).toBe('Reachable');
    expect(
      row('Home Server').querySelector('.station-connect-chip')?.textContent,
    ).toBe("Can't connect");
    expect(within(row('Home Server')).getByRole('status').textContent).toMatch(
      /Can.t reach/,
    );
  });
});
