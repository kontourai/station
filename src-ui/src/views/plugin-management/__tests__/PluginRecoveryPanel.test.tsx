/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  // Named so a missing review load fails on a readable assertion.
  refetch: vi.fn().mockName('recovery review loader'),
  recover: vi.fn(),
  confirm: vi.fn(),
  confirmError: null as Error | null,
  approve: vi.fn(),
  hostApproval: vi.fn().mockName('trusted host approval'),
  invalidate: vi.fn(),
  rows: vi.fn(),
  data: undefined as any,
}));
vi.mock('@kontourai/station-sdk', () => ({
  usePluginRecoveryPreviewQuery: () => ({
    data: state.data,
    refetch: state.refetch,
    isFetching: false,
  }),
  useConfirmInterruptedPluginChangeMutation: () => ({
    mutate: state.confirm,
    reset: vi.fn(),
    isPending: false,
    error: state.confirmError,
  }),
  usePluginRecoveryMutation: () => ({
    mutateAsync: state.recover,
    isPending: false,
  }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: state.invalidate,
    getQueriesData: () => [[['plugins'], state.rows()]],
  }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ deviceClass: 'host', hostName: 'desk' }),
}));
vi.mock('../../../core/PermissionManager', () => ({
  usePermissions: () => ({
    requestInstallConsent: state.approve,
    requestConsent: state.hostApproval,
  }),
}));

import { describePermission } from '../../../core/permission-vocabulary';
import {
  ACTIVATION_POLL_CEILING_MS,
  ACTIVATION_POLL_INTERVAL_MS,
  PluginRecoveryPanel,
  STATUS_POLL_INTERVAL_MS,
} from '../PluginRecoveryPanel';

const plugin = {
  name: 'fixture',
  displayName: 'Fixture',
  version: '1.0.0',
  hasBundle: false,
  installationReadiness: {
    state: 'pending' as const,
    recovery: 'review' as const,
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  state.confirmError = null;
  state.rows.mockReturnValue([
    { name: 'fixture', installationReadiness: { state: 'ready' } },
  ]);
  state.data = {
    recoveryRevision: 'review-1',
    contentDigest: 'digest-1',
    grantRevision: 'grant-1',
    permissions: {
      required: ['agents.invoke'],
      pendingConsent: [{ permission: 'agents.invoke', tier: 'active' }],
    },
    dependencies: [
      {
        id: 'child',
        consent: {
          contentDigest: 'child-digest',
          grantRevision: 'child-grant',
          permissions: [],
          dependencies: [],
        },
      },
    ],
  };
  state.refetch.mockResolvedValue({ data: state.data });
  state.approve.mockResolvedValue(true);
  // The shape the recover route sends when activation is stopped again.
  state.recover.mockResolvedValue({
    success: false,
    configurationActivation: {
      status: 'pending',
      recovery: 'required',
      deadlineMs: 10_000,
    },
  });
  state.hostApproval.mockResolvedValue(true);
});
afterEach(cleanup);

/** Each test starts from the review the panel loads by itself. */
async function reviewLoaded() {
  await waitFor(() => expect(state.refetch).toHaveBeenCalledOnce(), {
    timeout: 1000,
  });
}

