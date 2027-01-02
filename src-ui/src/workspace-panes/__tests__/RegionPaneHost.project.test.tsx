/** @vitest-environment jsdom */

/**
 * #2047: a docked coding pane is the dock's PROJECT's. Driven through the
 * shipped path — `RegionShells` → `RegionPaneHost` → `DockShell` +
 * `RegionChromeBar` → `dock` `WorkspacePaneHost` → `RegionBuiltinPane` —
 * against the real region model, navigation and device stores, with Chat's
 * renderer stubbed (it would mount the whole chat stack) and the built-in
 * registry stubbed at its one seam (`getBuiltinWorkspacePaneRenderer`, so
 * the coding render graph stays out; what the stub prints is the INSTANCE
 * the host handed it, which is the fact under test).
 */

import { createWorkspaceCodingTerminalPaneInstance } from '@kontourai/station-contracts/workspace-coding-panels';
import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useEffect } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { RegionShells } from '../../app-shell/RegionShells';
import {
  consumeProjectShellRequest,
  requestProjectShell,
} from '../../components/coding-layout/terminalShellRequest';
import { KeyboardShortcutsProvider } from '../../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../../contexts/NavigationContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  RegionModelProvider,
  useRegionModel,
} from '../../contexts/RegionModelContext';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import {
  readBrowserPreviewPaneState,
  writeBrowserPreviewPaneState,
} from '../browserPreviewPaneStateStorage';
import { writeFilePreviewPaneState } from '../filePreviewPaneStateStorage';
import { setPageChat, setTerminalProject } from '../page-chat';
import { TerminalStays } from '../TerminalStays';
import {
  REGION_HOST_WARM_TIMEOUT_MS,
  warmRegionHostImports,
} from './warmRegionHostImports';
import { warmRegionTabs } from './warmRegionTabs';

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({ data: [] }),
}));
vi.mock('../../workspace-panes/AgentsWorkspacePane', () => ({
  AgentsWorkspacePane: () => <div data-testid="sessions-view" />,
}));
/** The open action Chat's pane sees: the region host's own controller. */
const openProbe = vi.hoisted(() => ({
  action: null as
    | import('../WorkspacePaneHostOpenContext').WorkspacePaneHostOpenAction
    | null,
}));
vi.mock('../../components/chat-dock/ChatDock', async () => {
  const { useWorkspacePaneHostOpenAction } = await import(
    '../WorkspacePaneHostOpenContext'
  );
  function ChatPane() {
    openProbe.action = useWorkspacePaneHostOpenAction();
    return <p data-testid="ambient-chat-occupant">Chat pane</p>;
  }
  return {
    ChatDock: () => null,
    renderAmbientChatPane: () => <ChatPane />,
  };
});
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://test.local' }),
}));
/** Two projects the dock can bind, by slug; the host reads the id. */
const PROJECTS: Record<string, { id: string; slug: string; name: string }> = {
  alpha: { id: 'alpha-id', slug: 'alpha', name: 'Alpha' },
  beta: { id: 'beta-id', slug: 'beta', name: 'Beta' },
};
/**
 * The project read's own lifecycle. `useProject` is a per-slug fetch
 * (`enabled: !!slug`), so a cold load answers PENDING before it answers "no
 * such project" — the state review M3 is about. `pending` here is that
 * in-flight answer for every non-empty slug.
 */
const projectRead = vi.hoisted(() => ({ pending: false }));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: Object.values(PROJECTS),
    isLoading: false,
    isConfirmedLoaded: true,
  }),
  useProject: (slug: string) =>
    projectRead.pending && slug !== ''
      ? { project: undefined, isLoading: true }
      : { project: PROJECTS[slug], isLoading: false },
}));
/**
 * The registry's one seam. The stub renders the instance it was handed, so
 * every assertion about "which project the pane is bound to" reads the
 * host's real derivation, not the stub's.
 *
 * The real registry returns the SAME component for a descriptor on every
 * call, so the stub must too: a component built per call is a new element
 * type on each host re-render, which remounts the pane and strands any
 * element a test already holds. Under load that re-render lands between the
 * test's find and its assertions.
 */
const CodingStub = vi.hoisted(
  () =>
    function CodingStub({ instance }: { instance: WorkspacePaneInstance }) {
      return (
        <p
          data-testid="coding-pane"
          data-descriptor={instance.descriptorId}
          data-project={instance.boundContext?.projectId}
        >
          Coding pane
        </p>
      );
    },
);
/** The real terminal's own line over its shell (`CodingTerminalPane`). */
function TerminalStub({ instance }: { instance: WorkspacePaneInstance }) {
  const project = Object.values(PROJECTS).find(
    ({ id }) => id === instance.boundContext?.projectId,
  );
  return (
    <>
      <TerminalStays projectSlug={project?.slug ?? ''} />
      <CodingStub instance={instance} />
    </>
  );
}
vi.mock('../builtinWorkspacePaneRegistry', () => ({
  getBuiltinWorkspacePaneRenderer: ({ id }: { id: string }) =>
    id === 'pane:builtin:coding:terminal' ? TerminalStub : CodingStub,
}));

