// @vitest-environment jsdom

import type { AuthorityObservationGrant } from '@kontourai/station-contracts/authority-observation';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { STATION_READINESS_WATCH_MS } from '../../../hooks/useExecutionStationCatalog';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { StartStationMenu } from '../StartMenus';
import { StartPickerMenus } from '../StartPickerMenus';
import {
  StationChoiceTrigger,
  useStartStationChoice,
} from '../StartStationControl';

// Hold the real offer at its import boundary so a fast disk cannot hide a
// request on a normal start or a missing control while the chunk is in flight.
const offerImport = vi.hoisted(() => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { requested: vi.fn(), waiting, release };
});
vi.mock('../StartStationOffer', async (importOriginal) => {
  offerImport.requested();
  await offerImport.waiting;
  return importOriginal<typeof import('../StartStationOffer')>();
});

function StartStationControl(
  props: Parameters<typeof useStartStationChoice>[0] & {
    onOpen: (trigger: HTMLElement) => void;
    onSetup?: () => void;
    onUse?: () => void;
  },
) {
  return (
    <StationChoiceTrigger
      {...useStartStationChoice(props)}
      onOpen={props.onOpen}
      onSetup={props.onSetup}
      onUse={props.onUse}
    />
  );
}

/**
 * What the server answered this caller, in the SDK query shapes the hook
 * reads. A refused `GET /api/environments/peers` (`access:manage`) is an
 * error result, exactly as react-query reports a 403.
 */
const reads = vi.hoisted(() => ({
  ssh: { isSuccess: true, isError: false, data: [] as unknown[] },
  peers: { isSuccess: true, isError: false, data: [] as unknown[] },
}));
const device = vi.hoisted(() => ({
  current: { hostName: 'kontour' } as {
    hostName: string;
    stationName?: string;
  },
}));
const previews = vi.hoisted(() => new Set<string>());
const observation = vi.hoisted(() => ({ dataUpdatedAt: 0, isFetching: false }));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => previews,
}));
const retries = vi.hoisted(() => ({ ssh: vi.fn(), peers: vi.fn() }));

const OPERATOR: AuthorityObservationGrant = { kind: 'operator' };
const READ_ONLY_DEVICE: AuthorityObservationGrant = {
  kind: 'device',
  deviceId: 'phone-1',
  grantedScopes: ['orchestration:read', 'access:manage'],
};
/**
 * The caller's authority observation read: answered with a grant, still
 * pending, failed (a 5xx), or missing on an older Station (a 404). The SDK
 * rejects both failures with an Error that keeps the HTTP status.
 */
const caller = vi.hoisted(() => ({
  grant: { kind: 'operator' } as AuthorityObservationGrant,
  read: 'answered' as 'answered' | 'pending' | 'failed' | 'older-host',
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: () => {
    if (caller.read === 'pending') return new Promise(() => {});
    if (caller.read !== 'answered') {
      const status = caller.read === 'older-host' ? 404 : 503;
      return Promise.reject(
        Object.assign(
          new Error(
            `This Station refused the authority observation (HTTP ${status}).`,
          ),
          { status },
        ),
      );
    }
    return Promise.resolve({
      schemaVersion: 'station.authority-observation/v1',
      environmentId: 'env-kontour',
      principal: { kind: 'human', id: 'brian' },
      grant: caller.grant,
    });
  },
}));

/**
 * Renders under a QueryClient. An answered grant is in place before the
 * first render, as after its read; other reads go through the mock above.
 */
