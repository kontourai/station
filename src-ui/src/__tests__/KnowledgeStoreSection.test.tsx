/**
 * @vitest-environment jsdom
 */

import type { useValidateKnowledgeRootMutation } from '@kontourai/station-sdk';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as renderUI,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { navigationStore } from '../contexts/navigation-store';

let rootsQueryResult: {
  data?: Array<{
    id: string;
    scope: { kind: 'personal' } | { kind: 'project'; projectSlug: string };
    adapterId: string;
    readPolicy?: { kind: 'author-private'; ownerId: string };
    storeRoot: string;
    displayName: string;
    createdAt: string;
  }>;
  isLoading: boolean;
  isError: boolean;
  error?: unknown;
  refetch: () => void;
};

const copy = vi.fn();
vi.mock('../hooks/useCopyToClipboardToast', () => ({
  useCopyToClipboardToast: () => copy,
}));
let scopedRecall = false;
let capabilitiesFetching = false;
const createRootMutate = vi.fn();
type ValidateRoot = ReturnType<
  typeof useValidateKnowledgeRootMutation
>['mutateAsync'];
const validateRootMutateAsync =
  vi.fn<(input: Parameters<ValidateRoot>[0]) => ReturnType<ValidateRoot>>();
let createRootIsPending = false;
let createRootIsError = false;
let createRootError: unknown;

vi.mock('@kontourai/station-connect', () => ({
  RejectingCredentialStorage: class RejectingCredentialStorage {},
  useConnections: () => ({
    apiBase: 'http://localhost:3141',
    setApiBase: vi.fn(),
    resetToDefault: vi.fn(),
    isCustom: false,
  }),
}));

const navigateMock = vi.fn(
  (...args: Parameters<typeof navigationStore.navigate>) =>
    navigationStore.navigate(...args),
);
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigateMock }),
}));

vi.mock('../views/settings/MemoryErasurePreview', () => ({
  MemoryErasurePreview: () => null,
}));
vi.mock('../views/settings/MemoryReview', () => ({
  MemoryReview: () => null,
}));

vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'scoped-recall', enabled: scopedRecall }],
  }),
  useDeleteKnowledgeRootMutation: () => ({ isPending: false }),
  useKnowledgeSourceCapabilitiesQuery: () => ({
    data: { canManageSources: true, canCheckHostPaths: true },
    isFetching: capabilitiesFetching,
  }),
  useFileSystemBrowseQuery: () => ({ data: undefined }),
  useKnowledgeRootsQuery: () => rootsQueryResult,
  useKnowledgeAdaptersQuery: () => ({
    data: [
      { id: 'kit-default-store', displayName: 'Default store' },
      { id: 'kit-obsidian-store', displayName: 'Obsidian vault' },
      { id: 'markdown-folder', displayName: 'Markdown folder' },
    ],
  }),
  useCreateKnowledgeRootMutation: () => ({
    mutate: createRootMutate,
    isPending: createRootIsPending,
    isError: createRootIsError,
    error: createRootError,
  }),
  useValidateKnowledgeRootMutation: () =>
    useMutation({ mutationFn: validateRootMutateAsync }),
}));

