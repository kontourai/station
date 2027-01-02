/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useSyncExternalStore,
} from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  NativeStationProfileStorage,
  savedConnectionFromStationProfile,
} from '../stationProfileStorage';

const entry = vi.hoisted(() => ({
  tree: null as ReactNode,
  safeModeAtRender: null as string | null,
  native: true,
  relay: true,
  operator: vi.fn(),
  discoveryInputs: vi.fn(),
  auth: vi.fn(),
  recovery: vi.fn(),
  preferences: vi.fn(),
  session: vi.fn(),
  workState: vi.fn(),
  undo: vi.fn(),
  version: 0,
  repository: null as NativeStationProfileStorage | null,
  launch: null as unknown,
  nativeHandlers: new Map<number, (event: { payload: unknown }) => void>(),
  retired: vi.fn(),
  listeners: new Set<() => void>(),
}));
// Produce saved routing metadata through the native profile adapter, including
// the broker endpoint kind and revision used by the real selection boundary.
const directConnection = savedConnectionFromStationProfile({
  schemaVersion: 1,
  name: 'direct',
  endpoint: 'https://direct.example.test',
  setupSource: 'manual',
  configurationState: 'unconfigured',
  createdAt: 1,
  updatedAt: 1,
});
const relayConnection = savedConnectionFromStationProfile(
  {
    schemaVersion: 1,
    name: 'home',
    endpoint: 'https://station.example.test',
    setupSource: 'manual',
    configurationState: 'unconfigured',
    relayRoute: {
      brokerOrigin: 'https://broker.example.test',
      stationId: '11111111-1111-4111-8111-111111111111',
      enrollmentId: '22222222-2222-4222-8222-222222222222',
    },
    createdAt: 1,
    updatedAt: 1,
  },
  7,
);

