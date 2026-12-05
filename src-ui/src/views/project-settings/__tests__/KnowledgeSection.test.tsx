/**
 * @vitest-environment jsdom
 */
// archive#242 Knowledge port — asserts the one remaining bespoke
// `knowledge-section__empty` paragraph ("No working directory configured.")
// now renders through the canonical `Empty` primitive. The sibling
// `KnowledgeStoreSubsection` (K5) already composed `Empty`/`ErrorState`/
// `Skeleton` before this port and is asserted here only to confirm its
// pre-existing behavior is untouched.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { navigationStore } from '../../../contexts/navigation-store';

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

const knowledgeMocks = vi.hoisted(() => ({
  scan: vi.fn(),
  save: vi.fn(),
  refetch: vi.fn(),
  docsError: false,
  docs: [] as Array<Record<string, unknown>>,
  workingDirectory: null as string | null,
}));

beforeEach(() => {
  knowledgeMocks.scan.mockReset();
  knowledgeMocks.save.mockReset();
  knowledgeMocks.refetch.mockReset();
  knowledgeMocks.docsError = false;
  knowledgeMocks.docs = [];
  knowledgeMocks.workingDirectory = null;
});

vi.mock('@kontourai/station-sdk', () => ({
  useCreateKnowledgeRootMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
  }),
  useKnowledgeBulkDeleteMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useKnowledgeDeleteMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useKnowledgeDocsQuery: () => ({
    data: knowledgeMocks.docs,
    isError: knowledgeMocks.docsError,
    refetch: knowledgeMocks.refetch,
  }),
  useKnowledgeRootsQuery: () => ({ data: [], isLoading: false, error: null }),
  useKnowledgeSaveMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: knowledgeMocks.save,
    isPending: false,
  }),
  useKnowledgeScanMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: knowledgeMocks.scan,
    isPending: false,
  }),
  useKnowledgeStatusQuery: () => ({ data: undefined }),
  useMigratePreIndexKnowledgeMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    data: undefined,
  }),
  useProjectQuery: () => ({
    data: { workingDirectory: knowledgeMocks.workingDirectory },
  }),
}));

const navigateMock = vi.fn(
  (...args: Parameters<typeof navigationStore.navigate>) =>
    navigationStore.navigate(...args),
);
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: navigateMock }),
}));

import { useUnsavedGuard } from '../../../hooks/useUnsavedGuard';
import { KnowledgeSection } from '../KnowledgeSection';

/** The parent registers its dirty state with the real navigation store. */
function GuardedHarness({ dirty }: { dirty: boolean }) {
  const { DiscardModal } = useUnsavedGuard(dirty);
  return (
    <>
      <KnowledgeSection slug="demo-project" />
      <DiscardModal />
    </>
  );
}