const STORAGE_PREFIX = 'station:workspace-pane-host:v2:ambient:';
const BOTTOM_KEY = `${STORAGE_PREFIX}bottom`;
const RIGHT_KEY = `${STORAGE_PREFIX}right`;
const DEVICE_SETTINGS_KEY = 'station-device-settings-v1';
const PR_PANE_ID = 'pr:github.com/kontourai/station#2049';
const PREVIEW_ID = `file-preview:${'c'.repeat(32)}`;

let model: ReturnType<typeof useRegionModel> | null = null;

function Probe() {
  const value = useRegionModel();
  useEffect(() => {
    model = value;
  }, [value]);
  return null;
}

function currentModel(): ReturnType<typeof useRegionModel> {
  if (!model) throw new Error('region model probe never rendered');
  return model;
}

// First-mount import cost is paid here, once, not inside the first test's waits.
beforeAll(warmRegionTabs, 90_000);
beforeAll(warmRegionHostImports, REGION_HOST_WARM_TIMEOUT_MS);

beforeEach(() => {
  model = null;
  projectRead.pending = false;
  openProbe.action = null;
  window.sessionStorage.clear();
  setPageChat(null);
  setTerminalProject(null);
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: async (
        _name: string,
        _options: unknown,
        callback: (lock: object | null) => void | Promise<void>,
      ) => callback({}),
    },
  });
  window.localStorage.clear();
  window.localStorage.removeItem(DEVICE_SETTINGS_KEY);
  deviceSettingsStore.reloadFromStorage();
  window.history.replaceState({}, '', '/?dock=open');
  navigationStore.navigate('/', {
    dock: 'open',
    maximize: null,
    dockSlotPlacement: null,
  });
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 1024,
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  navigationStore.navigate('/', { dock: null, dockSlotPlacement: null });
  delete (globalThis.navigator as { locks?: unknown }).locks;
});

function renderShells() {
  return render(
    <KeyboardShortcutsProvider>
      <NavigationProvider>
        <RegionModelProvider>
          <Probe />
          <RegionShells />
        </RegionModelProvider>
      </NavigationProvider>
    </KeyboardShortcutsProvider>,
  );
}

function storedDocument(key: string): {
  instances: {
    descriptorId: string;
    instanceId: string;
    boundContext?: { projectId?: string };
  }[];
  activeInstanceId?: string;
} | null {
  const raw = window.localStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

function shell(region: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `.chat-dock[data-region="${region}"]`,
  );
  if (!element) throw new Error(`no ${region} shell rendered`);
  return element;
}

function tabs(region: string): [string, string | null][] {
  return within(shell(region))
    .getAllByRole('tab')
    .map((tab) => [tab.textContent ?? '', tab.getAttribute('aria-selected')]);
}

/**
 * The region host, its chrome bar and its built-in pane arrive through staged
 * dynamic imports. `beforeAll` warms them (`warmRegionHostImports`), so this
 * wait normally measures rendering only. The 5s bound stays as the hang guard
 * for a mount that never produces the chat pane; it is not the import budget.
 */
async function awaitChatPane() {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(
    () => expect(screen.queryByTestId('ambient-chat-occupant')).not.toBeNull(),
    { timeout: 5_000 },
  );
}

async function renderWithChatAndTerminal() {
  const rendered = renderShells();
  await awaitChatPane();
  act(() => currentModel().placeSurface('coding:terminal', 'bottom'));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const pane = await screen.findByTestId('coding-pane');
  return { rendered, pane };
}

/**
 * Reverting the host's project resolution (`PROJECTLESS_CONTEXT` for every
 * region) fails at the first `coding-pane` find: with no project the pane
 * has no instance and the placeholder renders instead. Reverting the
 * factory's `projectId` binding fails the `data-project` and persisted
 * `boundContext` assertions.
 */
test('a Terminal placed beside Chat is the dock project’s: rendered, persisted and recorded as the region’s second pane', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  const { pane } = await renderWithChatAndTerminal();

  expect(tabs('bottom')).toEqual([
    ['Chat', 'false'],
    ['Terminal', 'true'],
  ]);
  expect(pane.closest('.chat-dock')).toBe(shell('bottom'));
  expect(pane.dataset.descriptor).toBe('pane:builtin:coding:terminal');
  expect(pane.dataset.project).toBe('alpha-id');
  // The selected pane is the strip's panel, labelled by its tab.
  const terminalTab = within(shell('bottom')).getByRole('tab', {
    name: 'Terminal',
  });
  const panel = document.getElementById(
    terminalTab.getAttribute('aria-controls') ?? '',
  );
  expect(panel?.getAttribute('role')).toBe('tabpanel');
  expect(
    within(panel as HTMLElement).queryByTestId('coding-pane'),
  ).not.toBeNull();

  await waitFor(() =>
    expect(storedDocument(BOTTOM_KEY)?.instances).toMatchObject([
      { descriptorId: 'pane:builtin:chat' },
      {
        descriptorId: 'pane:builtin:coding:terminal',
        instanceId: 'workspace-coding-terminal',
        boundContext: { projectId: 'alpha-id' },
      },
    ]),
  );
  expect(storedDocument(BOTTOM_KEY)?.activeInstanceId).toBe(
    'workspace-coding-terminal',
  );
  await waitFor(() =>
    expect(
      (
        deviceSettingsStore.get('regionArrangement') as {
          regions?: { bottom?: { occupant?: unknown } };
        }
      ).regions?.bottom?.occupant,
    ).toEqual({
      kind: 'pane-host',
      panes: [
        { kind: 'surface', id: 'chat' },
        { kind: 'surface', id: 'coding:terminal' },
      ],
      selected: 'coding:terminal',
    }),
  );
});