function Through({ children }: { children: ReactNode }) {
  return children;
}
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>();
  const createRoot: typeof actual.createRoot = (container, options) => {
    if (container instanceof Element && container.id === 'root')
      return {
        render: (tree) => {
          entry.safeModeAtRender = sessionStorage.getItem(
            'station-custom-appearance-safe',
          );
          entry.tree = tree;
        },
        unmount: () => {},
      };
    return actual.createRoot(container, options);
  };
  return { ...actual, createRoot, default: { ...actual, createRoot } };
});
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => {
    useSyncExternalStore(
      (listener) => {
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
      },
      () => entry.version,
    );
    return {
      captureCredentialEvidence: () => null,
      activeConnection: entry.relay ? relayConnection : directConnection,
      apiBase: (entry.relay ? relayConnection : directConnection).url,
      connections: [relayConnection, directConnection],
    };
  },
}));
vi.mock('../../PlatformProfileContext', () => ({
  PlatformBootstrap: Through,
  nativeProfileRepository: () => entry.repository,
  usePlatformProfile: () => ({
    isTauri: entry.native,
    isMobile: entry.native,
    isDesktop: false,
    target: entry.native ? 'ios' : null,
    channel: 'nightly',
    isDevBuild: false,
  }),
}));
vi.mock('../../PlatformSessionGate', () => ({
  PlatformSessionGate: ({ children }: { children: ReactNode }) => {
    entry.session();
    return children;
  },
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  ApiBaseProvider: Through,
  useApiBase: () => {
    entry.discoveryInputs();
    return { apiBase: 'http://station.test' };
  },
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => {
    entry.auth();
    return children;
  },
}));
vi.mock('../../../contexts/RecoveryQueryBoundary', () => ({
  RecoveryQueryBoundary: ({ children }: { children: ReactNode }) => {
    entry.recovery();
    return <div data-testid="entry-recovery">{children}</div>;
  },
}));
vi.mock('../../../contexts/AuthorityQueryContext', () => ({
  AuthorityQueryProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="entry-authority">{children}</div>
  ),
}));
vi.mock('../../../contexts/AccountPreferencesProvider', () => ({
  AccountPreferencesProvider: ({ children }: { children: ReactNode }) => {
    entry.preferences();
    return children;
  },
}));
vi.mock('../../../contexts/ActiveChatsContext', () => ({
  ActiveChatsProvider: Through,
}));
vi.mock('../../../contexts/AnalyticsContext', () => ({
  AnalyticsProvider: Through,
}));
vi.mock('../../../contexts/ConversationsContext', () => ({
  ConversationsProvider: Through,
}));
vi.mock('../../../contexts/MessageContextContext', () => ({
  MessageContextContext: Through,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  NavigationProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="entry-navigation">{children}</div>
  ),
}));
vi.mock('../../../contexts/PreviewContext', () => ({
  PreviewProvider: Through,
}));
vi.mock('../../../contexts/RegionModelContext', () => ({
  RegionModelProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="entry-region-model">{children}</div>
  ),
  useRegionModelOptional: () => null,
}));
vi.mock('../../../contexts/SyntaxHighlighterContext', () => ({
  SyntaxHighlighterProvider: Through,
}));
vi.mock('../../../contexts/ToastContext', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../contexts/ToastContext')>();
  return {
    ...actual,
    ToastProvider: (props: ComponentProps<typeof actual.ToastProvider>) => (
      <div data-testid="entry-toast" data-station-scope={props.stationScope}>
        <actual.ToastProvider {...props} />
      </div>
    ),
  };
});
vi.mock('../../../contexts/VoiceProviderContext', () => ({
  VoiceProviderContext: Through,
}));
vi.mock('../../../contexts/WorkClaimsContext', () => ({
  WorkClaimsProvider: Through,
}));
// These operator-only owners are probes like Auth and account preferences.
// The actual main tree must keep them out of native relay and intake states.
vi.mock('../../../components/chat-dock/useConversationWorkState', () => ({
  ConversationWorkStateProvider: ({ children }: { children: ReactNode }) => {
    entry.workState();
    return children;
  },
}));
vi.mock('../../../components/chat-dock/inbox-dismissals', () => ({
  InboxDismissUndo: ({ children }: { children: ReactNode }) => {
    entry.undo();
    return children;
  },
}));
// #4688: registers Mod+Z inside the operator-only Undo boundary above.
vi.mock('../../../components/undo/UndoableActionShortcut', () => ({
  UndoableActionShortcut: Through,
}));
vi.mock('../../../core/PermissionManager', () => ({
  PermissionManager: Through,
}));
vi.mock('../../../components/DeferredCapabilityBoundary', () => ({
  DeferredCapabilityBoundary: ({ id }: { id: string }) =>
    id === 'connection-recovery' ? (
      <div data-testid="entry-recovery-controls" />
    ) : null,
}));
// The boot test owns main's routing and provider lifetimes. Onboarding's
// ConnectionStore and transport behavior are exercised in its own suite.
vi.mock('../../../components/OnboardingGate', () => ({
  OnboardingGate: () => <div data-testid="entry-recovery-controls" />,
}));
// Code pairing reaches the connect package's own ConnectionsProvider hook,
// which the exported useConnections mock above cannot replace; the welcome
// boundary's pairing behavior is covered in MobileWelcomeBoundary.test.tsx.
vi.mock('../../../components/useCodePairing', () => ({
  useCodePairing: () => ({
    paired: null,
    pairingError: undefined,
    setPairingError: () => {},
    succeeded: () => {},
    handlePaired: async () => {},
    dismissPaired: () => {},
  }),
}));
vi.mock('../../../components/BrandingThemeBridge', () => ({
  BrandingThemeBridge: () => null,
}));
vi.mock('../../../components/CustomAppearanceBridge', () => ({
  CustomAppearanceBridge: () => null,
}));
vi.mock('../../../components/notifications/NotificationContainer', () => ({
  NotificationContainer: () => null,
}));
vi.mock('../rendererLiveness', () => ({
  NativeRendererMountCommit: () => null,
}));
vi.mock('../../../core/pluginSharedRuntime', () => ({
  installPluginSharedRuntime: () => {},
}));
vi.mock('../../../hooks/useMobileVisualViewport', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../hooks/useMobileVisualViewport')
  >()),
  installVisualViewportInset: () => {},
}));
vi.mock('../../androidSafeArea', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../androidSafeArea')>()),
  installAndroidSafeArea: () => {},
}));
vi.mock('../../../providers/context/index', () => ({}));
vi.mock('../../../views/native-relay/NativeRelayMemberShell', () => ({
  NativeRelayMemberShell: () => {
    useEffect(() => () => entry.retired(), []);
    return <div>Native member entry</div>;
  },
}));
vi.mock('../../../App', () => ({
  default: () => {
    entry.operator();
    return <div>Operator workspace</div>;
  },
}));
vi.mock('../../../app-shell/ShellBootBoundary', () => ({
  ShellBootBoundary: Through,
}));
function expectOperatorProviderPlacement() {
  const workspace = screen.getByText('Operator workspace');
  const navigation = screen.getByTestId('entry-navigation');
  const toast = screen.getByTestId('entry-toast');
  const authority = screen.getByTestId('entry-authority');
  const recovery = screen.getByTestId('entry-recovery');
  const regionModel = screen.getByTestId('entry-region-model');
  const connection = entry.relay ? relayConnection : directConnection;

  expect(navigation.contains(toast)).toBe(true);
  expect(toast.dataset.stationScope).toBe(
    JSON.stringify([connection.id, connection.url]),
  );
  expect(toast.contains(recovery)).toBe(true);
  expect(toast.contains(authority)).toBe(true);
  expect(recovery.contains(screen.getByTestId('entry-recovery-controls'))).toBe(
    true,
  );
  expect(authority.contains(recovery)).toBe(false);
  expect(recovery.contains(authority)).toBe(false);
  expect(authority.contains(workspace)).toBe(true);
  expect(regionModel.contains(workspace)).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('the actual main entry cuts native routes above operator providers through pending account and selection changes', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState({}, '', '/');
  Object.defineProperty(window, '__TAURI_EVENT_PLUGIN_INTERNALS__', {
    configurable: true,
    value: { unregisterListener: () => {} },
  });
  const intent = {
    kind: 'route-intent',
    pendingId: '33333333-3333-4333-8333-333333333333',
    route: {
      applicationOrigin: 'https://station.example.test',
      brokerOrigin: 'https://broker.example.test',
      stationId: '11111111-1111-4111-8111-111111111111',
      enrollmentId: '22222222-2222-4222-8222-222222222222',
    },
  };
  entry.launch = intent;
  entry.repository = new NativeStationProfileStorage();
  let callbackId = 0;
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    value: {
      transformCallback: (handler: (event: { payload: unknown }) => void) => {
        entry.nativeHandlers.set(++callbackId, handler);
        return callbackId;
      },
      unregisterCallback: () => {},
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command === 'plugin:event|listen') return args.handler;
        if (command === 'plugin:event|unlisten') {
          entry.nativeHandlers.delete(Number(args.eventId));
          return;
        }
        if (command === 'station_native_relay_link_take') return entry.launch;
        if (command === 'station_native_relay_link_cancel') {
          entry.launch = null;
          return;
        }
        throw new Error('Unexpected native command');
      },
    },
  });
  await import('../../../main');
  if (!entry.tree) throw new Error('main did not construct its actual root');
  const mounted = render(entry.tree);
  await screen.findByRole('dialog', { name: /Connect to /u });
  expect(screen.queryByText('Native member entry')).toBeNull();
  expect(entry.auth).not.toHaveBeenCalled();
  expect(entry.operator).not.toHaveBeenCalled();
  expect(entry.workState).not.toHaveBeenCalled();
  expect(entry.undo).not.toHaveBeenCalled();
  expect(entry.discoveryInputs).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await screen.findByText('Native member entry');
  expect(entry.auth).not.toHaveBeenCalled();
  expect(entry.recovery).not.toHaveBeenCalled();
  expect(entry.preferences).not.toHaveBeenCalled();
  expect(entry.session).not.toHaveBeenCalled();
  expect(entry.operator).not.toHaveBeenCalled();
  expect(entry.workState).not.toHaveBeenCalled();
  expect(entry.undo).not.toHaveBeenCalled();
  expect(entry.discoveryInputs).not.toHaveBeenCalled();
  entry.retired.mockClear();
  await act(async () => {
    for (const handler of entry.nativeHandlers.values())
      handler({
        payload: {
          ...intent,
          pendingId: '44444444-4444-4444-8444-444444444444',
        },
      });
  });
  await screen.findByRole('dialog', { name: /Connect to /u });
  expect(
    screen.getByText('Native member entry').closest('[inert]'),
  ).not.toBeNull();
  expect(entry.retired).not.toHaveBeenCalled();
  expect(entry.auth).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(entry.retired).not.toHaveBeenCalled();
  // Native classification does not consult an account-ready or login result.
  mounted.rerender(entry.tree);
  expect(screen.getByText('Native member entry')).toBeDefined();
  expect(entry.auth).not.toHaveBeenCalled();
  expect(entry.operator).not.toHaveBeenCalled();
  expect(entry.workState).not.toHaveBeenCalled();
  expect(entry.undo).not.toHaveBeenCalled();
  expect(entry.discoveryInputs).not.toHaveBeenCalled();
  act(() => {
    entry.relay = false;
    entry.version++;
    for (const listener of entry.listeners) listener();
  });
  await screen.findByText('Operator workspace');
  expectOperatorProviderPlacement();
  expect(entry.auth).toHaveBeenCalled();
  expect(entry.workState).toHaveBeenCalled();
  expect(entry.undo).toHaveBeenCalled();
  expect(entry.recovery).toHaveBeenCalled();
  expect(entry.preferences).toHaveBeenCalled();
  expect(entry.session).toHaveBeenCalled();
  expect(entry.discoveryInputs).toHaveBeenCalled();
  const discoveryCalls = entry.discoveryInputs.mock.calls.length;
  const operatorCalls = entry.operator.mock.calls.length;
  const authCalls = entry.auth.mock.calls.length;
  const workStateCalls = entry.workState.mock.calls.length;
  const undoCalls = entry.undo.mock.calls.length;
  await act(async () => {
    for (const handler of entry.nativeHandlers.values())
      handler({
        payload: {
          ...intent,
          pendingId: '55555555-5555-4555-8555-555555555555',
        },
      });
  });
  await screen.findByRole('dialog', { name: /Connect to /u });
  expect(
    screen.getByText('Operator workspace').closest('[inert]'),
  ).not.toBeNull();
  expect(entry.operator).toHaveBeenCalledTimes(operatorCalls);
  expect(entry.workState).toHaveBeenCalledTimes(workStateCalls);
  expect(entry.undo).toHaveBeenCalledTimes(undoCalls);
  expect(entry.auth).toHaveBeenCalledTimes(authCalls);
  expect(entry.discoveryInputs).toHaveBeenCalledTimes(discoveryCalls);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  entry.discoveryInputs.mockClear();
  entry.operator.mockClear();
  entry.auth.mockClear();
  entry.recovery.mockClear();
  entry.preferences.mockClear();
  entry.session.mockClear();
  entry.workState.mockClear();
  entry.undo.mockClear();
  act(() => {
    entry.relay = true;
    entry.version++;
    for (const listener of entry.listeners) listener();
  });
  await screen.findByText('Native member entry');
  expect(entry.auth).not.toHaveBeenCalled();
  expect(entry.recovery).not.toHaveBeenCalled();
  expect(entry.preferences).not.toHaveBeenCalled();
  expect(entry.session).not.toHaveBeenCalled();
  expect(entry.operator).not.toHaveBeenCalled();
  expect(entry.workState).not.toHaveBeenCalled();
  expect(entry.undo).not.toHaveBeenCalled();
  expect(entry.discoveryInputs).not.toHaveBeenCalled();
  act(() => {
    entry.native = false;
    entry.version++;
    for (const listener of entry.listeners) listener();
  });
  await screen.findByText('Operator workspace');
  expectOperatorProviderPlacement();
  expect(entry.auth).toHaveBeenCalled();
  expect(entry.workState).toHaveBeenCalled();
  expect(entry.undo).toHaveBeenCalled();
  expect(entry.discoveryInputs).toHaveBeenCalled();
});

async function startAppearanceEntry(path: string) {
  vi.resetModules();
  entry.tree = null;
  entry.native = false;
  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState({}, '', path);
  const { rendered } = await import('../../../main');
  await rendered;
  expect(entry.tree).not.toBeNull();
}

it('mounts the app when the cached appearance chunk is unavailable', async () => {
  const controller = '../../../lib/custom-appearance/controller';
  const load = vi.fn(() => {
    throw new TypeError('Failed to fetch dynamically imported module');
  });
  vi.doMock(controller, load);
  localStorage.setItem('station-custom-appearance-v1', '{"version":2}');
  try {
    await startAppearanceEntry('/');
    expect(load).toHaveBeenCalledOnce();
  } finally {
    localStorage.removeItem('station-custom-appearance-v1');
    vi.doUnmock(controller);
  }
});

it('enters appearance safe mode before the first render on a cold visit', async () => {
  const safeSessionKey = 'station-custom-appearance-safe';
  try {
    await startAppearanceEntry('/?appearance=safe');
    expect(entry.safeModeAtRender).toBe('1');
  } finally {
    sessionStorage.removeItem(safeSessionKey);
    window.history.replaceState({}, '', '/');
  }
});