function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (caller.read === 'answered')
    client.setQueryData(
      ['execution-station-authority', 'http://station.test', 'authority-1'],
      {
        schemaVersion: 'station.authority-observation/v1',
        environmentId: 'env-kontour',
        principal: { kind: 'human', id: 'brian' },
        grant: caller.grant,
      },
    );
  return renderView(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'authority-1',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => device.current,
}));
/** Each peer-list read's options, to see who keeps readiness current. */
const peerQueryConfigs: Array<Record<string, unknown> | undefined> = [];
vi.mock('@kontourai/station-sdk', () => ({
  useSshEnvironmentsQuery: () => ({ ...reads.ssh, refetch: retries.ssh }),
  usePeerCredentialsQuery: (config?: Record<string, unknown>) => {
    peerQueryConfigs.push(config);
    return { ...reads.peers, ...observation, refetch: retries.peers };
  },
  // Station config behind the No project folder hint (#4389): nothing saved.
  useConfigQuery: () => ({
    data: undefined,
    error: null,
    dataUpdatedAt: 0,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

const PAIRED = {
  environmentId: 'env-attic-media',
  apiBase: 'https://attic-media.example.ts.net',
  label: 'attic-media',
  scope: 'orchestration:read orchestration:operate',
};
const sshEnvironment = (verifiedProjectPath: string | null, id = 'ssh-1') => ({
  profile: {
    id,
    name: 'build-box',
    environmentId: 'env-build-box',
    verifiedProjectPath,
  },
  state: { phase: 'idle' },
});

beforeEach(() => {
  previews.clear();
  device.current = { hostName: 'kontour' };
  observation.dataUpdatedAt = Date.now();
  observation.isFetching = false;
  retries.ssh.mockClear();
  retries.peers.mockClear();
  window.localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
  reads.ssh = { isSuccess: true, isError: false, data: [] };
  reads.peers = { isSuccess: true, isError: false, data: [] };
  caller.grant = OPERATOR;
  caller.read = 'answered';
});
afterEach(cleanup);

describe('StartStationControl', () => {
  test('only a paired offer loads its action and keeps local setup available while waiting', async () => {
    const onSetup = vi.fn();
    const onUse = vi.fn();
    const actions = { onSetup, onUse, onOpen: vi.fn() };
    const peer = {
      ...PAIRED,
      readiness: { status: 'online', checkedAt: Date.now() },
    };
    reads.peers.data = [peer];
    render(<StartStationControl canChoose {...actions} />);
    expect(
      screen.getByRole('button', { name: /Runs on kontour/ }),
    ).toBeTruthy();
    expect(offerImport.requested).not.toHaveBeenCalled();
    cleanup();
    render(<StartStationControl canChoose offerConnected {...actions} />);
    const name = 'Use attic-media';
    try {
      await waitFor(() => expect(offerImport.requested).toHaveBeenCalledOnce());
      expect(screen.getByText(name).closest('[aria-busy="true"]')).toBeTruthy();
      expect(screen.queryByRole('button', { name })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Choose an engine' }));
      expect(onSetup).toHaveBeenCalledOnce();
      expect(onUse).not.toHaveBeenCalled();
    } finally {
      offerImport.release();
    }
    retries.peers.mockResolvedValueOnce({ isSuccess: true, data: [peer] });
    const button = await screen.findByRole('button', { name });
    fireEvent.click(button);
    await waitFor(() =>
      expect(onUse).toHaveBeenCalledWith(
        expect.objectContaining({ id: peer.environmentId }),
        button,
      ),
    );
  });

  test('with another Station to run on, it names where the work runs and opens the Station choice, not a task launcher', () => {
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    const onOpen = vi.fn();
    render(<StartStationControl canChoose onOpen={onOpen} />);
    const trigger = screen.getByRole('button', {
      name: 'Runs on kontour. Choose where this work runs',
    });
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.querySelector('.choice-caret')).not.toBeNull();
    fireEvent.click(trigger);
    expect(onOpen).toHaveBeenCalledWith(trigger);
    // The control owns no dialog of its own: the old trigger mounted the
    // "Run on a Station" task launcher here.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('with one Station, Fleet adds no Runs on choice', () => {
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(
      screen.queryByRole('button', { name: /Runs on kontour/ }),
    ).toBeNull();
  });

  test('a paired Station makes Runs on a choice that offers Manage fleet', () => {
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    const open = vi.fn();
    render(<StartStationControl canChoose onOpen={open} />);
    fireEvent.click(screen.getByRole('button', { name: /Runs on kontour/ }));
    expect(open).toHaveBeenCalledOnce();
  });

  test('after a rename it names the Station by its new name', () => {
    device.current = { hostName: 'kontour', stationName: 'Studio Mac' };
    render(<StartStationControl canChoose onOpen={() => {}} />);
    expect(screen.getByText('Runs on Studio Mac')).toBeTruthy();
    expect(screen.queryByText(/kontour/)).toBeNull();
  });

  test('a refused paired-Station read keeps the chooser reachable for recovery', () => {
    // A scoped phone: `GET /api/environments/peers` is `access:manage`.
    reads.peers = { isSuccess: false, isError: true, data: undefined as never };
    const onOpen = vi.fn();
    const { container } = render(
      <StartStationControl canChoose onOpen={onOpen} />,
    );
    expect(screen.getByText('Runs on kontour')).toBeTruthy();
    const trigger = screen.getByRole('button', { name: /^Runs on kontour\./ });
    expect(container.querySelector('.choice-caret')).toBeTruthy();
    fireEvent.click(trigger);
    expect(onOpen).toHaveBeenCalledWith(trigger);
  });

  test('an SSH environment the task launcher would refuse (unverified) is not a choice', () => {
    reads.ssh = {
      isSuccess: true,
      isError: false,
      data: [sshEnvironment(null)],
    };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    reads.ssh = {
      isSuccess: true,
      isError: false,
      data: [sshEnvironment('/srv/project')],
    };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: /^Runs on kontour\./ }),
    ).toBeTruthy();
  });

  test('two folders sharing an SSH Station id are not offered as distinct destinations', () => {
    reads.ssh = {
      isSuccess: true,
      isError: false,
      data: [
        sshEnvironment('/srv/project'),
        sshEnvironment('/srv/other', 'ssh-2'),
      ],
    };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('offers nothing before the Station reads answer, or without an Agent to apply it to', () => {
    // A usable SSH Station is already known, but the paired read has not
    // answered: no partial list is offered.
    reads.ssh = {
      isSuccess: true,
      isError: false,
      data: [sshEnvironment('/srv/project')],
    };
    reads.peers = {
      isSuccess: false,
      isError: false,
      data: undefined as never,
    };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    render(<StartStationControl canChoose={false} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Runs on kontour')).toBeTruthy();
  });

  test('a caller that may list Stations but not start tasks on them sees plain text', () => {
    // Reading the lists is `orchestration:read`/`access:manage`; starting
    // the task on another Station is `orchestration:operate`.
    caller.grant = READ_ONLY_DEVICE;
    reads.ssh = {
      isSuccess: true,
      isError: false,
      data: [sshEnvironment('/srv/project')],
    };
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    const { container } = render(
      <StartStationControl canChoose onOpen={vi.fn()} />,
    );
    expect(screen.getByText('Runs on kontour')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('.choice-caret')).toBeNull();
    cleanup();
    caller.grant = {
      ...READ_ONLY_DEVICE,
      grantedScopes: ['orchestration:read', 'orchestration:operate'],
    };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: /^Runs on kontour\./ }),
    ).toBeTruthy();
  });

  test('inside a Project, an SSH Station is not offered (the launcher refuses it there)', () => {
    reads.ssh = {
      isSuccess: true,
      isError: false,
      data: [sshEnvironment('/srv/project')],
    };
    const { container } = render(
      <StartStationControl canChoose projectSelected onOpen={vi.fn()} />,
    );
    expect(screen.getByText('Runs on kontour')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('.choice-caret')).toBeNull();
    cleanup();
    render(
      <StartStationControl
        canChoose
        projectSelected={false}
        onOpen={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /^Runs on kontour\./ }),
    ).toBeTruthy();
  });

  test('a paired Station whose credential cannot operate there is not offered', () => {
    reads.peers = {
      isSuccess: true,
      isError: false,
      data: [{ ...PAIRED, scope: 'orchestration:read' }],
    };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: /^Runs on kontour\./ }),
    ).toBeTruthy();
  });

  test.each([
    ['orchestration:operate-x', false],
    ['orchestration:read orchestration:operate-x', false],
    ['orchestration:operate some:future-token', true],
  ] as const)(
    'a paired Station credential scoped %j is offered: %s (whole tokens only)',
    (scope, offered) => {
      reads.peers = {
        isSuccess: true,
        isError: false,
        data: [{ ...PAIRED, scope }],
      };
      render(<StartStationControl canChoose onOpen={vi.fn()} />);
      expect(Boolean(screen.queryByRole('button'))).toBe(offered);
    },
  );

  test('offers nothing while the caller\u2019s authority is still being read', () => {
    caller.read = 'pending';
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    expect(screen.getByText('Runs on kontour')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test.each(['failed', 'older-host'] as const)(
    'an authority read that %s still offers the listed Stations; the launcher and server enforce',
    async (read) => {
      caller.read = read;
      reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
      render(<StartStationControl canChoose onOpen={vi.fn()} />);
      expect(
        await screen.findByRole('button', { name: /^Runs on kontour\./ }),
      ).toBeTruthy();
    },
  );

  test('a remembered Station keeps its name when it is not offered to this caller', () => {
    caller.grant = READ_ONLY_DEVICE;
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    render(
      <StartStationControl
        canChoose
        environmentId="env-attic-media"
        onOpen={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /^Runs on attic-media\./ }),
    ).toBeTruthy();
  });

  test('names the chosen or Project-default Station', () => {
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    render(
      <StartStationControl
        canChoose
        environmentId="env-attic-media"
        onOpen={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /^Runs on attic-media\./ }),
    ).toBeTruthy();
    cleanup();
    render(
      <StartStationControl
        canChoose
        defaultEnvironment={{
          kind: 'saved',
          id: environmentId('env-attic-media'),
        }}
        onOpen={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: /^Runs on attic-media\./ }),
    ).toBeTruthy();
  });
});