/**
 * A host re-render must not remount the pane: the registry hands back one
 * component per descriptor, and a remount strands any element a caller holds
 * (it also restarts a real terminal). A registry stub that builds a component
 * per call fails here deterministically, where it otherwise failed only when
 * a re-render landed between a test's find and its assertions under load.
 */
test('a host re-render keeps the mounted coding pane element connected', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  const { pane } = await renderWithChatAndTerminal();
  act(() => deviceSettingsStore.set('closedPanelBar', false));
  expect(screen.getByTestId('coding-pane')).toBe(pane);
  // Another Project is another terminal: its shells and tabs are its own.
  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'beta'));
  await waitFor(() =>
    expect(screen.getByTestId('coding-pane').dataset.project).toBe('beta-id'),
  );
  expect(pane.isConnected).toBe(false);
});

/**
 * A project switch is a new authority fingerprint (the instance's
 * `boundContext` is part of it), not a pane-set change: the instance ids
 * stay, the region's shell is not remounted, and the mounted pane is handed
 * the new project's instance. Reverting the host to derive its document
 * once (a ref) fails the `beta-id` assertions.
 */
test('switching the dock’s project re-binds a mounted coding pane in place', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  await renderWithChatAndTerminal();
  const bottom = shell('bottom');
  await waitFor(() =>
    expect(
      storedDocument(BOTTOM_KEY)?.instances[1]?.boundContext?.projectId,
    ).toBe('alpha-id'),
  );

  act(() => deviceSettingsStore.set('chatDockProjectSlug', 'beta'));

  await waitFor(() =>
    expect(screen.getByTestId('coding-pane').dataset.project).toBe('beta-id'),
  );
  expect(document.querySelector('.chat-dock[data-region="bottom"]')).toBe(
    bottom,
  );
  expect(tabs('bottom')).toEqual([
    ['Chat', 'false'],
    ['Terminal', 'true'],
  ]);
  await waitFor(() =>
    expect(storedDocument(BOTTOM_KEY)?.instances).toMatchObject([
      { descriptorId: 'pane:builtin:chat', instanceId: 'workspace-chat' },
      {
        instanceId: 'workspace-coding-terminal',
        boundContext: { projectId: 'beta-id' },
      },
    ]),
  );
});

/**
 * Admission is over the dock's binding, not the surface alone: the open
 * path refuses a Terminal bound to another project (`reason: 'refused'`,
 * the region's document does not gain it), and a persisted one under the
 * same instance id renders and stores as the dock's project rather than the
 * other project's. Reverting `isRegionPane`'s project comparison fails the
 * refusal assertion.
 *
 * What produces that second observable is the host RE-DERIVING the binding
 * on mount from its authority fingerprint, not restoration: disabling
 * `restoreWorkspacePaneHostDocument`'s catalog substitution leaves this test
 * green (verifier injections D2/D2b), and the strict catalog-match branch is
 * never reached for this fixture. Restoration's substitution is a second line
 * of defence and is pinned directly, at the contract, by
 * `packages/contracts/src/__tests__/workspace-pane-host.test.ts`'s "a
 * persisted instance's own project never survives a catalog match".
 */
