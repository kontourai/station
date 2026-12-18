/** @vitest-environment jsdom */

import type { WorkspacePaneInstanceId } from '@kontourai/station-contracts/workspace-pane';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const apiBase = 'http://station.example.test';
const mocks = vi.hoisted(() => ({
  fetchRecovery: vi.fn(),
  replace: vi.fn(),
  authorityKey: 'initial' as string | undefined,
  /** The cold-launch splash is on screen. */
  launchSplash: false,
  /** What asked the splash to stay, in order, with a release mark. */
  splashHolds: [] as string[],
}));

vi.mock('../../lib/startup-presentation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/startup-presentation')>()),
  initialStartupIsActive: () => mocks.launchSplash,
  retainInitialStartup: (message: string) => {
    mocks.splashHolds.push(message);
    return () => mocks.splashHolds.push(`released ${message}`);
  },
}));

vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => {
    const { apiBase, activeConnection } = stationConnect.useConnections();
    return { apiBase, connectionId: activeConnection?.id };
  },
  useHostRequestAuthorityScope: () => {
    const { apiBase } = stationConnect.useConnections();
    return mocks.authorityKey
      ? { apiBase, authorityKey: mocks.authorityKey }
      : undefined;
  },
}));

vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  authenticatedFetch: mocks.fetchRecovery,
}));

vi.mock('../../views/HomeView', () => ({
  HomeView: () => null,
  isBuiltinHomeSelected: () => true,
}));

vi.mock('../../components/chat-dock/ChatDock', () => ({
  ChatWorkspacePane: () => null,
}));

