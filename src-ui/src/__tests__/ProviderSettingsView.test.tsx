/**
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const saveMutate = vi.fn();
const saveAsync = vi.fn();
const checkAsync = vi.fn();
const testAsync = vi.fn();
const testMutate = vi.fn();
const deleteMutate = vi.fn();
let saveMutationState: { isPending: boolean } = { isPending: false };
let saveMutationOptions: {
  onError?: (error: Error) => void;
  onSuccess?: (saved: { id: string }, variables: unknown) => void;
} = {};
let deleteMutationOptions: {
  onSuccess?: (data: void, id: string) => void;
  onError?: (error: Error, id: string) => void;
} = {};
let deleteMutationState = { isPending: false };
let modelConnections: unknown[] = [];
let modelConnectionsError: Error | null = null;
const refetchModelConnections = vi.fn();
const readConnectionById = vi.fn();
const { navigateMock, queryClientStub } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  // The page tells the saved list when a refused delete turns out to have gone
  // through; these cases stub the SDK, so there is no cache to tell.
  queryClientStub: {
    setQueriesData: vi.fn(),
    invalidateQueries: vi.fn(),
  },
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => queryClientStub,
}));

vi.mock('@kontourai/station-sdk', async () => ({
  StationHttpError: (
    await vi.importActual<typeof import('@kontourai/station-sdk/client')>(
      '@kontourai/station-sdk/client',
    )
  ).StationHttpError,
  ConnectionModelSelectionError: class ConnectionModelSelectionError extends Error {
    modelOptions: Array<{ id: string; name: string; originalId: string }>;

    constructor(
      message: string,
      modelOptions: Array<{ id: string; name: string; originalId: string }>,
    ) {
      super(message);
      this.modelOptions = modelOptions;
    }
  },
  useModelConnectionsQuery: () => ({
    data: modelConnections,
    isLoading: false,
    error: modelConnectionsError,
    refetch: refetchModelConnections,
  }),
  useConnectionsQuery: () => ({ data: [] }),
  useConnectionQuery: () => ({ refetch: readConnectionById }),
  useEngineConnectionsQuery: () => ({ data: [], isLoading: false }),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'station-voice', enabled: false }],
  }),
  useAgentsQuery: () => ({ data: [] }),
  useUsageRollupQuery: () => ({
    data: { rows: [] },
    isLoading: false,
    isError: false,
  }),
  useCheckModelConnectionMutation: () => ({
    mutateAsync: checkAsync,
    isPending: false,
    reset: vi.fn(),
  }),
  useGlobalKnowledgeStatusQuery: () => ({ data: undefined }),
  useCredentialRecoveryQuery: () => ({ data: undefined }),
  useSystemStatusQuery: () => ({
    data: {
      providers: {
        detected: { ollama: true, bedrock: false },
      },
    },
  }),
  useSaveModelConnectionMutation: (options: typeof saveMutationOptions) => {
    saveMutationOptions = options;
    return {
      mutate: saveMutate,
      mutateAsync: saveAsync,
      reset: vi.fn(),
      isPending: saveMutationState.isPending,
    };
  },
  useDeleteModelConnectionMutation: (options: typeof deleteMutationOptions) => {
    deleteMutationOptions = options;
    return { mutate: deleteMutate, isPending: deleteMutationState.isPending };
  },
  useTestModelConnectionMutation: () => ({
    mutate: testMutate,
    mutateAsync: testAsync,
    reset: vi.fn(),
    isPending: false,
  }),
  useAwsProfilesQuery: () => ({
    data: undefined,
    isLoading: true,
    isError: false,
    error: null,
  }),
}));

vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({ data: undefined, isLoading: false }),
  useEngineAccountUsageQuery: () => ({ data: undefined, isLoading: false }),
}));

// This view's list is exercised in ProvidersPage.test.tsx; here the
// subscriptions need no account reads.
vi.mock('../views/providers/useSubscriptionProviders', async () => {
  const rows = await import('../views/providers/provider-rows');
  return {
    useSubscriptionProviders: (
      engines: Parameters<typeof rows.subscriptionProviders>[0],
      models: Parameters<typeof rows.subscriptionProviders>[1],
    ) => ({
      providers: rows.subscriptionProviders(engines, models),
      pending: false,
    }),
  };
});
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
  }),
}));

let acpRegistryData: unknown[] = [];
vi.mock('../hooks/useACPConnections', () => ({
  useACPConnections: () => ({ data: [] }),
  useACPConnectionRegistry: () => ({ data: acpRegistryData }),
}));

vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({ navigate: navigateMock });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { getPathForView } from '../app-shell/routing';
import { navigationStore } from '../contexts/navigation-store';
import { deviceSettingsStore } from '../lib/device-settings-store';
import type { NavigationView } from '../types';
import { ProviderSettingsView } from '../views/ProviderSettingsView';

// The device projection this page now reads. `undefined` is the honest
// default: what a server that has not answered yet returns, where HostAction
// makes no claim about a second machine.
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));

/** A provider's page folds its settings form under Advanced. */
function openAdvanced() {
  fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
}