test('a coding pane bound to another project is refused on open and re-bound on restore', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  const other = createWorkspaceCodingTerminalPaneInstance('other-id');
  if (!other) throw new Error('fixture must parse');
  window.localStorage.setItem(
    BOTTOM_KEY,
    JSON.stringify({
      version: '1.1',
      id: 'bottom',
      scope: { kind: 'ambient' },
      instances: [
        {
          version: '1.0',
          descriptorId: 'pane:builtin:chat',
          instanceId: 'workspace-chat',
          stateKey: 'workspace-chat',
          boundContext: { sourceId: 'builtin:workspace-chat' },
        },
        other,
      ],
      activeInstanceId: 'workspace-coding-terminal',
      root: {
        type: 'tabs',
        id: 'root',
        instanceIds: ['workspace-chat', 'workspace-coding-terminal'],
        selectedInstanceId: 'workspace-coding-terminal',
      },
    }),
  );

  const { pane } = await renderWithChatAndTerminal();
  expect(pane.dataset.project).toBe('alpha-id');
  await waitFor(() =>
    expect(
      storedDocument(BOTTOM_KEY)?.instances[1]?.boundContext?.projectId,
    ).toBe('alpha-id'),
  );

  // Chat's pane holds the open probe; select it to mount it.
  fireEvent.click(within(shell('bottom')).getByRole('tab', { name: 'Chat' }));
  await waitFor(() => expect(openProbe.action).not.toBeNull());
  let outcome: unknown;
  act(() => {
    outcome = openProbe.action?.open(other);
  });
  expect(outcome).toEqual({ ok: false, reason: 'refused' });
  expect(
    storedDocument(BOTTOM_KEY)?.instances.map((i) => i.boundContext?.projectId),
  ).toEqual([undefined, 'alpha-id']);

  // The dock's own occurrence passes admission and reaches the host's own
  // no-duplicate rule (`already-open`): a different reason from the other
  // project's `refused`, which is what shows the refusal above was the
  // project comparison and not the surface check.
  const own = createWorkspaceCodingTerminalPaneInstance('alpha-id');
  if (!own) throw new Error('fixture must parse');
  act(() => {
    outcome = openProbe.action?.open(own);
  });
  expect(outcome).toEqual({ ok: false, reason: 'already-open' });
});

/**
 * #1969: the Device pane is the counter-case to D6 below. Its inventory
 * entry ignores the dock's context — a device list is a fact about the
 * Station's host, not about a checkout — so with NO project it renders,
 * where a coding pane renders the "choose a project" placeholder.
 *
 * Making the Device entry project-bound (building it with `codingPane(...)`
 * in `region-surface-panes.ts`) reds this: the host would have no instance
 * and would draw the placeholder instead.
 */
test('without a project the Device pane renders, bound to nothing', async () => {
  renderShells();
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() =>
    expect(screen.queryByTestId('ambient-chat-occupant')).not.toBeNull(),
  );

  act(() => currentModel().placeSurface('device', 'right'));
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  const pane = await screen.findByTestId('coding-pane');
  expect(pane.dataset.descriptor).toBe('pane:builtin:device');
  expect(pane.dataset.project).toBeUndefined();
  expect(screen.queryByText(/needs a Project/)).toBeNull();
  expect(currentModel().regions.right).toMatchObject({
    panes: ['device'],
    occupant: 'device',
    visible: true,
  });
  expect(within(shell('right')).getByLabelText('Hide Device')).toBeTruthy();
});

/**
 * D6: no active project. The "+" is Part C's; here the placed pane keeps
 * its tab and its record, throws nothing, and lets the person choose a Project
 * where the pane would be; choosing one renders it. Reverting the placeholder (throwing from
 * `createRegionPaneHostDocument` on a null instance) fails at the
 * placeholder find with the boundary's error; reverting the tab (dropping
 * the pane from `panes` on a null instance) fails the `panes` assertion.
 */
test('without a project a placed coding pane keeps its tab and shows the placeholder; binding a project renders it', async () => {
  renderShells();
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() =>
    expect(screen.queryByTestId('ambient-chat-occupant')).not.toBeNull(),
  );

  act(() => currentModel().placeSurface('coding:terminal', 'right'));
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  const placeholder = await screen.findByText('Terminal needs a Project');
  expect(placeholder.closest('.chat-dock')).toBe(shell('right'));
  expect(
    within(shell('right')).getByText('Choose whose folder to use.'),
  ).toBeTruthy();
  expect(
    within(shell('right')).queryByRole('button', { name: 'Remove this pane' }),
  ).toBeNull();
  expect(screen.queryByTestId('coding-pane')).toBeNull();
  expect(currentModel().regions.right).toMatchObject({
    panes: ['coding:terminal'],
    occupant: 'coding:terminal',
    visible: true,
  });
  // The region's bar names the pane it holds; nothing was written for a
  // document the region could not derive; and the "+" IS offered (#2154
  // A6): its coding rows say they need a Project and open all the same.
  expect(within(shell('right')).getByLabelText('Hide Terminal')).toBeTruthy();
  expect(window.localStorage.getItem(RIGHT_KEY)).toBeNull();
  fireEvent.click(within(shell('right')).getByLabelText('Add pane to Right'));
  const menu = screen.getByRole('menu', { name: 'Add to Right region' });
  expect(
    within(menu)
      .getByRole('menuitem', { name: /^Changes Needs a Project/ })
      .getAttribute('aria-disabled'),
  ).toBeNull();
  expect(
    within(menu)
      .getByRole('menuitem', { name: 'Agents Add' })
      .getAttribute('aria-disabled'),
  ).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();

  // The choice is made right there.
  fireEvent.click(
    within(shell('right')).getByRole('button', { name: /Project/ }),
  );
  fireEvent.click(await screen.findByRole('button', { name: /^Alpha/ }));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const pane = await screen.findByTestId('coding-pane');
  expect(pane.dataset.project).toBe('alpha-id');
  expect(screen.queryByText('Terminal needs a Project')).toBeNull();
  await waitFor(() =>
    expect(storedDocument(RIGHT_KEY)?.instances).toMatchObject([
      {
        descriptorId: 'pane:builtin:coding:terminal',
        boundContext: { projectId: 'alpha-id' },
      },
    ]),
  );
});