test('the Station choice marks where the work runs now and reports the chosen Station', () => {
  const onChoose = vi.fn();
  render(
    <StartStationMenu
      anchor={null}
      layer="dialog"
      stations={[
        { id: 'current', name: 'kontour', kind: 'current' },
        { id: 'env-attic-media', name: 'attic-media', kind: 'paired' },
      ]}
      selectedId="current"
      stationsUnavailable={false}
      onChoose={onChoose}
      onClose={vi.fn()}
    />,
  );
  expect(
    screen.getByRole('dialog', { name: 'Where this work runs' }),
  ).toBeTruthy();
  const here = screen.getByRole('button', { name: /kontour/ });
  const there = screen.getByRole('button', { name: /attic-media/ });
  expect(here.getAttribute('aria-current')).toBe('true');
  expect(there.getAttribute('aria-current')).toBeNull();
  fireEvent.click(there);
  expect(onChoose).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'env-attic-media' }),
  );
});

describe('the start menus wire the Station choice to the start', () => {
  function renderMenus(
    environment?: string,
    unavailable = false,
    peers: unknown[] = [PAIRED],
  ) {
    reads.peers = unavailable
      ? { isSuccess: false, isError: true, data: [] }
      : { isSuccess: true, isError: false, data: peers };
    const agent = { slug: 'reviewer', name: 'Reviewer' };
    const start = {
      modelChoiceFor: () =>
        environment
          ? { environmentId: environment, providerOptions: {} }
          : undefined,
      setExecutionEnvironment: vi.fn(),
    };
    const setMenu = vi.fn();
    const trigger = document.createElement('button');
    render(
      <StartPickerMenus
        menu={{ kind: 'station', trigger, agentSlug: 'reviewer' }}
        setMenu={setMenu}
        layer="dialog"
        selection={
          {
            viewModel: { scopedAgents: [agent], selectedProject: undefined },
          } as never
        }
        start={start as never}
        context="station"
        search=""
        onSearch={vi.fn()}
        onFeedbackClear={vi.fn()}
        onSetup={vi.fn()}
        onRepair={vi.fn()}
        enablePending={false}
        onChooseProject={vi.fn()}
        icons={new Map()}
        accents={new Map()}
      />,
    );
    return { agent, start, setMenu, trigger };
  }

  test('a failed SSH read withholds paired choices until their route can be verified', () => {
    reads.ssh = { isSuccess: false, isError: true, data: [] };
    renderMenus();
    expect(screen.queryByRole('button', { name: /attic-media/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retries.ssh).toHaveBeenCalledOnce();
    expect(retries.peers).toHaveBeenCalledOnce();
  });

  test('failed Station discovery states the access/version remedy and retries the owning reads', () => {
    renderMenus(undefined, true);
    expect(screen.getByText('Couldn’t list other Stations')).toBeTruthy();
    expect(
      screen.getByText(
        'Check this device’s access and the host Station’s version.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retries.ssh).toHaveBeenCalledOnce();
    expect(retries.peers).toHaveBeenCalledOnce();
  });

  test('choosing another Station closes the menu without opening the model list', () => {
    const { agent, start, setMenu } = renderMenus();
    fireEvent.click(screen.getByRole('button', { name: /attic-media/ }));
    expect(start.setExecutionEnvironment).toHaveBeenCalledWith(
      agent,
      'env-attic-media',
    );
    expect(setMenu).toHaveBeenCalledExactlyOnceWith(null);
  });

  test('re-choosing where it already runs changes nothing and closes', () => {
    const { start, setMenu } = renderMenus('env-attic-media');
    fireEvent.click(screen.getByRole('button', { name: /attic-media/ }));
    expect(start.setExecutionEnvironment).not.toHaveBeenCalled();
    expect(setMenu).toHaveBeenCalledWith(null);
  });

  test('choosing This Station back sets it and closes', () => {
    const { agent, start, setMenu } = renderMenus('env-attic-media');
    fireEvent.click(screen.getByRole('button', { name: /kontour/ }));
    expect(start.setExecutionEnvironment).toHaveBeenCalledWith(
      agent,
      'current',
    );
    expect(setMenu).toHaveBeenCalledWith(null);
  });

  test('the open Station list re-reads readiness on a cadence; the closed control does not poll', () => {
    peerQueryConfigs.length = 0;
    reads.peers = { isSuccess: true, isError: false, data: [PAIRED] };
    render(<StartStationControl canChoose onOpen={vi.fn()} />);
    const requestScope = {
      apiBase: 'http://station.test',
      authorityKey: 'authority-1',
    };
    expect(peerQueryConfigs.at(-1)?.requestScope).toMatchObject(requestScope);
    expect(peerQueryConfigs.at(-1)?.refetchInterval).toBeUndefined();
    cleanup();
    peerQueryConfigs.length = 0;
    renderMenus();
    expect(peerQueryConfigs.at(-1)).toMatchObject({
      requestScope,
      refetchOnMount: 'always',
      refetchInterval: STATION_READINESS_WATCH_MS,
    });
  });

  test('a recovering paired Station stays listed but greyed with its reason, and choosing it does nothing', () => {
    const { start, setMenu } = renderMenus(undefined, false, [
      { ...PAIRED, readiness: { status: 'recovering', checkedAt: 1 } },
    ]);
    const row = screen.getByRole('button', { name: /attic-media/ });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(within(row).getByText('Recovering')).toBeTruthy();
    const reason = screen.getByText('server down or restarting');
    expect(row.getAttribute('aria-describedby')).toBe(reason.id);
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(start.setExecutionEnvironment).not.toHaveBeenCalled();
    expect(setMenu).not.toHaveBeenCalled();
    // This Station is still a choice beside it.
    expect(
      (screen.getByRole('button', { name: /kontour/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test('an expired cached success is not Online while the open list refreshes', () => {
    observation.dataUpdatedAt -= 3 * STATION_READINESS_WATCH_MS;
    observation.isFetching = true;
    renderMenus(undefined, false, [
      { ...PAIRED, readiness: { status: 'online', checkedAt: 1 } },
    ]);
    const row = screen.getByRole('button', { name: /attic-media/ });
    expect(within(row).getByText('Checking…')).toBeTruthy();
    expect(within(row).queryByText('Online')).toBeNull();
  });

  test('an identity change blocks input and explains what answered', () => {
    renderMenus(undefined, false, [
      {
        ...PAIRED,
        readiness: {
          status: 'unconfirmed',
          reason: 'identity-mismatch',
          checkedAt: 1,
        },
      },
    ]);
    const row = screen.getByRole('button', { name: /attic-media/ });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(within(row).getByText('Identity changed')).toBeTruthy();
    expect(
      within(row).getByText('a different Station answers at this address'),
    ).toBeTruthy();
  });

  test('only a verified peer says Online, while a peer without a reading stays selectable', () => {
    renderMenus(undefined, false, [
      { ...PAIRED, readiness: { status: 'online', checkedAt: Date.now() } },
      { ...PAIRED, environmentId: 'env-old', label: 'old-host' },
    ]);
    const online = screen.getByRole('button', { name: /attic-media/ });
    const unknown = screen.getByRole('button', { name: /old-host/ });
    expect(within(online).getByText('Online')).toBeTruthy();
    expect(within(unknown).queryByText('Online')).toBeNull();
    expect(within(unknown).getByText('Not checked')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage fleet' })).toBeNull();
    for (const name of [/attic-media/, /old-host/])
      expect(
        (screen.getByRole('button', { name }) as HTMLButtonElement).disabled,
      ).toBe(false);
  });

  test('an unreachable paired Station that is the current choice stays listed with its reason', () => {
    const { setMenu } = renderMenus('env-attic-media', false, [
      { ...PAIRED, readiness: { status: 'unreachable', checkedAt: 1 } },
    ]);
    const row = screen.getByRole('button', { name: /attic-media/ });
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(screen.getByText('Unreachable')).toBeTruthy();
    // Re-choosing the current choice only closes, as before.
    fireEvent.click(row);
    expect(setMenu).toHaveBeenCalledWith(null);
  });

  test.each([
    { phase: 'error', reason: 'timeout', action: 'Retry' },
    { phase: 'disconnected', reason: 'stopped' },
    { phase: 'disconnected', reason: 'transport-error' },
    { phase: 'disconnected', reason: 'remote-closed' },
    { phase: 'idle' },
  ])(
    'a verified SSH Station explains automatic reconnect after $phase ($reason)',
    (state) => {
      reads.ssh = {
        isSuccess: true,
        isError: false,
        data: [{ ...sshEnvironment('/srv/project'), state }],
      };
      const { start, agent } = renderMenus(undefined, false, []);
      const row = screen.getByRole('button', { name: /build-box/ });
      expect(row.hasAttribute('disabled')).toBe(false);
      expect(within(row).getByText('SSH')).toBeTruthy();
      const notice = within(row).getByText(
        'Disconnected · reconnects when used',
      );
      expect(notice.id).toBeTruthy();
      expect(row.getAttribute('aria-describedby')).toBe(notice.id);
      fireEvent.click(row);
      expect(start.setExecutionEnvironment).toHaveBeenCalledExactlyOnceWith(
        agent,
        'env-build-box',
      );
    },
  );
});