describe('project-settings/KnowledgeSection (#242 shell port)', () => {
  it('renders the no-working-directory state through the canonical Empty component', () => {
    const { container } = render(<KnowledgeSection slug="demo-project" />);
    // The section title stands alone, without an eyebrow restating it.
    expect(container.querySelector('.page-section__eyebrow')).toBeNull();

    // `.empty` is the hook the shared @kontourai/ui Empty primitive renders.
    expect(
      screen.getByText('No working directory configured.').closest('.empty'),
    ).not.toBeNull();
  });

  it('routes store management to the persistent Sources section', () => {
    navigationStore.navigate('/projects/demo-project/edit');
    render(<KnowledgeSection slug="demo-project" />);
    fireEvent.click(screen.getByRole('button', { name: 'Manage sources' }));
    expect(new URL(window.location.href).searchParams.get('section')).toBe(
      'resources',
    );
    expect(
      screen.queryByRole('button', { name: /Create project knowledge store/ }),
    ).toBeNull();
  });

  it('reports document read failures and retries the read', () => {
    knowledgeMocks.docsError = true;
    render(<KnowledgeSection slug="demo-project" />);
    expect(screen.getByText('Could not load documents')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(knowledgeMocks.refetch).toHaveBeenCalledOnce();
  });

  it('does not call the documents a project holds knowledge "from before knowledge stores"', () => {
    knowledgeMocks.docs = [
      { id: 'a', filename: 'a.md', path: 'a.md', chunkCount: 1 },
      { id: 'b', filename: 'b.md', path: 'b.md', chunkCount: 1 },
    ];
    render(<KnowledgeSection slug="demo-project" />);

    expect(
      screen.getByText(
        /This project has 2 documents in its own knowledge folder/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/from before knowledge stores/)).toBeNull();
  });

  it('reports a refused directory scan instead of silently dropping the error', async () => {
    knowledgeMocks.workingDirectory = '/tmp/demo';
    knowledgeMocks.scan.mockRejectedValueOnce(new Error('Index unavailable'));
    render(<KnowledgeSection slug="demo-project" />);
    fireEvent.click(screen.getByRole('button', { name: /Index directory/ }));
    await waitFor(() =>
      expect(screen.getByText('Try again in a moment.')).toBeTruthy(),
    );
    expect(screen.queryByText(/Indexed 0 files/)).toBeNull();
  });

  it('reports files a second scan found unchanged apart from skipped ones', async () => {
    knowledgeMocks.workingDirectory = '/tmp/demo';
    knowledgeMocks.scan.mockResolvedValueOnce({
      indexed: 0,
      alreadyIndexed: 3,
      skipped: 1,
    });
    render(<KnowledgeSection slug="demo-project" />);
    fireEvent.click(screen.getByRole('button', { name: /Index directory/ }));
    expect(
      await screen.findByText(
        'Added 0 files, 3 unchanged, skipped 1 (empty, too large or unreadable).',
      ),
    ).toBeTruthy();
  });

  it('says what a scan refreshed and left out, in exact counts and without a path', async () => {
    knowledgeMocks.workingDirectory = '/tmp/demo';
    knowledgeMocks.scan.mockResolvedValueOnce({
      indexed: 2,
      updated: 1,
      alreadyIndexed: 14,
      skipped: 0,
      ignored: 6,
      unreadableFolders: 1,
      limited: true,
    });
    render(<KnowledgeSection slug="demo-project" />);
    fireEvent.click(screen.getByRole('button', { name: /Index directory/ }));
    const line = await screen.findByText(/^Added 2 files/);
    expect(line.textContent).toContain(
      'Added 2 files, refreshed 1 that changed, 14 unchanged.',
    );
    expect(line.textContent).toContain(
      'Left out 6 files and folders that are hidden, build folders or named in .gitignore.',
    );
    expect(line.textContent).toContain(
      'Left out 1 folder because Station could not use its .gitignore.',
    );
    expect(line.textContent).toContain("Stopped at Station's limit");
    expect(line.textContent).not.toContain('/tmp/demo');
  });

  it.each([
    [
      1,
      1,
      'Left out 1 file or folder that is hidden, a build folder or named in .gitignore.',
      'Left out 1 folder because Station could not use its .gitignore.',
    ],
    [
      4,
      3,
      'Left out 4 files and folders that are hidden, build folders or named in .gitignore.',
      'Left out 3 folders because Station could not use their .gitignore files.',
    ],
  ])(
    'says %i left out and %i unusable .gitignore folders with the right number agreement',
    async (ignored, unreadableFolders, leftOut, unusable) => {
      knowledgeMocks.workingDirectory = '/tmp/demo';
      knowledgeMocks.scan.mockResolvedValueOnce({
        indexed: 1,
        skipped: 0,
        ignored,
        unreadableFolders,
      });
      render(<KnowledgeSection slug="demo-project" />);
      fireEvent.click(screen.getByRole('button', { name: /Index directory/ }));
      const line = await screen.findByText(/^Added 1 file/);
      expect(line.textContent).toContain(leftOut);
      expect(line.textContent).toContain(unusable);
      // "its" belongs to one folder; a plural never takes it.
      if (unreadableFolders > 1)
        expect(line.textContent).not.toMatch(/folders[^.]*\bits\b/);
    },
  );

  it('says how many folders were too deep to read', async () => {
    knowledgeMocks.workingDirectory = '/tmp/demo';
    knowledgeMocks.scan.mockResolvedValueOnce({
      indexed: 1,
      skipped: 0,
      tooDeepFolders: 2,
      limited: true,
    });
    render(<KnowledgeSection slug="demo-project" />);
    fireEvent.click(screen.getByRole('button', { name: /Index directory/ }));
    const line = await screen.findByText(/^Added 1 file/);
    expect(line.textContent).toContain(
      'Left out 2 folders nested too deeply to read.',
    );
  });

  it('reports a failed upload with its filename while continuing the remaining files', async () => {
    knowledgeMocks.save.mockRejectedValueOnce(new Error('Store unavailable'));
    knowledgeMocks.save.mockResolvedValueOnce({});
    const { container } = render(<KnowledgeSection slug="demo-project" />);
    const fileInput = container.querySelector('input[type="file"]')!;
    fireEvent.change(fileInput, {
      target: {
        files: [
          { name: 'failed.md', text: async () => 'First document' },
          { name: 'saved.md', text: async () => 'Second document' },
        ],
      },
    });
    await waitFor(() => {
      expect(
        screen.getByText('failed.md: Try again in a moment.'),
      ).toBeTruthy();
    });
    expect(knowledgeMocks.save).toHaveBeenCalledTimes(2);
    expect(knowledgeMocks.save).toHaveBeenLastCalledWith({
      filename: 'saved.md',
      content: 'Second document',
    });
  });

  // archive#settings-revamp 1.
  describe('unsaved-guard wiring for the cross-links', () => {
    it('"Open Settings → Your knowledge" navigates with the section param when the page is not dirty', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty={false} />);

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Open Settings → Your knowledge',
        }),
      );

      expect(navigateMock).toHaveBeenCalledWith('/settings', {
        view: 'knowledge',
        highlight: 'personal-knowledge-store',
      });
      expect(window.location.pathname).toBe('/settings');
      expect(screen.queryByText('Unsaved Changes')).toBeNull();
    });

    it('"Open Knowledge" navigates to /customize/knowledge when the page is not dirty', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty={false} />);

      fireEvent.click(screen.getByRole('button', { name: 'Open Knowledge' }));

      expect(navigateMock).toHaveBeenCalledWith('/customize/knowledge');
      expect(window.location.pathname).toBe('/customize/knowledge');
      expect(screen.queryByText('Unsaved Changes')).toBeNull();
    });

    // The interception is what this section wires; the resume is not. That the
    // Discard button settles the deferred navigation to its target is
    // `useUnsavedGuard`'s own contract, driven end to end in
    // `src-ui/src/__tests__/useUnsavedGuard.test.tsx` -- 'Discard on an
    // intercepted route change completes that navigation', which clicks a
    // real Discard and asserts the browser reached the target path.
    // The route this link carries is pinned by the clean-page case above.
    it('a dirty page intercepts the My-knowledge-store link with the discard-confirmation modal instead of silently navigating away', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty />);

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Open Settings → Your knowledge',
        }),
      );

      expect(window.location.pathname).toBe('/guard-origin');
      expect(screen.getByText('Unsaved Changes')).toBeTruthy();
    });

    it('a dirty page intercepts the Knowledge-infrastructure link with the discard-confirmation modal instead of silently navigating away', () => {
      navigationStore.navigate('/guard-origin');
      navigateMock.mockClear();
      render(<GuardedHarness dirty />);

      fireEvent.click(screen.getByRole('button', { name: 'Open Knowledge' }));

      expect(window.location.pathname).toBe('/guard-origin');
      expect(screen.getByText('Unsaved Changes')).toBeTruthy();
    });
  });
});