/**
 * Review M3: the project read in flight is not "no project". While it is
 * pending the region waits — the pane's loading skeleton, no instruction to
 * pick a project the user has already picked, no "+" (its rows would name a
 * remedy for a state the user is not in) — and nothing is
 * written to the region's document from a pane set the query has not
 * settled. Once the read settles the reconcile still runs: the stored
 * document gains Chat beside the Terminal.
 *
 * What each revert fails, measured: reverting the skeleton branch fails the
 * placeholder-absent assertion; reverting the deferral (running the
 * reconcile whatever `pending`) fails the FINAL stored-document assertion,
 * because the run is once per mount and the pending render spends it — the
 * settled pane set is then never written. It does NOT fail the raw-bytes
 * assertion below, which held under that injection: restoring the seeded
 * document against the pending-time instances drops the Terminal it does
 * not know, so the ids matched and the reconcile returned early. That
 * assertion is the direct "nothing was written while the query was in
 * flight" claim; it is not what discriminates the deferral.
 */
test('while the dock’s project read is in flight the region waits and writes nothing', async () => {
  projectRead.pending = true;
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  // The stored arrangement a returning user has: Chat and a Terminal at the
  // bottom, the Terminal selected — the region set the host derives its
  // document from before the project read answers.
  deviceSettingsStore.set('regionArrangement', {
    version: 1,
    regions: {
      main: {
        visible: true,
        size: 0,
        occupant: { kind: 'surface', id: 'home' },
      },
      left: { visible: false, size: 400, occupant: null },
      right: { visible: false, size: 400, occupant: null },
      bottom: {
        visible: true,
        size: 320,
        occupant: {
          kind: 'pane-host',
          panes: [
            { kind: 'surface', id: 'chat' },
            { kind: 'surface', id: 'coding:terminal' },
          ],
          selected: 'coding:terminal',
        },
      },
    },
  });
  const terminal = createWorkspaceCodingTerminalPaneInstance('alpha-id');
  if (!terminal) throw new Error('fixture must parse');
  const persisted = JSON.stringify({
    version: '1.1',
    id: 'bottom',
    scope: { kind: 'ambient' },
    instances: [terminal],
    activeInstanceId: 'workspace-coding-terminal',
    root: {
      type: 'tabs',
      id: 'root',
      instanceIds: ['workspace-coding-terminal'],
      selectedInstanceId: 'workspace-coding-terminal',
    },
  });
  window.localStorage.setItem(BOTTOM_KEY, persisted);

  renderShells();
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() =>
    expect(currentModel().regions.bottom.panes).toEqual([
      'chat',
      'coding:terminal',
    ]),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await waitFor(() =>
    expect(
      document.querySelector('.chat-dock[data-region="bottom"]'),
    ).not.toBeNull(),
  );

  expect(screen.queryByText(/needs a Project/)).toBeNull();
  expect(screen.queryByTestId('coding-pane')).toBeNull();
  expect(
    within(shell('bottom')).getByRole('status', { name: 'Loading pane' }),
  ).toBeTruthy();
  expect(screen.queryByLabelText(/^Add pane to /)).toBeNull();
  expect(window.localStorage.getItem(BOTTOM_KEY)).toBe(persisted);

  // The read settles. A region write is the re-render a resolving query
  // would otherwise cause; the settled answer is the mock's.
  projectRead.pending = false;
  act(() => currentModel().setRegion('bottom', { size: 321 }));
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  const pane = await screen.findByTestId('coding-pane');
  expect(pane.dataset.project).toBe('alpha-id');
  await waitFor(() =>
    expect(storedDocument(BOTTOM_KEY)?.instances).toMatchObject([
      { descriptorId: 'pane:builtin:chat' },
      {
        descriptorId: 'pane:builtin:coding:terminal',
        boundContext: { projectId: 'alpha-id' },
      },
    ]),
  );
});

/**
 * Review L1: `useDockShellChrome` clears a `chatDockProjectSlug` naming a
 * deleted project only while the shell HOLDS CHAT, so the region set here is
 * the one that strands it — a Terminal on the right, Chat in no region —
 * and every docked coding pane would show "pick one from Chat's project
 * switcher", a switcher that is not on screen, while the route has a
 * project. The settled no-record read falls back to the route's project.
 * Reverting the fallback (the bound slug alone) fails at the `coding-pane`
 * find, with the placeholder in its place; putting Chat back in a region
 * would make the test pass either way, because the chrome's own cleanup
 * clears the binding.
 */