test('a change Station did not finish offers to finish removing or install again, and says nothing is running', async () => {
  state.recover.mockResolvedValue({
    success: true,
    plugin: { name: 'fixture', version: '1.0.0' },
    permissions: { autoGranted: [], pendingConsent: [], dependencies: [] },
  });
  const onRemove = vi.fn();
  const onOutcome = vi.fn();
  render(
    <PluginRecoveryPanel
      plugin={{
        ...plugin,
        installationReadiness: { state: 'unavailable' },
        changeInterrupted: true,
      }}
      onRemove={onRemove}
      onOutcome={onOutcome}
    />,
  );
  await reviewLoaded();
  expect(screen.getByText('Didn’t finish')).toBeTruthy();
  expect(
    screen.getByText(
      'Station stopped while removing or updating this plugin, so it is off.',
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      'Install it again from the code and data Station kept, or finish removing it.',
    ),
  ).toBeTruthy();
  // The two ways out lead, and reading the list again comes last.
  await screen.findByRole('button', { name: 'Install again' });
  expect(
    screen
      .getAllByRole('button')
      .map((button) => button.textContent)
      .slice(-4),
  ).toEqual(['Install again', 'Finish removing', 'Details']);
  // The facts are folded, and name a permission by what it allows.
  expect(screen.queryByText(/^Permissions:/)).toBeNull();
  expect(
    screen.queryByRole('region', { name: 'Source verification' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  const permissions = screen.getByText(/^Permissions:/).textContent;
  expect(permissions).toContain(describePermission('agents.invoke'));
  expect(permissions).not.toContain('agents.invoke');
  expect(screen.getByText('Dependencies: child')).toBeTruthy();
  expect(
    screen.getByRole('region', { name: 'Source verification' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Finish removing' }));
  expect(onRemove).toHaveBeenCalledWith('fixture');
  expect(state.recover).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Install again' }));
  await waitFor(() =>
    expect(onOutcome).toHaveBeenCalledWith({
      type: 'success',
      text: 'Fixture was installed again and is active.',
    }),
  );
  expect(state.approve.mock.calls[0]!.at(-1)).toEqual({ action: 'reinstall' });
});

test('a change Station cannot prove was abandoned offers nothing until a person confirms it', async () => {
  const unconfirmed = {
    ...plugin,
    installationReadiness: { state: 'unavailable' as const },
    changeUnconfirmed: 'change-1',
    dataFolder: '/data/station',
  };
  const view = render(
    <PluginRecoveryPanel plugin={unconfirmed} onRemove={vi.fn()} />,
  );
  expect(
    screen.getByText(
      'Station can’t tell whether another Station is still working on this plugin.',
    ),
  ).toBeTruthy();
  for (const name of ['Finish removing', 'Remove plugin', 'Install again'])
    expect(screen.queryByRole('button', { name })).toBeNull();
  expect(state.refetch).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm no other Station…' }),
  );
  // It says which Station is meant, and not being sure decides nothing.
  const question = within(
    await screen.findByRole('dialog', {
      name: 'Is Station open on another computer with this same data folder?',
    }),
  );
  expect(question.getByText('/data/station')).toBeTruthy();
  fireEvent.click(question.getByRole('button', { name: 'I’m not sure' }));
  expect(question.getByText(/on a shared drive/)).toBeTruthy();
  // Opening the question decides nothing.
  expect(state.confirm).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'No, only here' }));
  expect(state.confirm).toHaveBeenCalledOnce();
  expect(state.confirm.mock.calls[0]![0]).toEqual({
    name: 'fixture',
    change: 'change-1',
  });
  // As the real SDK call throws the server's answer.
  const { confirmInterruptedPluginChange } = await import(
    '@kontourai/station-sdk/client'
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            error:
              'Process 4321 is still running and may be working on this plugin. Close that Station, then try again.',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  );
  state.confirmError = await confirmInterruptedPluginChange(
    'http://station.test',
    'fixture',
    'change-1',
  ).then(
    () => null,
    (error: Error) => error,
  );
  vi.unstubAllGlobals();
  view.rerender(
    <PluginRecoveryPanel plugin={unconfirmed} onRemove={vi.fn()} />,
  );
  expect(await screen.findByText(/Process 4321 is still running/)).toBeTruthy();
  view.rerender(
    <PluginRecoveryPanel
      plugin={{
        ...unconfirmed,
        changeUnconfirmed: undefined,
        changeInterrupted: true,
      }}
      onRemove={vi.fn()}
    />,
  );
  expect(
    await screen.findByRole('button', { name: 'Finish removing' }),
  ).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: 'Install again' }),
  ).toBeTruthy();
});