/** Delete is in the page header's overflow menu, not a labelled button. */
function chooseDeleteProvider() {
  fireEvent.click(
    screen.getByRole('button', { name: 'More provider actions' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete provider' }));
}

function navigateModelView(view: NavigationView) {
  navigationStore.navigate(getPathForView(view)!);
}

function ModelSelectionFromNavigation() {
  const { pathname } = useSyncExternalStore(
    navigationStore.subscribe,
    navigationStore.getSnapshot,
  );
  return (
    <ProviderSettingsView
      selectedProviderId={pathname.split('/')[3]}
      onNavigate={navigateModelView}
    />
  );
}

describe('ProviderSettingsView — Ollama dedup client debounce (#191 R5)', () => {
  const onNavigate = vi.fn();

  beforeEach(() => {
    saveMutate.mockReset();
    testMutate.mockReset();
    deleteMutate.mockReset();
    onNavigate.mockReset();
    navigateMock.mockReset();
    saveMutationState = { isPending: false };
    saveMutationOptions = {};
    deleteMutationOptions = {};
    deleteMutationState = { isPending: false };
    modelConnections = [];
    acpRegistryData = [];
    modelConnectionsError = null;
    refetchModelConnections.mockReset();
    window.localStorage.clear();
    deviceSettingsStore.reloadFromStorage();
    window.history.replaceState({}, '', '/connections/providers');
  });

  test('a detected Ollama is added from Add provider, which opens at its check', () => {
    render(<ProviderSettingsView onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole('button', { name: /Add Ollama/ }));
    expect(navigateMock).toHaveBeenCalledWith(
      '/customize/providers/new?service=ollama',
    );
    // Nothing is created by pressing it: the check comes first.
    expect(saveMutate).not.toHaveBeenCalled();
  });

  test('manages model favorites, visibility, and order on this device', () => {
    modelConnections = [
      {
        id: 'bedrock-prod',
        kind: 'model',
        type: 'bedrock',
        name: 'Bedrock · Prod',
        config: {
          modelOptions: [
            { id: 'sonnet', name: 'Claude Sonnet' },
            { id: 'haiku', name: 'Claude Haiku' },
          ],
        },
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId="bedrock-prod"
        onNavigate={onNavigate}
      />,
    );

    // The per-device model controls are not part of the provider's page: they
    // sit under Advanced until their home in Settings is decided.
    expect(
      screen.queryByRole('button', { name: 'Add Claude Sonnet to favorites' }),
    ).toBeNull();
    openAdvanced();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Add Claude Sonnet to favorites',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Move Claude Sonnet down' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hide Claude Sonnet' }));

    // archive#settings-revamp (archive#1359 convergence): model-picker
    // preferences now live in the registry-driven envelope's
    // `modelPickerPreferences` entry, not the retired
    // `station.device-settings` root.
    const saved = deviceSettingsStore.get('modelPickerPreferences');
    expect(saved.favorites).toContain('bedrock-prod\u001fsonnet');
    expect(saved.hidden).toContain('bedrock-prod\u001fsonnet');
    expect(saved.order).toEqual([
      'bedrock-prod\u001fhaiku',
      'bedrock-prod\u001fsonnet',
    ]);
  });

  // RT-17 — agent delete has always opened a confirm modal; provider delete
  // was a single click that removed the connection and its saved API key from
  // disk with no confirmation of any kind.
  test('provider delete confirms, then leaves a dirty deleted connection without another discard decision', async () => {
    navigationStore.navigate('/customize/providers/anthropic-1');
    onNavigate.mockImplementation((view) => {
      if (view.type === 'connections-models') {
        navigationStore.navigate('/customize/providers');
      }
    });
    modelConnections = [
      {
        id: 'anthropic-1',
        kind: 'model',
        type: 'anthropic',
        name: 'Anthropic',
        config: {},
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId="anthropic-1"
        onNavigate={onNavigate}
      />,
    );

    openAdvanced();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Unsaved name' },
    });
    chooseDeleteProvider();
    expect(deleteMutate).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('Delete provider');
    expect(dialog.textContent).toContain('This cannot be undone.');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(deleteMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByLabelText('Name')).toHaveProperty(
      'value',
      'Unsaved name',
    );
    expect(window.location.pathname).toBe('/customize/providers/anthropic-1');

    chooseDeleteProvider();
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'Delete' })
        .find((button) =>
          button.closest('.station-dialog__footer'),
        ) as HTMLElement,
    );
    expect(deleteMutate).toHaveBeenCalledWith('anthropic-1');

    // The answer does not say nothing was deleted, so the provider is read by
    // its id before the page says it is still there. It is.
    readConnectionById.mockResolvedValue({
      isError: false,
      data: modelConnections[0],
    });
    await act(async () => {
      deleteMutationOptions.onError!(
        new Error('Deletion refused'),
        'anthropic-1',
      );
    });
    expect(
      screen.getByRole('alert', { name: 'The provider was not deleted' })
        .textContent,
    ).toBe("Station didn't delete Anthropic. The provider is still set up.");
    expect(screen.queryByText('Deletion refused')).toBeNull();
    expect(screen.getByLabelText('Name')).toHaveProperty(
      'value',
      'Unsaved name',
    );
    act(() => navigationStore.navigate('/customize/providers'));
    expect(
      screen.getByRole('dialog', { name: 'Unsaved Changes' }),
    ).toBeTruthy();
    expect(window.location.pathname).toBe('/customize/providers/anthropic-1');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Name')).toHaveProperty(
      'value',
      'Unsaved name',
    );

    chooseDeleteProvider();
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'Delete' })
        .find((button) =>
          button.closest('.station-dialog__footer'),
        ) as HTMLElement,
    );
    expect(deleteMutate).toHaveBeenCalledTimes(2);
    act(() => {
      deleteMutationOptions.onSuccess!(undefined, 'anthropic-1');
    });

    expect(window.location.pathname).toBe('/customize/providers');
    expect(
      screen.queryByRole('dialog', { name: 'Unsaved Changes' }),
    ).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  test.each(['success', 'failure'] as const)(
    'a pending deletion %s for another Model preserves the current selection and unsaved draft',
    (outcome) => {
      const first = {
        id: 'anthropic-1',
        kind: 'model',
        type: 'anthropic',
        name: 'First model',
        config: {},
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
      };
      modelConnections = [
        first,
        { ...first, id: 'anthropic-2', name: 'Second model' },
      ];
      navigationStore.navigate('/customize/providers/anthropic-1');
      const view = render(<ModelSelectionFromNavigation />);

      chooseDeleteProvider();
      fireEvent.click(
        screen
          .getAllByRole('button', { name: 'Delete' })
          .find((button) =>
            button.closest('.station-dialog__footer'),
          ) as HTMLElement,
      );
      expect(deleteMutate).toHaveBeenCalledWith('anthropic-1');
      deleteMutationState = { isPending: true };
      view.rerender(<ModelSelectionFromNavigation />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).toBeNull();

      // The page has no list to pick from: the address is the way to another
      // provider, and nothing here was edited yet.
      act(() => navigationStore.navigate('/customize/providers/anthropic-2'));
      view.rerender(<ModelSelectionFromNavigation />);
      expect(window.location.pathname).toBe('/customize/providers/anthropic-2');
      openAdvanced();
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Second model draft' },
      });

      act(() => {
        deleteMutationState = { isPending: false };
        if (outcome === 'success') {
          deleteMutationOptions.onSuccess!(undefined, 'anthropic-1');
        } else {
          deleteMutationOptions.onError!(
            new Error('Old deletion refused'),
            'anthropic-1',
          );
        }
      });

      view.rerender(<ModelSelectionFromNavigation />);
      expect(screen.getByLabelText('Name')).toHaveProperty(
        'value',
        'Second model draft',
      );
      expect(window.location.pathname).toBe('/customize/providers/anthropic-2');
      expect(screen.queryByText('Old deletion refused')).toBeNull();
      act(() => navigationStore.navigate('/customize/providers'));
      expect(
        screen.getByRole('dialog', { name: 'Unsaved Changes' }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(window.location.pathname).toBe('/customize/providers/anthropic-2');
      expect(screen.getByLabelText('Name')).toHaveProperty(
        'value',
        'Second model draft',
      );
    },
  );

  test('an already-saved OpenAI-compatible connection with no server URL cannot be saved until one is entered', () => {
    modelConnections = [
      {
        id: 'compat-broken',
        kind: 'model',
        type: 'openai-compat',
        name: 'OpenAI-Compatible',
        config: { baseUrl: '' },
        enabled: true,
        capabilities: ['llm', 'embedding'],
        status: 'missing_prerequisites',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId="compat-broken"
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();
    const save = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // Save names the field's reason, so a screen reader hears why it is off.
    expect(
      document.getElementById(save.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toBe('A server URL is required to save this connection.');
  });

  test('a saved OpenAI-compatible connection with no server URL can be turned off and saved without one', () => {
    modelConnections = [
      {
        id: 'compat-broken',
        kind: 'model',
        type: 'openai-compat',
        name: 'OpenAI-Compatible',
        config: { baseUrl: '' },
        enabled: true,
        capabilities: ['llm', 'embedding'],
        status: 'missing_prerequisites',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId="compat-broken"
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();
    const save = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement;
    const enabled = screen.getByRole('checkbox', { name: 'Enabled' });
    expect(save.disabled).toBe(true);

    fireEvent.click(enabled);
    const turnOn = 'A server URL is required to turn this connection on.';
    expect(save.disabled).toBe(false);
    expect(
      document.getElementById(
        screen.getByLabelText('Server URL').getAttribute('aria-describedby')!,
      )?.textContent,
    ).toBe(turnOn);

    fireEvent.click(save);
    expect(saveMutate).toHaveBeenCalledOnce();
    const sent = saveMutate.mock.calls[0]?.[0] as {
      connection: { id: string; enabled: boolean; config: { baseUrl: string } };
      isNew: boolean;
    };
    expect(sent.isNew).toBe(false);
    expect(sent.connection).toMatchObject({
      id: 'compat-broken',
      enabled: false,
      config: { baseUrl: '' },
    });

    // Turning it back on needs the address again.
    fireEvent.click(enabled);
    expect(save.disabled).toBe(true);
    expect(
      document.getElementById(
        screen.getByLabelText('Server URL').getAttribute('aria-describedby')!,
      )?.textContent,
    ).toBe('A server URL is required to save this connection.');
  });

  test('defers leaving a provider with unsaved edits until discard is confirmed', () => {
    navigationStore.navigate('/customize/providers/first');
    modelConnections = [
      {
        id: 'first',
        kind: 'model',
        type: 'ollama',
        name: 'First provider',
        config: { baseUrl: 'http://localhost:11434' },
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
      {
        id: 'second',
        kind: 'model',
        type: 'ollama',
        name: 'Second provider',
        config: { baseUrl: 'http://localhost:11435' },
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId="first"
        onNavigate={onNavigate}
      />,
    );

    openAdvanced();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Edited provider' },
    });
    act(() => navigationStore.navigate('/customize/providers'));

    expect(
      screen.getByRole('dialog', { name: 'Unsaved Changes' }),
    ).toBeTruthy();
    expect(window.location.pathname).not.toBe('/customize/providers');

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(window.location.pathname).toBe('/customize/providers');
  });

  test('an ambiguous Ollama catalog becomes an inline model selector', async () => {
    modelConnections = [
      {
        id: 'ollama-local',
        kind: 'model',
        type: 'ollama',
        name: 'Local Ollama',
        config: { baseUrl: 'http://localhost:11434' },
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId="ollama-local"
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();

    const SelectionError = (await import('@kontourai/station-sdk'))
      .ConnectionModelSelectionError;
    act(() => {
      saveMutationOptions.onError?.(
        new SelectionError('Choose which installed Ollama model to use.', [
          { id: 'llama3.2', name: 'Llama 3.2', originalId: 'llama3.2' },
          { id: 'qwen3:30b', name: 'Qwen 3 30B', originalId: 'qwen3:30b' },
        ]),
      );
    });

    expect(
      screen.getByText('Choose which installed Ollama model to use.'),
    ).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Llama 3.2' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Qwen 3 30B' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'qwen3:30b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(saveMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connection: expect.objectContaining({
          config: {
            baseUrl: 'http://localhost:11434',
            defaultModel: 'qwen3:30b',
          },
        }),
      }),
    );
  });

  // TESTS(d): saving a Bedrock connection must
  // persist only the fields the selected authMode uses — a stale apiKey
  // left over from a prior mode switch must never reach the saved config.
  test('saving a profile-mode Bedrock connection omits the unused apiKey field entirely', () => {
    const selectedId = 'bedrock-conn';
    modelConnections = [
      {
        id: selectedId,
        kind: 'model',
        type: 'bedrock',
        name: 'AWS Bedrock',
        config: {
          region: 'us-east-1',
          authMode: 'profile',
          profile: 'work',
          apiKey: 'leftover-from-a-previous-mode',
        },
        enabled: true,
        capabilities: ['llm', 'embedding'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId={selectedId}
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(saveMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connection: expect.objectContaining({
          config: { region: 'us-east-1', authMode: 'profile', profile: 'work' },
        }),
      }),
    );
    const [[savedArgs]] = saveMutate.mock.calls;
    expect(savedArgs.connection.config).not.toHaveProperty('apiKey');
  });

  // Save must be disabled — not merely
  // stripped-on-save — while a profile/api-key mode's required field is
  // still empty.
  test('disables Save for a profile-mode Bedrock connection with no profile chosen yet', () => {
    const selectedId = 'bedrock-conn-incomplete';
    modelConnections = [
      {
        id: selectedId,
        kind: 'model',
        type: 'bedrock',
        name: 'AWS Bedrock',
        config: { region: 'us-east-1', authMode: 'profile' },
        enabled: true,
        capabilities: ['llm', 'embedding'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId={selectedId}
        onNavigate={onNavigate}
      />,
    );

    openAdvanced();
    const saveButton = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);

    fireEvent.click(saveButton);
    expect(saveMutate).not.toHaveBeenCalled();
  });

  test('keeps Save available for a Bedrock connection with a redacted saved API key', () => {
    const selectedId = 'bedrock-saved-key';
    modelConnections = [
      {
        id: selectedId,
        kind: 'model',
        type: 'bedrock',
        name: 'AWS Bedrock',
        config: {
          region: 'us-east-1',
          authMode: 'api-key',
          apiKeyConfigured: true,
        },
        enabled: true,
        capabilities: ['llm', 'embedding'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    render(
      <ProviderSettingsView
        selectedProviderId={selectedId}
        onNavigate={onNavigate}
      />,
    );

    openAdvanced();
    const saveButton = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);
    expect(saveMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connection: expect.objectContaining({
          config: expect.objectContaining({ apiKeyConfigured: true }),
        }),
      }),
    );
  });
});

describe('ProviderSettingsView — server refetch must not clobber edits (#794)', () => {
  const onNavigate = vi.fn();
  const PROVIDER_ID = 'ollama-existing';

  // What the server currently has: no default model chosen yet.
  const storedConnection = () => ({
    id: PROVIDER_ID,
    kind: 'model',
    type: 'ollama',
    name: 'Local Ollama',
    config: { baseUrl: 'http://localhost:11434' },
    enabled: true,
    capabilities: ['llm'],
    status: 'ready',
    prerequisites: [],
    lastCheckedAt: null,
  });

  beforeEach(() => {
    saveMutate.mockReset();
    onNavigate.mockReset();
    saveMutationState = { isPending: false };
    saveMutationOptions = {};
    modelConnections = [storedConnection()];
  });

  test('a provider refetch landing mid-edit does not discard the picked default model', () => {
    const view = render(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();

    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'qwen3:30b' },
    });

    // Test Connection triggers a provider refetch; a background refetch shortly
    // after page load does the same. Either way fresh server data arrives as a
    // new array identity while the field is dirty — and the server copy still
    // has no defaultModel, because the user has not saved yet.
    modelConnections = [storedConnection()];
    view.rerender(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );

    expect(
      (screen.getByLabelText('Default model') as HTMLInputElement).value,
    ).toBe('qwen3:30b');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(saveMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connection: expect.objectContaining({
          config: expect.objectContaining({ defaultModel: 'qwen3:30b' }),
        }),
      }),
    );
  });

  test('a field the user has not touched still picks up server changes', () => {
    const view = render(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();

    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'qwen3:30b' },
    });

    // Only the model was edited. A refetch carrying a rename made elsewhere
    // must land — merging, not freezing the form, is the point.
    modelConnections = [{ ...storedConnection(), name: 'Renamed elsewhere' }];
    view.rerender(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );

    // The Name label carries no htmlFor, so match the input by its value.
    expect(screen.getByDisplayValue('Renamed elsewhere')).toBeTruthy();
    expect(
      (screen.getByLabelText('Default model') as HTMLInputElement).value,
    ).toBe('qwen3:30b');
  });

  test("an edit made while a save is in flight survives that save's own refetch", () => {
    // handleSave snapshots the payload, so anything typed during the round trip
    // was never sent. Clearing the whole dirty set on success would let the
    // save's own invalidation revert it — the same silent drop this file fixes,
    // narrowed to the round-trip window.
    const view = render(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();

    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'qwen3:30b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // Still typing while the request is out.
    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'llama3.2' },
    });

    // The save resolves with only what was submitted, then its refetch lands.
    act(() => {
      saveMutationOptions.onSuccess?.({ id: PROVIDER_ID }, undefined);
    });
    modelConnections = [
      {
        ...storedConnection(),
        config: {
          baseUrl: 'http://localhost:11434',
          defaultModel: 'qwen3:30b',
        },
      },
    ];
    view.rerender(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );

    expect(
      (screen.getByLabelText('Default model') as HTMLInputElement).value,
    ).toBe('llama3.2');
  });

  test('selecting a different provider still re-seeds the form from server data', () => {
    const other = {
      ...storedConnection(),
      id: 'ollama-other',
      name: 'Other Ollama',
      config: { baseUrl: 'http://localhost:11435', defaultModel: 'llama3.2' },
    };
    modelConnections = [storedConnection(), other];

    const view = render(
      <ProviderSettingsView
        selectedProviderId={PROVIDER_ID}
        onNavigate={onNavigate}
      />,
    );
    openAdvanced();
    fireEvent.change(screen.getByLabelText('Default model'), {
      target: { value: 'qwen3:30b' },
    });

    view.rerender(
      <ProviderSettingsView
        selectedProviderId="ollama-other"
        onNavigate={onNavigate}
      />,
    );

    expect(
      (screen.getByLabelText('Default model') as HTMLInputElement).value,
    ).toBe('llama3.2');
  });
});