test('a dock binding naming a project that no longer exists falls back to the route’s project', async () => {
  deviceSettingsStore.set('regionArrangement', {
    version: 1,
    regions: {
      main: {
        visible: true,
        size: 0,
        occupant: { kind: 'surface', id: 'home' },
      },
      left: { visible: false, size: 400, occupant: null },
      right: {
        visible: true,
        size: 400,
        occupant: { kind: 'surface', id: 'coding:terminal' },
      },
      bottom: { visible: false, size: 320, occupant: null },
    },
  });
  // No `dock=open`: that param seeds Chat into the bottom region, and a
  // shell holding Chat is exactly the case whose own cleanup clears the
  // stale binding before the host ever reads it.
  window.history.replaceState({}, '', '/projects/alpha');
  navigationStore.navigate('/projects/alpha', {
    dock: null,
    maximize: null,
    dockSlotPlacement: null,
  });
  // Project entry chooses its chat default; restore the stale saved binding
  // after that transition so this fixture reaches the read-only fallback.
  deviceSettingsStore.set('chatDockProjectSlug', 'deleted-project');
  renderShells();
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() =>
    expect(currentModel().regions.right.panes).toEqual(['coding:terminal']),
  );
  expect(currentModel().regions.bottom.panes).toEqual([]);
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  // Re-queried each poll: the region's shell is remounted as the arrangement
  // settles, which detaches an element captured before it.
  await waitFor(() =>
    expect(
      within(shell('right')).getByTestId('coding-pane').dataset.project,
    ).toBe('alpha-id'),
  );
  expect(screen.queryByText(/needs a Project/)).toBeNull();
  // The binding itself is untouched: the fallback is a read, not a write
  // (clearing it is `useDockShellChrome`'s, and only with Chat on screen).
  expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe(
    'deleted-project',
  );
});

/**
 * The acceptance, end to end (#2047 D4, re-targeted by #2154 A5): from Chat
 * alone at the bottom, the region's "+" opens the chooser as a `menu`
 * anchored to the button (`aria-expanded` follows), Terminal lands as the
 * selected tab beside Chat and the menu closes with focus back on the "+";
 * Escape closes it too, and returns focus. Reverting the chooser's choice to
 * the host's own open action fails the tab assertion (the host refuses a
 * pane the region does not hold); dropping the "+" from the one-pane bar
 * fails at the first click; dropping `aria-expanded` fails its assertions;
 * dropping `useMenuFocus` fails the focus-return assertions.
 */
test('the "+" opens the chooser menu; Terminal lands as the selected tab beside Chat; Escape closes and returns focus', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  renderShells();
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() =>
    expect(screen.queryByTestId('ambient-chat-occupant')).not.toBeNull(),
  );
  expect(within(shell('bottom')).queryByRole('tablist')).toBeNull();

  const add = within(shell('bottom')).getByLabelText('Add pane to Bottom');
  expect(add.getAttribute('aria-haspopup')).toBe('menu');
  expect(add.getAttribute('aria-expanded')).toBe('false');
  add.focus();
  fireEvent.click(add);
  const menu = screen.getByRole('menu', { name: 'Add to Bottom region' });
  expect(add.getAttribute('aria-expanded')).toBe('true');
  expect(menu.contains(document.activeElement)).toBe(true);
  // Escape closes and returns focus to the "+".
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(add.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(add);

  fireEvent.click(add);
  fireEvent.click(
    within(
      screen.getByRole('menu', { name: 'Add to Bottom region' }),
    ).getByRole('menuitem', { name: 'Terminal Add' }),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  expect(screen.queryByRole('menu')).toBeNull();
  const pane = await screen.findByTestId('coding-pane');
  expect(pane.dataset.project).toBe('alpha-id');
  expect(tabs('bottom')).toEqual([
    ['Chat', 'false'],
    ['Terminal', 'true'],
  ]);
  expect(currentModel().regions.bottom).toMatchObject({
    panes: ['chat', 'coding:terminal'],
    occupant: 'coding:terminal',
    visible: true,
  });
  // Nothing about the open was a navigation.
  expect(new URLSearchParams(window.location.search).get('pane')).toBeNull();
});

/**
 * #2049: an instance-keyed pane through the same shipped path. The tab's
 * title is the PANE's, not the surface registry's — a pull request is
 * `#2049` and a preview is its file's name — and the occurrence the host
 * derives is the one the id names, bound to the dock's project.
 *
 * Reverting `RegionPaneHost`'s `pane.title ?? …` fallback to the registry
 * title reds the tab-name assertions with "Pull request" and "File".
 * Reverting the prefix branch in `regionSurfacePane` drops both tabs, so the
 * strip reads `['Chat', 'true']` alone.
 */