test('a recovery that activates the plugin asks for the trusted approval it still owes, once, and reports where the panel cannot', async () => {
  state.recover.mockResolvedValue({
    success: true,
    plugin: { name: 'fixture', version: '1.0.0' },
    permissions: {
      autoGranted: [],
      pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
      dependencies: [],
    },
  });
  const onOutcome = vi.fn();
  render(
    <PluginRecoveryPanel
      plugin={plugin}
      onRemove={vi.fn()}
      onOutcome={onOutcome}
    />,
  );
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() => expect(onOutcome).toHaveBeenCalledOnce());
  expect(state.hostApproval).toHaveBeenCalledOnce();
  expect(state.hostApproval).toHaveBeenCalledWith('fixture', 'Fixture', [
    { permission: 'plugin.server', tier: 'trusted' },
  ]);
  expect(onOutcome).toHaveBeenCalledWith({
    type: 'success',
    text: 'Fixture was recovered and is active.',
  });
});

test('does not call the plugin active while the list says it is not', async () => {
  state.recover.mockResolvedValue({ success: true });
  state.rows.mockReturnValue([
    { name: 'fixture', installationReadiness: { state: 'unavailable' } },
  ]);
  const onOutcome = vi.fn();
  render(
    <PluginRecoveryPanel
      plugin={plugin}
      onRemove={vi.fn()}
      onOutcome={onOutcome}
    />,
  );
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() =>
    expect(onOutcome).toHaveBeenCalledWith({
      type: 'success',
      text: 'Fixture was recovered. This page shows when it is active.',
    }),
  );
});

test('says the plugin is active only after the list was read again, and once', async () => {
  state.recover.mockResolvedValue({ success: true });
  let refreshed!: () => void;
  state.invalidate.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      refreshed = resolve;
    }),
  );
  const onOutcome = vi.fn();
  render(
    <PluginRecoveryPanel
      plugin={plugin}
      onRemove={vi.fn()}
      onOutcome={onOutcome}
    />,
  );
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() => expect(state.invalidate).toHaveBeenCalledOnce());
  // The row beside it still reads "Needs recovery".
  expect(onOutcome).not.toHaveBeenCalled();
  expect(screen.queryByText(/is active/)).toBeNull();

  await act(async () => refreshed());
  expect(onOutcome).toHaveBeenCalledOnce();
  expect(screen.queryByText(/is active/)).toBeNull();
});

test('a declined trusted approval after recovery says the plugin still needs it', async () => {
  state.recover.mockResolvedValue({
    success: true,
    permissions: {
      autoGranted: [],
      pendingConsent: [{ permission: 'plugin.server', tier: 'trusted' }],
    },
  });
  state.hostApproval.mockResolvedValue(false);
  const onOutcome = vi.fn();
  render(
    <PluginRecoveryPanel
      plugin={plugin}
      onRemove={vi.fn()}
      onOutcome={onOutcome}
    />,
  );
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() =>
    expect(onOutcome).toHaveBeenCalledWith({
      type: 'error',
      text: 'Fixture is active, but its server features stay off until you approve its trusted permissions. Review its request in Apps › Library.',
    }),
  );
});