import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { KnowledgeStoreSection } from '../views/settings/KnowledgeStoreSection';

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return renderUI(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

/** The parent registers its dirty state with the real navigation store. */
function GuardedHarness({ dirty }: { dirty: boolean }) {
  const { DiscardModal } = useUnsavedGuard(dirty);
  return (
    <>
      <KnowledgeStoreSection />
      <DiscardModal />
    </>
  );
}

describe('KnowledgeStoreSection', () => {
  test('does not present a private memory root as the ordinary personal store', () => {
    rootsQueryResult.data = [
      {
        id: 'root:memory',
        scope: { kind: 'personal' },
        adapterId: 'corpus-private-memory',
        storeRoot: '/private-memory',
        displayName: 'Private memory',
        createdAt: '2026-01-01T00:00:00Z',
        readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
      },
    ];
    render(<KnowledgeStoreSection />);
    expect(screen.getByText('Personal knowledge is off')).toBeTruthy();
    expect(screen.queryByText('/private-memory')).toBeNull();
  });
  // Past conversations in Knowledge registers this root at startup. It is
  // personal-scoped, read-only and cannot be removed, so it must never stand
  // in for the store a person creates.
  const conversationRoot = {
    id: 'root:conversations',
    scope: { kind: 'personal' as const },
    adapterId: 'conversation-store',
    storeRoot: '/home/data/orchestration.sqlite',
    displayName: 'Conversation history',
    createdAt: '2026-01-01T00:00:00Z',
  };

  test('does not present the conversation history root as the personal store', () => {
    rootsQueryResult.data = [conversationRoot];
    render(<KnowledgeStoreSection />);
    expect(screen.getByText('Personal knowledge is off')).toBeTruthy();
    expect(screen.queryByText('/home/data/orchestration.sqlite')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Create recommended store' }),
    );
    expect(createRootMutate).toHaveBeenCalledWith({
      scope: { kind: 'personal' },
      adapterId: 'kit-default-store',
    });
  });

  test('shows the first ordinary personal store when multiple roots are registered', () => {
    rootsQueryResult.data = [
      conversationRoot,
      {
        id: 'root:personal',
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
        storeRoot: '/home/knowledge/personal',
        displayName: 'Personal knowledge',
        createdAt: '2026-01-02T00:00:00Z',
      },
      {
        id: 'root:personal:2',
        scope: { kind: 'personal' },
        adapterId: 'kit-obsidian-store',
        storeRoot: '/home/knowledge/other',
        displayName: 'Other personal store',
        createdAt: '2026-01-03T00:00:00Z',
      },
    ];
    render(<KnowledgeStoreSection />);
    expect(screen.getByText(/Personal knowledge is on/)).toBeTruthy();
    expect(screen.getByText('/home/knowledge/personal')).toBeTruthy();
    expect(screen.queryByText('/home/data/orchestration.sqlite')).toBeNull();
    expect(screen.queryByText('/home/knowledge/other')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Create recommended store' }),
    ).toBeNull();
  });

  beforeEach(() => {
    scopedRecall = false;
    capabilitiesFetching = false;
    createRootMutate.mockReset();
    validateRootMutateAsync.mockReset();
    createRootIsPending = false;
    createRootIsError = false;
    createRootError = undefined;
    rootsQueryResult = {
      data: [],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
  });

  test('copying a provider command leaves connection and credential entry to the owner', () => {
    scopedRecall = true;
    render(<KnowledgeStoreSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect folder' }));
    fireEvent.click(screen.getByText(/Copy from GitHub/));
    fireEvent.change(screen.getByLabelText('Copy from'), {
      target: { value: 'linear' },
    });
    expect(screen.getByText('LINEAR_API_KEY')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(copy).toHaveBeenCalledWith(
      'station knowledge snapshot linear TEAM-123',
    );
    expect(createRootMutate).not.toHaveBeenCalled();
    expect(validateRootMutateAsync).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Folder on this Station'), {
      target: { value: '/notes' },
    });
    expect(screen.queryByLabelText('Copy from')).toBeNull();
  });

  test('a successful folder check without a directory identity still blocks connection', async () => {
    scopedRecall = true;
    validateRootMutateAsync.mockResolvedValue({ ok: true });
    render(<KnowledgeStoreSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect folder' }));
    fireEvent.change(screen.getByLabelText('Folder on this Station'), {
      target: { value: '/home/notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check folder' }));
    await screen.findByText('Update Station to verify this folder.');
    const connect = screen.getByRole('button', { name: 'Connect read only' });
    expect(connect.hasAttribute('disabled')).toBe(true);
    fireEvent.click(connect);
    expect(createRootMutate).not.toHaveBeenCalled();
  });

  test('connecting a folder keeps its form until it is done, then closes it', async () => {
    scopedRecall = true;
    validateRootMutateAsync.mockResolvedValue({
      ok: true,
      folderIdentity: 'folder-1',
    });
    const view = render(<KnowledgeStoreSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect folder' }));
    fireEvent.change(screen.getByLabelText('Folder on this Station'), {
      target: { value: '/home/notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check folder' }));
    await screen.findByText('Folder found. Ready to connect.');
    const connect = screen.getByRole('button', { name: 'Connect read only' });
    expect(document.activeElement).toBe(connect);
    fireEvent.click(connect);

    // Registering a source refreshes what this connection may manage.
    capabilitiesFetching = true;
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <KnowledgeStoreSection />
      </QueryClientProvider>,
    );
    expect(screen.getByLabelText('Folder on this Station')).toHaveProperty(
      'value',
      '/home/notes',
    );
    act(() => createRootMutate.mock.calls[0][1].onSuccess());
    capabilitiesFetching = false;
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <KnowledgeStoreSection />
      </QueryClientProvider>,
    );
    expect(screen.queryByLabelText('Folder on this Station')).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe('Connect folder'),
    );
  });

  test('shows a loading skeleton while roots are fetching', () => {
    rootsQueryResult = {
      data: undefined,
      isLoading: true,
      isError: false,
      refetch: vi.fn(),
    };
    const { container } = render(<KnowledgeStoreSection />);
    expect(
      container.querySelector('.knowledge-store-section__skeleton'),
    ).toBeTruthy();
  });

  test('shows an error state with retry when the roots query fails', () => {
    const refetch = vi.fn();
    rootsQueryResult = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('network down'),
      refetch,
    };
    render(<KnowledgeStoreSection />);

    expect(screen.getByText("Couldn't load your knowledge store")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('network down')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  // #2708: a refused create shows the error the REAL knowledge fetcher throws
  // for the route's own failure body. `POST /api/knowledge/roots` answers a
  // plain string `error` and no validation `details`
  // (`knowledge-store-routes.ts`). The SDK retains its status and diagnostic;
  // the view uses safe copy when there are no structured validation reasons.
  test('a refused store create keeps safe copy and the SDK diagnostic status', async () => {
    const { createKnowledgeRoot, StationHttpError } = await import(
      '@kontourai/station-sdk/client'
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: false,
            error: 'Unknown adapterId: kit-missing-store',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    createRootError = await createKnowledgeRoot('http://localhost', {
      scope: { kind: 'personal' },
      adapterId: 'kit-missing-store',
    }).catch((caught: unknown) => caught);
    vi.unstubAllGlobals();
    expect(createRootError).toBeInstanceOf(StationHttpError);
    expect(createRootError).toMatchObject({ status: 400 });
    createRootIsError = true;

    render(<KnowledgeStoreSection />);

    expect(
      screen.getByText("Couldn't create your knowledge store"),
    ).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(
      screen.queryByText('Unknown adapterId: kit-missing-store'),
    ).toBeNull();
  });

  test('empty state: creates the default personal knowledge store on click', () => {
    render(<KnowledgeStoreSection />);

    expect(screen.getByText('Personal knowledge is off')).toBeTruthy();
    expect(screen.getByText(/^Optional\./)).toBeTruthy();
    expect(
      screen.getByText(/Nothing is added until you choose it/),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Create recommended store' }),
    );

    expect(createRootMutate).toHaveBeenCalledWith({
      scope: { kind: 'personal' },
      adapterId: 'kit-default-store',
    });
  });

  test('loaded state: shows the existing personal root details', () => {
    rootsQueryResult = {
      data: [
        {
          id: 'root:personal',
          scope: { kind: 'personal' },
          adapterId: 'kit-default-store',
          storeRoot: '/home/user/.station/knowledge/personal',
          displayName: 'Personal knowledge store',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };
    render(<KnowledgeStoreSection />);

    expect(
      screen.getByText('/home/user/.station/knowledge/personal'),
    ).toBeTruthy();
    expect(screen.getByText('Default store')).toBeTruthy();
    expect(screen.getByText(/Personal knowledge is on/)).toBeTruthy();
    expect(screen.queryByText('Personal knowledge is off')).toBeNull();
  });

  test('Obsidian connect flow: renders the adapter reason verbatim on validation failure and never enables Connect', async () => {
    validateRootMutateAsync.mockResolvedValue({
      ok: false,
      reason: 'This folder is empty. Choose your Obsidian vault.',
    });

    render(<KnowledgeStoreSection />);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Connect an existing Obsidian vault instead',
      }),
    );

    fireEvent.change(screen.getByLabelText('Obsidian vault path'), {
      target: { value: '/tmp/empty-dir' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Check folder' }));

    await waitFor(() => {
      expect(
        screen.getByText('This folder is empty. Choose your Obsidian vault.'),
      ).toBeTruthy();
    });

    expect(validateRootMutateAsync.mock.calls.map(([input]) => input)).toEqual([
      {
        adapterId: 'kit-obsidian-store',
        storeRoot: '/tmp/empty-dir',
      },
    ]);
    expect(
      (screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(createRootMutate).not.toHaveBeenCalled();
  });

  test('Obsidian connect flow: enables Connect only after a successful validation of the current path', async () => {
    validateRootMutateAsync.mockResolvedValue({ ok: true });

    render(<KnowledgeStoreSection />);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Connect an existing Obsidian vault instead',
      }),
    );
    fireEvent.change(screen.getByLabelText('Obsidian vault path'), {
      target: { value: '/home/user/vaults/notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check folder' }));

    await waitFor(() => {
      expect(
        (screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(createRootMutate).toHaveBeenCalledWith({
      scope: { kind: 'personal' },
      adapterId: 'kit-obsidian-store',
      storeRoot: '/home/user/vaults/notes',
    });
  });

  // archive#settings-revamp 1.
  describe('unsaved-guard wiring for the "Open Knowledge" cross-link', () => {
    test('navigates to /customize/knowledge when the page is not dirty', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Open Knowledge' }));

      expect(navigateMock).toHaveBeenCalledWith('/customize/knowledge');
      expect(window.location.pathname).toBe('/customize/knowledge');
      expect(screen.queryByText('Unsaved Changes')).toBeNull();
    });

    // The interception is what this section wires; the resume is not. That the
    // Discard button completes the deferred navigation is `useUnsavedGuard`'s
    // own contract, driven in `src-ui/src/__tests__/useUnsavedGuard.test.tsx`
    // -- 'Discard on an intercepted route change completes that navigation'.
    // The route this link carries is pinned by the clean-page case above.
    test('a dirty page intercepts navigation with the discard-confirmation modal instead of silently navigating away', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty />);

      fireEvent.click(screen.getByRole('button', { name: 'Open Knowledge' }));

      expect(window.location.pathname).toBe('/guard-origin');
      expect(screen.getByText('Unsaved Changes')).toBeTruthy();
    });
  });
});