describe('ProviderSettingsView — a key replaced under Advanced is checked first', () => {
  const onNavigate = vi.fn();
  const NEW_KEY = 'sk-replacement-key-not-real';

  beforeEach(() => {
    saveMutate.mockReset();
    saveAsync.mockReset();
    checkAsync.mockReset();
    testAsync.mockReset();
    saveMutationOptions = {};
    modelConnections = [
      {
        id: 'zai',
        kind: 'model',
        type: 'openai-compat',
        name: 'Z.AI',
        config: {
          baseUrl: 'https://api.z.ai/api/paas/v4',
          apiKeyConfigured: true,
        },
        enabled: true,
        capabilities: ['llm'],
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
      },
    ];
    checkAsync.mockResolvedValue({
      status: 'passed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    saveAsync.mockResolvedValue(modelConnections[0]);
    testAsync.mockResolvedValue({ healthy: true });
  });

  function typeNewKey() {
    render(
      <ProviderSettingsView selectedProviderId="zai" onNavigate={onNavigate} />,
    );
    openAdvanced();
    fireEvent.change(screen.getByLabelText(/^API key/), {
      target: { value: NEW_KEY },
    });
  }

  test('the key is checked, then kept, and the plain save is never used for it', async () => {
    typeNewKey();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    expect(checkAsync).toHaveBeenCalledTimes(1);
    expect(checkAsync.mock.calls[0][0].connection.config.apiKey).toBe(NEW_KEY);
    expect(saveAsync).toHaveBeenCalledTimes(1);
    expect(saveMutate).not.toHaveBeenCalled();
  });

  test('a key the provider refuses is not saved, and the page says so', async () => {
    checkAsync.mockResolvedValue({
      status: 'failed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
    });
    typeNewKey();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    expect(saveAsync).not.toHaveBeenCalled();
    expect(saveMutate).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Z\.AI refused the key\. Nothing was saved\./),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(NEW_KEY);
  });

  test('a key check that fails on a rate limit says Station’s sentence and is not a refused key', async () => {
    checkAsync.mockResolvedValue({
      status: 'failed',
      checkedAt: 'now',
      models: [],
      testMessage: 'not-sent',
      reason:
        'The provider is limiting requests right now. Wait a minute, then try again.',
    });
    typeNewKey();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    expect(saveAsync).not.toHaveBeenCalled();
    const words = screen.getByText(/didn't pass the check/).textContent ?? '';
    expect(words).toContain(
      "Z.AI didn't pass the check. The provider is limiting requests right now. Wait a minute, then try again.",
    );
    expect(words).toMatch(/Nothing was saved\.$/);
    expect(words).not.toContain('refused the key');
    expect(words).not.toContain('It said');
    expect(words).not.toContain('.".');
  });

  test('an edit that does not replace the key saves as it always did, with no check', () => {
    render(
      <ProviderSettingsView selectedProviderId="zai" onNavigate={onNavigate} />,
    );
    openAdvanced();
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Z.AI renamed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(saveMutate).toHaveBeenCalledTimes(1);
    expect(checkAsync).not.toHaveBeenCalled();
  });
});

describe('ProviderSettingsView — a refused or unconfirmed change says what is still true', () => {
  const onNavigate = vi.fn();
  const provider = {
    id: 'zai',
    kind: 'model',
    type: 'openai-compat',
    name: 'Z.AI',
    config: {
      baseUrl: 'https://api.z.ai/api/paas/v4',
      apiKeyConfigured: true,
    },
    enabled: true,
    capabilities: ['llm'],
    status: 'ready',
    prerequisites: [],
    lastCheckedAt: null,
  };

  async function renderSettled() {
    const { StationHttpError } = await import('@kontourai/station-sdk');
    render(
      <ProviderSettingsView selectedProviderId="zai" onNavigate={onNavigate} />,
    );
    openAdvanced();
    return StationHttpError;
  }

  beforeEach(() => {
    saveMutate.mockReset();
    deleteMutate.mockReset();
    onNavigate.mockReset();
    refetchModelConnections.mockReset();
    readConnectionById.mockReset();
    saveMutationOptions = {};
    deleteMutationOptions = {};
    deleteMutationState = { isPending: false };
    modelConnections = [provider];
    modelConnectionsError = null;
  });

  test('a plain edit the Station refused before writing says its saved settings are unchanged, in the Station\u2019s words', async () => {
    const StationHttpError = await renderSettled();
    act(() => {
      saveMutationOptions.onError?.(
        new StationHttpError(400, 'Changing the address needs a new key.', {
          persisted: false,
        }),
      );
    });

    expect(
      screen.getByText(
        'Station refused to save the changes to Z.AI. It said: "Changing the address needs a new key.". Your saved settings are unchanged.',
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('Could not reach Station');
  });

  test('a plain edit that failed without that word keeps the shared failure words', async () => {
    const StationHttpError = await renderSettled();
    act(() => {
      saveMutationOptions.onError?.(new StationHttpError(500, 'Boom'));
    });

    expect(document.body.textContent).not.toContain('Station refused to save');
  });

  /**
   * The person's own route to a delete: the header's More provider actions,
   * then Delete, then the confirmation. The page stays as it opens, with
   * Advanced folded.
   */
  async function renderAndDelete() {
    const { StationHttpError } = await import('@kontourai/station-sdk');
    const view = render(
      <ProviderSettingsView selectedProviderId="zai" onNavigate={onNavigate} />,
    );
    rerenderPage = () =>
      view.rerender(
        <ProviderSettingsView
          selectedProviderId="zai"
          onNavigate={onNavigate}
        />,
      );
    expect(screen.queryByLabelText('Name')).toBeNull();
    chooseDeleteProvider();
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'Delete' })
        .find((button) =>
          button.closest('.station-dialog__footer'),
        ) as HTMLElement,
    );
    expect(deleteMutate).toHaveBeenCalledWith('zai');
    return StationHttpError;
  }

  /** Mounts the page again over whatever the saved list now holds. */
  let rerenderPage = () => {};
  /**
   * The saved list as the Station answers after a delete that errored: a partial
   * read that names the provider under `failures` and leaves it out of the rows.
   * It reaches the mounted page the way a refetch does, as the list's new data.
   */
  async function deliverPartialInventory() {
    modelConnections = [{ ...provider, id: 'other', name: 'Other' }];
    await act(async () => {
      rerenderPage();
    });
  }

  /** What reading the provider by its id answered. */
  const readsAs = {
    stillThere: () =>
      readConnectionById.mockResolvedValue({
        isError: false,
        data: provider,
      }),
    gone: (
      StationHttpError: typeof import('@kontourai/station-sdk').StationHttpError,
    ) =>
      readConnectionById.mockResolvedValue({
        isError: true,
        error: new StationHttpError(404, 'Connection not found'),
      }),
    failed: (
      StationHttpError: typeof import('@kontourai/station-sdk').StationHttpError,
    ) =>
      readConnectionById.mockResolvedValue({
        isError: true,
        error: new StationHttpError(503, 'Service Unavailable'),
      }),
  };

  test('a delete the Station refused, for a provider reading it by id says is still there, quotes the refusal on the page without opening Advanced', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(400, 'Name is locked', {
          persisted: false,
        }),
        'zai',
      );
    });

    expect(readConnectionById).toHaveBeenCalledTimes(1);
    expect(onNavigate).not.toHaveBeenCalled();
    const result = screen.getByRole('alert', {
      name: 'The provider was not deleted',
    });
    expect(result.textContent).toBe(
      'Station didn\'t delete Z.AI. It said: "Name is locked". The provider is still set up.',
    );
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(
      screen.queryByRole('alert', { name: 'The provider was not saved' }),
    ).toBeNull();
  });

  test('a delete the Station refused because another client already deleted the provider returns to Providers with no message', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.gone(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(400, "Connection 'zai' not found.", {
          persisted: false,
        }),
        'zai',
      );
    });

    expect(readConnectionById).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith({ type: 'connections-models' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toContain('still set up');
    expect(document.body.textContent).not.toContain("Connection 'zai'");
  });

  test('a delete the Station refused, when reading the provider by id fails, says it could not confirm, never quotes the reason, and offers Refresh', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.failed(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(400, "Connection 'zai' not found.", {
          persisted: false,
        }),
        'zai',
      );
    });

    expect(onNavigate).not.toHaveBeenCalled();
    const result = screen.getByRole('alert', {
      name: 'The delete could not be confirmed',
    });
    expect(result.textContent).toContain(
      "Station didn't delete Z.AI, and couldn't confirm whether it's still set up. Refresh to check.",
    );
    expect(result.textContent).not.toContain('It said');
    expect(result.textContent).not.toContain('not found');
    expect(
      within(result).getByRole('button', { name: 'Refresh' }),
    ).toBeTruthy();
  });

  test('a refusal quotes only a scrubbed reason, never a path or a credential marker', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(
          409,
          'Cannot remove C:\\Users\\someone\\station\\providers.json apiKey=sk-secretsecretsecret123',
          { persisted: false },
        ),
        'zai',
      );
    });

    const text = screen.getByRole('alert', {
      name: 'The provider was not deleted',
    }).textContent;
    expect(text).toContain("Station didn't delete Z.AI.");
    expect(text).not.toContain('someone');
    expect(text).not.toContain('providers.json');
    expect(text).not.toContain('sk-secretsecret');
  });

  test('a delete whose outcome is unknown, for a provider that reading it by id says is gone, is a delete that went through', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.gone(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(500, 'Could not confirm', {
          code: 'connection_delete_outcome_unknown',
        }),
        'zai',
      );
    });

    expect(readConnectionById).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith({ type: 'connections-models' });
    expect(document.body.textContent).not.toContain('still set up');
    expect(document.body.textContent).not.toContain("couldn't confirm");
  });

  test('a 500 with the provider still there by its id says Station did not delete it, without the 500 text', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(
          500,
          'Station could not confirm whether this provider was deleted.',
          { code: 'connection_delete_outcome_unknown' },
        ),
        'zai',
      );
    });

    expect(onNavigate).not.toHaveBeenCalled();
    const result = screen.getByRole('alert', {
      name: 'The provider was not deleted',
    });
    expect(result.textContent).toBe(
      "Station didn't delete Z.AI. The provider is still set up.",
    );
    expect(result.textContent).not.toContain('Could not confirm');
    expect(result.textContent).not.toContain('could not confirm');
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  test('a transport failure with the provider still there by its id says so, and never quotes the failure', async () => {
    await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(new TypeError('fetch failed'), 'zai');
    });

    const result = screen.getByRole('alert', {
      name: 'The provider was not deleted',
    });
    expect(result.textContent).toBe(
      "Station didn't delete Z.AI. The provider is still set up.",
    );
  });

  test('a 500 whose body carries a path and a credential marker shows neither', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(
          500,
          'ENOENT C:\\Users\\someone\\station\\providers\\zai.json apiKey=sk-secretsecretsecret123',
        ),
        'zai',
      );
    });

    const text = screen.getByRole('alert', {
      name: 'The provider was not deleted',
    }).textContent;
    expect(text).not.toContain('someone');
    expect(text).not.toContain('zai.json');
    expect(text).not.toContain('sk-secretsecret');
    expect(text).not.toContain('ENOENT');
    expect(document.body.textContent).not.toContain('sk-secretsecret');
  });

  const outcomeUnknown500 = (
    StationHttpError: typeof import('@kontourai/station-sdk').StationHttpError,
  ) =>
    new StationHttpError(500, 'Could not confirm', {
      code: 'connection_delete_outcome_unknown',
    });

  test('a delete that errored, then a partial inventory that leaves the provider out, keeps the page and the result: it is read by its id and still there', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(
        outcomeUnknown500(StationHttpError),
        'zai',
      );
    });
    await deliverPartialInventory();

    // The inventory no longer holds it, and the page still does.
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.queryByText("This provider isn't here")).toBeNull();
    expect(
      screen.getByRole('alert', { name: 'The provider was not deleted' })
        .textContent,
    ).toBe("Station didn't delete Z.AI. The provider is still set up.");
    expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();
  });

  test('a delete result no read could settle survives a partial inventory, and Refresh reads the provider by its id again', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.failed(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        outcomeUnknown500(StationHttpError),
        'zai',
      );
    });
    await deliverPartialInventory();

    // Neither the partial inventory nor the 503 reads that followed it say
    // anything about the provider, so the callout stays and so does the page.
    expect(screen.queryByText("This provider isn't here")).toBeNull();
    const alert = screen.getByRole('alert', {
      name: 'The delete could not be confirmed',
    });
    const readsBefore = readConnectionById.mock.calls.length;

    readsAs.stillThere();
    await act(async () => {
      fireEvent.click(within(alert).getByRole('button', { name: 'Refresh' }));
    });

    expect(readConnectionById.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.queryByText("This provider isn't here")).toBeNull();
    expect(
      screen.getByRole('alert', { name: 'The provider was not deleted' })
        .textContent,
    ).toBe("Station didn't delete Z.AI. The provider is still set up.");
  });

  test('Refresh that is again inconclusive keeps the unknown callout and its Refresh button', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.failed(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        outcomeUnknown500(StationHttpError),
        'zai',
      );
    });
    await deliverPartialInventory();
    const readsBefore = readConnectionById.mock.calls.length;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    });

    expect(readConnectionById.mock.calls.length).toBeGreaterThan(readsBefore);
    const alert = screen.getByRole('alert', {
      name: 'The delete could not be confirmed',
    });
    expect(within(alert).getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(screen.queryByText("This provider isn't here")).toBeNull();
  });

  test('Refresh that finds the provider gone by its id completes the delete', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.failed(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        outcomeUnknown500(StationHttpError),
        'zai',
      );
    });
    readsAs.gone(StationHttpError);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    });

    expect(onNavigate).toHaveBeenCalledWith({ type: 'connections-models' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('a visit when the saved list leaves the provider out', () => {
    function visit() {
      modelConnections = [{ ...provider, id: 'other', name: 'Other' }];
      render(
        <ProviderSettingsView
          selectedProviderId="zai"
          onNavigate={onNavigate}
        />,
      );
    }

    test('reads the provider by its id and shows it when that finds it, never the missing-provider message', async () => {
      readsAs.stillThere();
      await act(async () => visit());

      expect(readConnectionById).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("This provider isn't here")).toBeNull();
      expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();
    });

    test("says the provider isn't here only when the read by its id answers 404", async () => {
      const { StationHttpError } = await import('@kontourai/station-sdk');
      readsAs.gone(StationHttpError);
      await act(async () => visit());

      expect(screen.getByText("This provider isn't here")).toBeTruthy();
    });

    test('says it could not read the provider, not that it is gone, when the read by its id fails', async () => {
      const { StationHttpError } = await import('@kontourai/station-sdk');
      readsAs.failed(StationHttpError);
      await act(async () => visit());

      expect(screen.queryByText("This provider isn't here")).toBeNull();
      expect(screen.getByText("Couldn't read this provider")).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    });

    test('shows no missing-provider message while that read is still under way', async () => {
      readConnectionById.mockReturnValue(new Promise(() => {}));
      await act(async () => visit());

      expect(screen.queryByText("This provider isn't here")).toBeNull();
    });
  });

  test('a provider the list held and then dropped is kept, and shown as gone only once its read by id says 404', async () => {
    const { StationHttpError } = await import('@kontourai/station-sdk');
    const view = render(
      <ProviderSettingsView selectedProviderId="zai" onNavigate={onNavigate} />,
    );
    rerenderPage = () =>
      view.rerender(
        <ProviderSettingsView
          selectedProviderId="zai"
          onNavigate={onNavigate}
        />,
      );
    expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();

    let answerFirstRead!: (answer: unknown) => void;
    readConnectionById.mockReturnValueOnce(
      new Promise((resolve) => {
        answerFirstRead = resolve;
      }),
    );
    await deliverPartialInventory();
    // Asked, and not yet answered: the last-known row stays.
    expect(readConnectionById).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("This provider isn't here")).toBeNull();
    expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();

    await act(async () => {
      answerFirstRead({ isError: false, data: provider });
    });
    expect(screen.getByRole('region', { name: 'What uses it' })).toBeTruthy();

    // A new omission is asked again, and a 404 now settles it.
    readsAs.gone(StationHttpError);
    modelConnections = [provider];
    await act(async () => rerenderPage());
    await deliverPartialInventory();
    expect(screen.getByText("This provider isn't here")).toBeTruthy();
  });

  test('a 500 followed by a failed read by id says Station could not confirm the delete, with Advanced folded', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.failed(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(500, 'Could not confirm', {
          code: 'connection_delete_outcome_unknown',
        }),
        'zai',
      );
    });

    expect(onNavigate).not.toHaveBeenCalled();
    const result = screen.getByRole('alert', {
      name: 'The delete could not be confirmed',
    });
    expect(result.textContent).toContain(
      "Station couldn't confirm whether Z.AI was deleted. Refresh to check.",
    );
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(
      screen.queryByRole('alert', { name: 'The provider was not saved' }),
    ).toBeNull();
  });

  test('the could-not-confirm callout has a Refresh button that reads the providers and the provider by its id again', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.failed(StationHttpError);
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(500, 'Could not confirm', {
          code: 'connection_delete_outcome_unknown',
        }),
        'zai',
      );
    });
    refetchModelConnections.mockResolvedValue({
      data: [provider],
      isError: false,
    });
    readsAs.stillThere();

    const alert = screen.getByRole('alert', {
      name: 'The delete could not be confirmed',
    });
    await act(async () => {
      fireEvent.click(within(alert).getByRole('button', { name: 'Refresh' }));
    });

    expect(refetchModelConnections).toHaveBeenCalledTimes(1);
    expect(readConnectionById).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole('alert', {
        name: 'The delete could not be confirmed',
      }),
    ).toBeNull();
  });

  test('a delete the provider survived has no Refresh button', async () => {
    const StationHttpError = await renderAndDelete();
    readsAs.stillThere();
    await act(async () => {
      deleteMutationOptions.onError!(
        new StationHttpError(500, 'Could not confirm'),
        'zai',
      );
    });

    const alert = screen.getByRole('alert', {
      name: 'The provider was not deleted',
    });
    expect(within(alert).queryByRole('button', { name: 'Refresh' })).toBeNull();
  });
});