let ShellBootBoundary: typeof import('../ShellBootBoundary').ShellBootBoundary;
let admission: typeof import('../shellBootAdmission');
let reactQuery: typeof import('@tanstack/react-query');
let stationConnect: typeof import('@kontourai/station-connect');
beforeEach(async () => {
  // Each case starts a fresh document's module state.
  vi.resetModules();
  reactQuery = await import('@tanstack/react-query');
  stationConnect = await import('@kontourai/station-connect');
  admission = await import('../shellBootAdmission');
  ({ ShellBootBoundary } = await import('../ShellBootBoundary'));
  mocks.authorityKey = 'initial';
  mocks.launchSplash = false;
  mocks.splashHolds = [];
  mocks.fetchRecovery
    .mockReset()
    .mockImplementation(() => recoveryResponse(false));
  mocks.replace.mockReset();
  vi.stubGlobal('location', {
    ...window.location,
    pathname: '/',
    replace: mocks.replace,
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function recoveryResponse(bootRequested: boolean) {
  return Response.json({ bootRequested, canManage: false });
}

function AppProbe() {
  const [draft, setDraft] = useState('');
  return (
    <main>
      <input
        aria-label="Draft"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    </main>
  );
}

function BrokenPane(): never {
  throw new Error('Late pane failed');
}

function createConnections() {
  const store = new stationConnect.ConnectionStore();
  const station = store.add('Studio', apiBase);
  store.setActive(station.id);
  return store;
}

function renderShell(store = createConnections()) {
  const { QueryClient, QueryClientProvider } = reactQuery;
  const { ConnectionsProvider } = stationConnect;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const shell = (children: ReactNode = <AppProbe />) => (
    <ConnectionsProvider store={store} seedDefault={false}>
      <QueryClientProvider client={client}>
        <ShellBootBoundary pluginBootstrap={<span>Plugin discovery</span>}>
          {children}
        </ShellBootBoundary>
      </QueryClientProvider>
    </ConnectionsProvider>
  );
  const view = render(shell());
  return (children?: ReactNode) => view.rerender(shell(children));
}

test('a server boot request opens the standalone Safe mode view', async () => {
  mocks.fetchRecovery.mockImplementation(() => recoveryResponse(true));

  renderShell();

  await screen.findByRole('heading', { name: 'Safe mode' });
  expect(screen.getAllByRole('main')).toHaveLength(1);
  expect(screen.queryByRole('textbox', { name: 'Draft' })).toBeNull();
  expect(admission.shellAdmitsPluginBundles()).toBe(false);
});

test('a failed Chat module import opens Safe mode before plugin admission', async () => {
  vi.spyOn(
    await import('../builtinViewLoaders'),
    'loadBuiltinChat',
  ).mockRejectedValue(new Error('Chat chunk unavailable'));

  renderShell();

  await screen.findByRole('heading', { name: 'Safe mode' });
  expect(screen.getByText(/Inbox\/Chat couldn't load/)).toBeTruthy();
  expect(admission.shellAdmitsPluginBundles()).toBe(false);
});

test('explicit Safe mode prompts for sign-in when there is no request scope', async () => {
  mocks.authorityKey = undefined;
  vi.stubGlobal('location', { ...window.location, pathname: '/safe-mode' });

  renderShell();

  await screen.findByText('Sign in as the Station operator to manage plugins.');
  expect(mocks.fetchRecovery).not.toHaveBeenCalled();
});

test('a failed initial recovery read offers a retry before opening the App', async () => {
  mocks.fetchRecovery.mockResolvedValueOnce(
    new Response(null, { status: 503 }),
  );

  renderShell();

  expect(
    await screen.findByText('Unable to check Station recovery'),
  ).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Draft' })).toBeNull();
  expect(admission.shellAdmitsPluginBundles()).toBe(false);
  expect(screen.getByRole('button', { name: 'Manage stations' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByRole('textbox', { name: 'Draft' });
  expect(admission.shellAdmitsPluginBundles()).toBe(true);
});

test.each(['pending', 'failed'])(
  'can return to the previous Station while the selected Station’s recovery check is %s',
  async (state) => {
    const store = createConnections();
    const previous = store.add('Office', 'http://office.example.test');
    const { recordStationUse } = await import('../../lib/recentStations');
    recordStationUse(previous.id);
    let finishRecovery!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finishRecovery = resolve;
    });
    mocks.fetchRecovery.mockImplementation((url: string) =>
      url.startsWith(previous.url) ? recoveryResponse(false) : pending,
    );

    try {
      renderShell(store);
      await waitFor(() =>
        expect(mocks.fetchRecovery).toHaveBeenCalledWith(
          `${apiBase}/api/plugins/safe-mode`,
          expect.anything(),
        ),
      );
      if (state === 'failed') {
        finishRecovery(new Response(null, { status: 503 }));
        await screen.findByText('Unable to check Station recovery');
      }
      expect(screen.queryByRole('textbox', { name: 'Draft' })).toBeNull();
      expect(admission.shellAdmitsPluginBundles()).toBe(false);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Back to Office' }),
      );
      await screen.findByRole('textbox', { name: 'Draft' });
      expect(store.getActive()?.id).toBe(previous.id);
    } finally {
      finishRecovery(recoveryResponse(false));
    }
  },
);

test('at launch, the recovery check stays under the splash, then the App opens', async () => {
  mocks.launchSplash = true;
  let finishRecovery!: (response: Response) => void;
  mocks.fetchRecovery.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finishRecovery = resolve;
    }),
  );

  renderShell();
  await waitFor(() => expect(mocks.fetchRecovery).toHaveBeenCalledTimes(1));

  expect(mocks.splashHolds).toEqual(['Opening Studio…']);
  expect(screen.queryByText('Checking Station recovery…')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Manage stations' })).toBeNull();

  finishRecovery(recoveryResponse(false));

  await screen.findByRole('textbox', { name: 'Draft' });
  expect(mocks.splashHolds).toEqual([
    'Opening Studio…',
    'released Opening Studio…',
  ]);
});

test('the first scoped recovery read preserves the mounted App and its draft', async () => {
  mocks.authorityKey = undefined;
  let finishRecovery!: (response: Response) => void;
  const pendingRecovery = new Promise<Response>((resolve) => {
    finishRecovery = resolve;
  });
  mocks.fetchRecovery.mockReturnValueOnce(pendingRecovery);

  const rerender = renderShell();
  const draft = await screen.findByRole('textbox', { name: 'Draft' });
  fireEvent.change(draft, { target: { value: 'Still editing' } });
  expect(mocks.fetchRecovery).not.toHaveBeenCalled();
  expect(admission.shellAdmitsPluginBundles()).toBe(false);

  mocks.authorityKey = 'resolved';
  rerender();

  await waitFor(() => expect(mocks.fetchRecovery).toHaveBeenCalledTimes(1));
  expect(screen.getByDisplayValue('Still editing')).toBe(draft);
  expect(admission.shellAdmitsPluginBundles()).toBe(false);
  expect(screen.queryByText('Plugin discovery')).toBeNull();

  finishRecovery(recoveryResponse(false));

  await screen.findByText('Plugin discovery');
  expect(admission.shellAdmitsPluginBundles()).toBe(true);
  expect(screen.getByDisplayValue('Still editing')).toBe(draft);
});

test('a late recovery failure offers Retry without replacing the mounted App', async () => {
  mocks.authorityKey = undefined;
  const rerender = renderShell();
  const draft = await screen.findByRole('textbox', { name: 'Draft' });
  fireEvent.change(draft, { target: { value: 'Still editing' } });

  mocks.authorityKey = 'resolved';
  mocks.fetchRecovery.mockResolvedValueOnce(
    new Response(null, { status: 503 }),
  );
  rerender();

  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByDisplayValue('Still editing')).toBe(draft);
  expect(admission.shellAdmitsPluginBundles()).toBe(false);

  fireEvent.click(retry);
  await screen.findByText('Plugin discovery');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.getByDisplayValue('Still editing')).toBe(draft);
});

test('a credential refresh keeps the mounted App and plugin admission', async () => {
  const rerender = renderShell();
  const draft = await screen.findByRole('textbox', { name: 'Draft' });
  fireEvent.change(draft, { target: { value: 'Still editing' } });

  mocks.authorityKey = 'refreshed';
  mocks.fetchRecovery.mockResolvedValueOnce(
    new Response(null, { status: 503 }),
  );
  rerender();

  expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
  expect(admission.shellAdmitsPluginBundles()).toBe(true);
  await waitFor(() => expect(mocks.fetchRecovery).toHaveBeenCalledTimes(2));
  expect(screen.getByDisplayValue('Still editing')).toBe(draft);
});

test('entering Safe mode after plugin admission replaces the document', async () => {
  const rerender = renderShell();
  await screen.findByRole('textbox', { name: 'Draft' });
  expect(admission.shellAdmitsPluginBundles()).toBe(true);

  mocks.authorityKey = 'refreshed';
  mocks.fetchRecovery.mockImplementation(() => recoveryResponse(true));
  rerender();

  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/safe-mode'));
  expect(admission.shellAdmitsPluginBundles()).toBe(false);
  expect(screen.queryByRole('heading', { name: 'Safe mode' })).toBeNull();
});

test('renderer failure diagnostics have no authority over shell admission', async () => {
  const { reportRequiredSlotFailure } = await import(
    '../../workspace-panes/requiredSlotRecovery'
  );
  renderShell();
  const draft = await screen.findByRole('textbox', { name: 'Draft' });
  expect(admission.shellAdmitsPluginBundles()).toBe(true);

  reportRequiredSlotFailure('home');

  expect(mocks.replace).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
  expect(admission.shellAdmitsPluginBundles()).toBe(true);
});

test('a late recovery registration leaves render failures with the ordinary pane boundary', async () => {
  const { registerBuiltinRecovery, RequiredSlotRenderBoundary } = await import(
    '../RequiredSlotRenderRecovery'
  );
  const { WorkspacePaneFrame } = await import(
    '../../workspace-panes/WorkspacePaneFrame'
  );
  const rerender = renderShell();
  await screen.findByText('Plugin discovery');

  const registration = registerBuiltinRecovery('Home');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rerender(
    <WorkspacePaneFrame
      instanceId={'late-pane' as WorkspacePaneInstanceId}
      paneName="Late pane"
    >
      <RequiredSlotRenderBoundary registration={registration}>
        <BrokenPane />
      </RequiredSlotRenderBoundary>
    </WorkspacePaneFrame>,
  );
  await screen.findByRole('region', { name: 'Late pane unavailable' });
  expect(mocks.replace).not.toHaveBeenCalled();
  expect(admission.shellAdmitsPluginBundles()).toBe(true);
});