test('a pull request and a file preview render as their own dock tabs, named by the pane', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  writeFilePreviewPaneState(window.localStorage, PREVIEW_ID, {
    version: '1.0',
    projectSlug: 'alpha',
    path: 'src/components/Header.tsx',
    wrap: true,
  });
  renderShells();
  await awaitChatPane();
  act(() => currentModel().placeSurface(PR_PANE_ID, 'right'));
  act(() => currentModel().placeSurface(PREVIEW_ID, 'right'));
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  expect(tabs('right')).toEqual([
    ['#2049', 'false'],
    ['Header.tsx', 'true'],
  ]);
  await waitFor(() => {
    const pane = within(shell('right')).getByTestId('coding-pane');
    expect(pane.closest('.chat-dock')).toBe(shell('right'));
    expect(pane.dataset.descriptor).toBe(
      'pane:builtin:workspace-preview:file-preview',
    );
    expect(pane.dataset.project).toBe('alpha-id');
  });

  act(() => currentModel().selectPane('right', PR_PANE_ID));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect((await screen.findByTestId('coding-pane')).dataset.descriptor).toBe(
    'pane:builtin:workspace-pull-request',
  );

  await waitFor(() =>
    expect(storedDocument(RIGHT_KEY)?.instances).toMatchObject([
      {
        descriptorId: 'pane:builtin:workspace-pull-request',
        instanceId: PR_PANE_ID,
        boundContext: { projectId: 'alpha-id' },
      },
      {
        descriptorId: 'pane:builtin:workspace-preview:file-preview',
        instanceId: PREVIEW_ID,
        boundContext: { projectId: 'alpha-id' },
      },
    ]),
  );
});

/**
 * The dock binds another project than the one the preview's state names, so
 * there is no occurrence to derive. The tab stays — the user opened it and
 * closing it is the user's act — and the placeholder says what is actually
 * wrong rather than repeating "choose a project", which is a remedy that
 * would do nothing here (the dock HAS one).
 */
test('a file preview from another project keeps its tab and says it is unavailable', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'beta');
  writeFilePreviewPaneState(window.localStorage, PREVIEW_ID, {
    version: '1.0',
    projectSlug: 'alpha',
    path: 'src/components/Header.tsx',
    wrap: true,
  });
  renderShells();
  await awaitChatPane();
  act(() => currentModel().placeSurface(PREVIEW_ID, 'right'));
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  // One pane, so the strip renders no tab list; the shell's own Hide control
  // carries the region's name instead — the prefix's generic "File preview",
  // since nothing in the entry chunk resolves an occurrence to read a file
  // name from.
  expect(within(shell('right')).getByTitle('Hide File preview')).toBeTruthy();
  expect(screen.queryByTestId('coding-pane')).toBeNull();
  expect(
    within(shell('right')).getByText(
      'Header.tsx is not available in this dock',
    ),
  ).toBeTruthy();
  expect(within(shell('right')).queryByText(/needs a Project/)).toBeNull();
  // Review M1: with one pane there is no tab strip and so no close control
  // (`onCloseTab` is gated on `tabs.length > 1`), so the copy must not tell
  // the reader to close the tab. The remedy it names is the one that exists
  // in this exact state.
  expect(within(shell('right')).queryByRole('tablist')).toBeNull();
  expect(within(shell('right')).queryByText(/close the tab/i)).toBeNull();
  expect(
    within(shell('right')).getByText(/Reopen it from its Project or chat\./),
  ).toBeTruthy();
});

/**
 * #2154 review M1: an EMPTY region while the dock's project read is in
 * flight renders its sentence and NO rows — the same rule the "+" applies.
 * The read-time context is projectless, so the rows would otherwise list
 * Terminal, Changes and Files as "Needs a Project", a state the user is not
 * in, and take it back when the read settles. Reverting the inline `pending` gate reds the no-rows
 * assertion; once the read settles the rows arrive, enabled.
 */
test('an empty region shows no rows while the dock’s project read is in flight, and the rows arrive enabled when it settles', async () => {
  projectRead.pending = true;
  deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
  renderShells();
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() =>
    expect(screen.queryByTestId('ambient-chat-occupant')).not.toBeNull(),
  );
  act(() => currentModel().setRegion('right', { visible: true }));
  const rightShell = await waitFor(() => shell('right'));
  expect(
    within(rightShell).getByText('Nothing in the Right region yet'),
  ).toBeTruthy();
  expect(
    within(rightShell).queryByRole('list', { name: 'Add to Right region' }),
  ).toBeNull();
  expect(
    within(rightShell).queryAllByRole('button', { name: /Choose a project/ }),
  ).toHaveLength(0);
  expect(within(rightShell).queryByText(/Choose a project/)).toBeNull();
  expect(within(rightShell).queryByLabelText('Add pane to Right')).toBeNull();

  projectRead.pending = false;
  act(() => currentModel().setRegion('right', { size: 401 }));
  const list = await waitFor(() =>
    within(shell('right')).getByRole('list', { name: 'Add to Right region' }),
  );
  expect(
    within(list)
      .getByRole('button', { name: 'Terminal Add' })
      .getAttribute('aria-disabled'),
  ).toBeNull();
  expect(
    within(shell('right')).getByLabelText('Add pane to Right'),
  ).toBeTruthy();
});