test('a recovery stopped again says the host was busy and how to get out', async () => {
  render(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  expect((await screen.findByRole('status')).textContent).toBe(
    'Recovery was saved, but the plugin is still not active: its activation did not finish within 10 seconds. Trying again may work; Remove plugin is the way out.',
  );
  expect(state.hostApproval).not.toHaveBeenCalled();
});
test('loads a fresh review with the row, requires explicit consent, passes exact revisions, and keeps a saved-but-inactive recovery honest', async () => {
  render(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
  expect(screen.queryByRole('button', { name: 'Recover plugin' })).toBeNull();
  // Nothing resumes the activation, so the review is offered without a click.
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() => expect(state.recover).toHaveBeenCalledOnce());
  expect(state.approve).toHaveBeenCalledOnce();
  expect(state.recover).toHaveBeenCalledWith({
    name: 'fixture',
    recoveryRevision: 'review-1',
    consent: {
      contentDigest: 'digest-1',
      grantRevision: 'grant-1',
      permissions: ['agents.invoke'],
      dependencies: ['child'],
      dependencyApprovals: [
        { id: 'child', ...state.data.dependencies[0].consent },
      ],
    },
  });
  expect((await screen.findByRole('status')).textContent).toContain(
    'still not active',
  );
  expect(screen.queryByRole('button', { name: 'Recover plugin' })).toBeNull();
});
// #2708 A-2: a recovery refused by the route's validation (POST
// /:name/recover), as the REAL `recoverPlugin` throws it: the notice shows the
// server's reason, not "Validation failed: consent …".
test('a refused recovery shows the server reason, not the field key', async () => {
  const { recoverPlugin } = await import('@kontourai/station-sdk/client');
  const previous = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: false,
        error: 'Validation failed',
        details: {
          formErrors: [],
          fieldErrors: { recoveryRevision: ['Required'] },
        },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  state.recover.mockImplementationOnce(
    ({ name, ...input }: { name: string } & Record<string, unknown>) =>
      recoverPlugin('http://station.test', name, input as never),
  );
  try {
    render(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
    await reviewLoaded();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Recover plugin' }),
    );
    expect((await screen.findByRole('status')).textContent).toBe('Required');
  } finally {
    globalThis.fetch = previous;
  }
});

test('names a dependency beside its permission and approves the original scope', async () => {
  state.data.dependencies[0].consent.permissions = ['tools.invoke'];
  render(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() => expect(state.recover).toHaveBeenCalledOnce());
  expect(state.approve).toHaveBeenCalledWith(
    'fixture',
    'Fixture',
    [
      { permission: 'agents.invoke', tier: 'active' },
      { permission: 'tools.invoke', tier: 'active', dependency: 'child' },
    ],
    { action: 'recover' },
  );
  expect(
    state.recover.mock.calls[0][0].consent.dependencyApprovals,
  ).toMatchObject([{ id: 'child', permissions: ['tools.invoke'] }]);
});

test('declining recovery keeps its review and button, without a write', async () => {
  state.approve.mockResolvedValue(false);
  render(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
  await reviewLoaded();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  );
  await waitFor(() => expect(state.approve).toHaveBeenCalledOnce());
  // The same button asks again, so the first answer has settled.
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Recover plugin' }));
  await waitFor(() => expect(state.approve).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: 'Review recovery' })).toBeNull();
  expect(state.refetch).toHaveBeenCalledOnce();
  expect(state.recover).not.toHaveBeenCalled();
});

test('#1521: the recovery review shows the recovery preview’s receipt, not the list row’s', async () => {
  const digest = (fill: string) => `sha256:${fill.repeat(64)}`;
  const receipt = (packageDigest: string, keyId: string) => ({
    version: 1 as const,
    policyScope: 'local',
    policyEpoch: 'epoch-1',
    policyFingerprint: digest('a'),
    registryKeyDigest: digest('b'),
    registryId: 'fixture',
    claimDigest: digest('c'),
    packageDigest,
    signer: { keyId, spkiFingerprint: digest('e') },
  });
  state.data = {
    ...state.data,
    registryTrust: {
      state: 'verified',
      revision: digest('1'),
      receipt: receipt(digest('2'), 'reviewed-key'),
    },
  };
  state.refetch.mockResolvedValue({ data: state.data });
  render(
    <PluginRecoveryPanel
      plugin={{
        ...plugin,
        registryTrust: {
          state: 'verified',
          revision: digest('8'),
          receipt: receipt(digest('9'), 'listed-key'),
        },
      }}
      onRemove={vi.fn()}
    />,
  );
  await reviewLoaded();
  const region = await screen.findByRole('region', {
    name: 'Source verification',
  });
  expect(region.textContent).toContain(digest('1'));
  expect(region.textContent).toContain(digest('2'));
  expect(region.textContent).toContain('reviewed-key');
  expect(region.textContent).not.toContain(digest('8'));
  expect(region.textContent).not.toContain('listed-key');
});

