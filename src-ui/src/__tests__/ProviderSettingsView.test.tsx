/**
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const saveMutate = vi.fn();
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

vi.mock('@kontourai/station-sdk', () => ({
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
  useEngineConnectionsQuery: () => ({ data: [], isLoading: false }),
  useAgentsQuery: () => ({ data: [] }),
  useCheckModelConnectionMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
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
      isPending: saveMutationState.isPending,
    };
  },
  useDeleteModelConnectionMutation: (options: typeof deleteMutationOptions) => {
    deleteMutationOptions = options;
    return { mutate: deleteMutate, isPending: deleteMutationState.isPending };
  },
  useTestModelConnectionMutation: () => ({
    mutate: testMutate,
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
  const navigation = () => ({ navigate: vi.fn() });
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

  test('the detected-Ollama quickstart button is enabled while no save is in flight', () => {
    render(<ProviderSettingsView onNavigate={onNavigate} />);

    const button = screen.getByRole('button', {
      name: /Add Ollama/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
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
  test('provider delete confirms, then leaves a dirty deleted connection without another discard decision', () => {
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

    act(() => {
      deleteMutationOptions.onError!(
        new Error('Deletion refused'),
        'anthropic-1',
      );
    });
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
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

  // The draft stays on `new` until it is created. It used to navigate to the
  // not-yet-created id the moment a type was picked, which reads fine here —
  // this suite re-renders the SAME component instance — but the app shell
  // remounts a route subtree when the route's identity changes, and the id is
  // part of that identity. In the product that navigation threw the draft
  // away and left a blank pane with no Create button.
  // Public registry listings belong to Add engine's own group, behind its
  // confirm step; the model picker offers only Station's own engines.
  test('Add provider does not offer public registry engines', () => {
    acpRegistryData = [
      { id: 'kiro', name: 'Kiro CLI', command: 'kiro-cli', source: 'core' },
      {
        id: 'stakpak',
        name: 'Stakpak',
        command: 'stakpak',
        source: 'registry',
        detected: true,
      },
    ];
    render(
      <ProviderSettingsView selectedProviderId="new" onNavigate={onNavigate} />,
    );
    expect(screen.getByRole('button', { name: /Kiro CLI/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Stakpak/ })).toBeNull();
  });

  test('continues the deep-linked new selection into a resumable setup draft', async () => {
    render(
      <ProviderSettingsView selectedProviderId="new" onNavigate={onNavigate} />,
    );

    expect(screen.getByRole('heading', { name: 'Add provider' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /LiteLLM/ }));

    expect(
      await screen.findByRole('heading', { name: 'Connect LiteLLM' }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Server URL')).toHaveProperty(
      'value',
      'http://localhost:4000/v1',
    );
    expect(screen.getByText('Setup required')).toBeTruthy();
    expect(screen.getByText('Advanced').parentElement).not.toHaveProperty(
      'open',
      true,
    );
    // The route may move to `new` (a stable identity for a draft) but never
    // to a generated id the server has never heard of — that navigation is
    // what destroyed the draft.
    for (const call of onNavigate.mock.calls) {
      expect(call[0]).toEqual({ type: 'connections-model-edit', id: 'new' });
    }
    expect(saveMutate).not.toHaveBeenCalled();
    expect(testMutate).not.toHaveBeenCalled();
  });

  test('creating the draft posts it under a real id, and the route follows the saved connection', async () => {
    render(
      <ProviderSettingsView selectedProviderId="new" onNavigate={onNavigate} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /LiteLLM/ }));
    await screen.findByRole('heading', { name: 'Connect LiteLLM' });
    await screen.findByRole('heading', { name: 'Connect LiteLLM' });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const created = saveMutate.mock.calls.at(-1)?.[0] as {
      connection: { id: string };
      isNew: boolean;
    };
    expect(created.isNew).toBe(true);
    expect(created.connection.id).not.toBe('new');
    expect(created.connection.id.length).toBeGreaterThan(8);

    act(() => {
      saveMutationOptions.onSuccess?.({ id: created.connection.id }, undefined);
    });
    expect(onNavigate).toHaveBeenCalledWith({
      type: 'connections-model-edit',
      id: created.connection.id,
    });
  });

  test('Create stays unavailable, with the reason, while an OpenAI-compatible connection has no server URL', async () => {
    render(
      <ProviderSettingsView selectedProviderId="new" onNavigate={onNavigate} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /OpenAI-Compatible/ }));
    await screen.findByRole('heading', { name: 'Connect OpenAI-Compatible' });

    const create = screen.getByRole('button', {
      name: 'Create',
    }) as HTMLButtonElement;
    const reason = 'A server URL is required to save this connection.';
    expect(create.disabled).toBe(true);
    expect(create.closest('header')?.textContent).toContain(reason);
    const describedBy = (create.getAttribute('aria-describedby') ?? '').split(
      ' ',
    );
    const fieldReasonId = screen
      .getByLabelText('Server URL')
      .getAttribute('aria-describedby');
    expect(fieldReasonId).toBeTruthy();
    expect(document.getElementById(fieldReasonId!)?.textContent).toBe(reason);
    expect(describedBy).toContain(fieldReasonId);
    fireEvent.click(create);
    expect(saveMutate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: '   ' },
    });
    expect(create.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'http://localhost:8080/v1' },
    });
    expect(create.disabled).toBe(false);
    expect(screen.queryByText(reason)).toBeNull();
    fireEvent.click(create);
    expect(saveMutate).toHaveBeenCalledOnce();
  });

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

  test('disables the detected-Ollama quickstart button while a connection save is pending', () => {
    saveMutationState = { isPending: true };
    render(<ProviderSettingsView onNavigate={onNavigate} />);

    const button = screen.getByRole('button', {
      name: /Add Ollama/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  test('a click on the quickstart button while disabled does not stage another draft (no second onNavigate)', () => {
    saveMutationState = { isPending: true };
    render(<ProviderSettingsView onNavigate={onNavigate} />);

    const button = screen.getByRole('button', { name: /Add Ollama/ });
    fireEvent.click(button);

    expect(onNavigate).not.toHaveBeenCalled();
  });

  test('an ambiguous Ollama catalog becomes an inline model selector', async () => {
    const view = render(<ProviderSettingsView onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Ollama/ }));
    // Quick setup composes the draft and moves the route to `new`, which the
    // app shell does for real; mirror it here, then read the id from what the
    // create posts (the draft's id never appears in a navigation).
    view.rerender(
      <ProviderSettingsView selectedProviderId="new" onNavigate={onNavigate} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const created = saveMutate.mock.calls.at(-1)?.[0] as {
      connection: { id: string };
    };
    expect(created).toBeDefined();
    const selectedId = created.connection.id;
    modelConnections = [
      {
        id: selectedId,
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
    view.rerender(
      <ProviderSettingsView
        selectedProviderId={selectedId}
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