/**
 * #90 D9 (live verify): a lone pane that can never render here is still
 * removable. With one pane there is no tab strip (and so no tab close), and
 * the record keeps it across reloads, so without "Remove this pane" a broken
 * pane is a permanent tenant of its region. A Browser pane whose stored
 * session record is gone is the case: its id resolves, its occurrence
 * cannot be minted.
 */
test('a lone pane that cannot be shown in this dock can be removed from its region', async () => {
  deviceSettingsStore.set('chatDockProjectSlug', 'beta');
  const orphan = `browser-preview:${'b'.repeat(32)}`;
  // Its stored session belongs to another Project: it would render there.
  writeBrowserPreviewPaneState(window.localStorage, orphan, {
    version: '2.0',
    projectId: 'another-project',
    browserSessionId: 'bs_00000000-0000-4000-8000-000000000001',
    updatedAt: '2026-09-22T00:00:00.000Z',
  });
  renderShells();
  await awaitChatPane();
  act(() => currentModel().placeSurface(orphan, 'right'));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(
    within(shell('right')).getByText('Browser is not available in this dock'),
  ).toBeTruthy();
  expect(within(shell('right')).queryByRole('tablist')).toBeNull();
  expect(
    within(shell('right')).getByText(
      /belongs to another Project or is no longer saved/,
    ),
  ).toBeTruthy();
  fireEvent.click(
    within(shell('right')).getByRole('button', { name: 'Remove this pane' }),
  );
  expect(currentModel().regions.right.panes).not.toContain(orphan);
  // The per-device record it rendered from goes with it.
  expect(readBrowserPreviewPaneState(window.localStorage, orphan)).toBeNull();
});

/** Chats and a Chat layout: the page's own chat decides whose tools these are. */
describe('beside a chat that is the page', () => {
  const chatOf = (projectSlug: string | null, id = `chat-${projectSlug}`) =>
    act(() => setPageChat({ id, projectSlug }));
  const place = async (surface: string) => {
    act(() => currentModel().placeSurface(surface, 'right'));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
  };
  const bound = async () =>
    (await screen.findByTestId('coding-pane')).dataset.project;

  test('Changes follows the open chat, not the Project this device used last', async () => {
    deviceSettingsStore.set('chatDockProjectSlug', 'beta');
    chatOf('alpha');
    renderShells();
    await awaitChatPane();
    await place('coding:diff');
    expect(await bound()).toBe('alpha-id');
    chatOf('beta');
    await waitFor(async () => expect(await bound()).toBe('beta-id'));
    // The page left: the dock's own Project again.
    deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
    act(() => setPageChat(null));
    await waitFor(async () => expect(await bound()).toBe('alpha-id'));
  });

  test('a terminal stays in its own folder, says so, and moves only when asked', async () => {
    chatOf('alpha');
    renderShells();
    await awaitChatPane();
    await place('coding:terminal');
    expect(await bound()).toBe('alpha-id');

    chatOf('beta');
    expect(
      await within(shell('right')).findByText('This terminal runs in', {
        exact: false,
      }),
    ).toBeTruthy();
    expect(await bound()).toBe('alpha-id');
    expect(currentModel().regions.right.panes).toEqual(['coding:terminal']);

    fireEvent.click(
      within(shell('right')).getByRole('button', { name: 'Open one in Beta' }),
    );
    await waitFor(async () => expect(await bound()).toBe('beta-id'));
    expect(screen.queryByText(/This terminal runs in/)).toBeNull();
  });

  test('a terminal asked for by name opens in the open chat’s Project', async () => {
    chatOf('alpha');
    renderShells();
    await awaitChatPane();
    await place('coding:terminal');
    chatOf('beta');
    expect(await bound()).toBe('alpha-id');
    // The chat's own Open terminal (`openDockTerminal`).
    act(() => requestProjectShell('beta'));
    await waitFor(async () => expect(await bound()).toBe('beta-id'));
    act(() => void consumeProjectShellRequest('beta'));
  });

  test('a chat without a Project asks for one, for this chat alone', async () => {
    deviceSettingsStore.set('chatDockProjectSlug', 'beta');
    chatOf(null, 'chat-free');
    renderShells();
    await awaitChatPane();
    await place('coding:file-browser');
    expect(
      await screen.findByText(
        'This chat has none. Choose whose folder to use.',
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(shell('right')).getByRole('button', { name: /Project/ }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /^Alpha/ }));
    await waitFor(async () => expect(await bound()).toBe('alpha-id'));
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('beta');
    chatOf(null, 'chat-other');
    expect(await screen.findByText(/^This chat has none/)).toBeTruthy();
  });

  test('a chat on another Station offers no folder of this one', async () => {
    act(() => setPageChat({ id: 'chat-far', projectSlug: null, remote: true }));
    renderShells();
    await awaitChatPane();
    await place('coding:diff');
    expect(
      await screen.findByText(
        'This chat runs on another Station. Use its tools there.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Project/ })).toBeNull();
  });
});