test('an install that left this row inactive explains itself above the recovery review', async () => {
  const text =
    'Fixture was installed, but its activation did not finish, so it is not active. Choose Recover plugin to activate it; trusted permissions are approved after that.';
  render(
    <PluginRecoveryPanel
      plugin={plugin}
      message={{ type: 'warning', text }}
      onRemove={vi.fn()}
    />,
  );
  await reviewLoaded();
  const status = screen.getByRole('status');
  expect(status.textContent).toBe(text);
  expect(status.className).toContain('plugins__message--warning');
  expect(screen.getByText('Needs recovery')).toBeTruthy();
  expect(
    await screen.findByRole('region', { name: 'Recovery review' }),
  ).toBeTruthy();
});

test('a plugin the server is still activating says Activating, loads no recovery review and offers no Recover', async () => {
  const activating = { ...plugin, activationInFlight: true as const };
  const view = render(
    <PluginRecoveryPanel plugin={activating} onRemove={vi.fn()} />,
  );
  expect(screen.getByText('Activating…')).toBeTruthy();
  expect(screen.queryByText('Needs recovery')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Review recovery' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Recover plugin' })).toBeNull();
  expect(state.refetch).not.toHaveBeenCalled();

  // Once the server reports the activation stopped, the row needs recovery
  // and its review is loaded.
  view.rerender(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
  expect(screen.getByText('Needs recovery')).toBeTruthy();
  await reviewLoaded();
});

test('an activating row is re-read often, says when it takes longer, and is then re-read seldom', () => {
  vi.useFakeTimers();
  try {
    render(
      <PluginRecoveryPanel
        plugin={{ ...plugin, activationInFlight: true }}
        onRemove={vi.fn()}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(ACTIVATION_POLL_CEILING_MS);
    });
    // Reads at 2s, 4s, ... 14s.
    expect(state.invalidate).toHaveBeenCalledTimes(7);
    expect(screen.getByText(/taking longer than usual/)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(STATUS_POLL_INTERVAL_MS * 3);
    });
    expect(state.invalidate).toHaveBeenCalledTimes(10);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['needs recovery', {}],
  ['did not finish', { changeInterrupted: true as const }],
  ['is unconfirmed', { changeUnconfirmed: 'change-1' }],
])(
  'a row that %s follows what another window or Station does, with no button for it',
  (_, over) => {
    vi.useFakeTimers();
    try {
      const view = render(
        <PluginRecoveryPanel
          plugin={{ ...plugin, ...over }}
          onRemove={vi.fn()}
        />,
      );
      expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(STATUS_POLL_INTERVAL_MS * 2);
      });
      expect(state.invalidate).toHaveBeenCalledTimes(2);
      view.unmount();
      act(() => {
        vi.advanceTimersByTime(STATUS_POLL_INTERVAL_MS * 2);
      });
      expect(state.invalidate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

test('a row that turns activating after its review loaded drops Recover, and a fresh review loads once the flag clears', async () => {
  const view = render(
    <PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />,
  );
  await reviewLoaded();
  expect(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  ).toBeTruthy();

  // An install or recover started elsewhere (the CLI, a second tab).
  view.rerender(
    <PluginRecoveryPanel
      plugin={{ ...plugin, activationInFlight: true }}
      onRemove={vi.fn()}
    />,
  );
  expect(screen.getByText('Activating…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Recover plugin' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Recovery review' })).toBeNull();
  expect(state.refetch).toHaveBeenCalledTimes(1);

  // Still needing recovery afterwards: the earlier review is not reused.
  view.rerender(<PluginRecoveryPanel plugin={plugin} onRemove={vi.fn()} />);
  await waitFor(() => expect(state.refetch).toHaveBeenCalledTimes(2));
  expect(
    await screen.findByRole('button', { name: 'Recover plugin' }),
  ).toBeTruthy();
});

test('an activating row stops re-reading when the view unmounts', () => {
  vi.useFakeTimers();
  try {
    const view = render(
      <PluginRecoveryPanel
        plugin={{ ...plugin, activationInFlight: true }}
        onRemove={vi.fn()}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(ACTIVATION_POLL_INTERVAL_MS);
    });
    expect(state.invalidate).toHaveBeenCalledTimes(1);
    view.unmount();
    act(() => {
      vi.advanceTimersByTime(ACTIVATION_POLL_CEILING_MS * 2);
    });
    expect(state.invalidate).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
