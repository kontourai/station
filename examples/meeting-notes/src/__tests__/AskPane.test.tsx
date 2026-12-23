/**
 * @vitest-environment jsdom
 */

import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AskPane } from '../AskPane';

const searchImpl = vi.fn();
const readRecord = vi.fn();
const navigateMock = vi.fn();
const roots = vi.fn();

const PERSONAL_ROOT = {
  id: 'root:personal',
  scope: { kind: 'personal' },
  adapterId: 'kit-default-store',
  storeRoot: '/tmp/personal',
  displayName: 'Personal (default store)',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const PROJECT_A_ROOT = {
  id: 'root:proj-a',
  scope: { kind: 'project', projectSlug: 'proj-a' },
  adapterId: 'kit-default-store',
  storeRoot: '/tmp/proj-a',
  displayName: 'Project A',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const PROJECT_B_ROOT = {
  id: 'root:proj-b',
  scope: { kind: 'project', projectSlug: 'proj-b' },
  adapterId: 'kit-default-store',
  storeRoot: '/tmp/proj-b',
  displayName: 'Project B',
  createdAt: '2026-01-01T00:00:00.000Z',
};

// Only the hooks are doubled; the real SDK root-relevance filter decides
// which roots AskPane searches.
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useNavigation: () => ({ selectedProject: 'proj-a', navigate: navigateMock }),
  useKnowledgeRootsQuery: () => ({
    isFetchedAfterMount: true,
    isError: false,
    data: roots(),
  }),
  useKnowledgeRecordQuery: (
    rootId: string,
    recordId: string,
    options?: object,
  ) =>
    useQuery({
      queryKey: [rootId, recordId],
      queryFn: () => readRecord(rootId, recordId),
      staleTime: 300_000,
      ...options,
    }),
  useSearchKnowledgeIndexMutation: () =>
    useMutation({ mutationFn: (input: unknown) => searchImpl(input) }),
}));

function renderAskPane() {
  const client = new QueryClient();
  const view = render(<AskPane />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...view, client };
}

describe('AskPane', () => {
  beforeEach(() => {
    roots.mockReturnValue([PERSONAL_ROOT, PROJECT_A_ROOT, PROJECT_B_ROOT]);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  test('shows the honest empty placeholder before any query is submitted', () => {
    renderAskPane();
    expect(screen.getByText(/Ask about your meetings…/)).toBeTruthy();
  });

  test('previews one matching line and retains the entire original excerpt', async () => {
    const passage = 'The amber kite arrives on Tuesday.';
    const excerpt = [
      'Original SHA-256: example',
      passage,
      '--- END ORIGINAL TEXT ---',
    ].join('\n');
    searchImpl.mockResolvedValue([
      {
        rootId: PERSONAL_ROOT.id,
        recordId: 'plan',
        title: 'Plan',
        excerpt,
        category: 'source-document',
        score: 2,
      },
    ]);
    renderAskPane();
    const query = screen.getByTestId('mn-ask-query');
    fireEvent.change(query, { target: { value: 'AMBER kite' } });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));
    const card = await screen.findByTestId('mn-ask-result');
    const summary = card.querySelector('summary');
    expect(summary?.textContent).toContain(passage);
    expect(summary?.textContent).not.toContain('SHA-256');
    fireEvent.change(query, { target: { value: 'unsent draft' } });
    expect(card.querySelector('summary')?.textContent).toContain(passage);
    fireEvent.click(screen.getByText('Full excerpt'));
    expect(card.querySelector('details')?.open).toBe(true);
    expect(card.querySelector('blockquote')?.textContent).toBe(excerpt);
    expect(readRecord).not.toHaveBeenCalled();
  });

  test.each(['semantic match', 'plan', '.*'])(
    'retains full context without a single literal matching line for %s',
    async (query) => {
      const excerpt = 'Plan A\nPlan B';
      searchImpl.mockResolvedValue([
        {
          rootId: PERSONAL_ROOT.id,
          recordId: 'plan',
          title: 'Plan',
          excerpt,
          category: 'meeting',
          score: 1,
        },
      ]);
      renderAskPane();
      fireEvent.change(screen.getByTestId('mn-ask-query'), {
        target: { value: query },
      });
      fireEvent.click(screen.getByTestId('mn-ask-submit'));
      const card = await screen.findByTestId('mn-ask-result');
      expect(card.querySelector('details')).toBeNull();
      expect(card.querySelector('blockquote')?.textContent).toBe(excerpt);
    },
  );

  test('removing a root clears its excerpt and open source but keeps the question', async () => {
    searchImpl.mockResolvedValue([
      {
        recordId: 'rec_compiled_1',
        rootId: 'root:personal',
        score: 0.874,
        title: 'Weekly sync',
        excerpt: 'We decided to ship K5 this week.',
        category: 'meeting',
      },
    ]);
    readRecord.mockResolvedValue({
      id: 'rec_compiled_1',
      type: 'compiled',
      title: 'Weekly sync',
      body: 'Full compiled note body.',
      category: 'meeting',
    });

    const { rerender } = renderAskPane();

    fireEvent.change(screen.getByTestId('mn-ask-query'), {
      target: { value: 'what did we decide about the roadmap?' },
    });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));

    await waitFor(() => screen.getByTestId('mn-ask-results'));
    expect(screen.getByText('Weekly sync')).toBeTruthy();
    expect(screen.getByText('We decided to ship K5 this week.')).toBeTruthy();
    expect(screen.getByText(/Relevance score: 0.874/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('mn-ask-source-link-rec_compiled_1'));

    await screen.findByText('Full compiled note body.');
    expect(readRecord).toHaveBeenCalledWith('root:personal', 'rec_compiled_1');

    roots.mockReturnValue([PROJECT_A_ROOT]);
    rerender(<AskPane />);
    expect(screen.queryByTestId('mn-ask-detail')).toBeNull();
    expect(screen.queryByTestId('mn-ask-result')).toBeNull();
    expect(
      screen.getByDisplayValue('what did we decide about the roadmap?'),
    ).toBeTruthy();
  });

  test('reopening a source with a refused read hides cached text and allows retry', async () => {
    searchImpl.mockResolvedValue([
      {
        rootId: PERSONAL_ROOT.id,
        recordId: 'plan',
        title: 'Plan',
        excerpt: 'Summary',
        category: 'meeting',
        score: 1,
      },
    ]);
    readRecord
      .mockResolvedValueOnce({ id: 'plan', body: 'Earlier body' })
      .mockRejectedValueOnce(new Error('Access denied'))
      .mockResolvedValueOnce({ id: 'plan', body: 'Current body' });
    renderAskPane();
    fireEvent.change(screen.getByLabelText('Ask about your meetings'), {
      target: { value: 'plan' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const source = await screen.findByRole('button', {
      name: /View source record/,
    });
    fireEvent.click(source);
    await screen.findByText('Earlier body');
    const close = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(close);
    expect(close.closest('li')).toBe(source.closest('li'));
    fireEvent.click(close);
    expect(document.activeElement).toBe(source);
    fireEvent.click(source);
    expect(screen.queryByText('Earlier body')).toBeNull();
    await screen.findByText('Access denied');
    expect(screen.queryByText('Earlier body')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Current body');
  });

  test.each(['removed', 'replaced'])(
    'a %s selected root retires an outstanding search until the user chooses again',
    async (change) => {
      let finish!: (results: unknown[]) => void;
      const pending = new Promise<unknown[]>((resolve) => {
        finish = resolve;
      });
      searchImpl.mockReturnValueOnce(pending).mockResolvedValueOnce([]);
      const { rerender, client } = renderAskPane();
      fireEvent.change(screen.getByLabelText('Search scope'), {
        target: { value: PROJECT_A_ROOT.id },
      });
      fireEvent.change(screen.getByLabelText('Ask about your meetings'), {
        target: { value: 'plan' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
      await waitFor(() =>
        expect(searchImpl).toHaveBeenCalledWith({
          query: 'plan',
          rootIds: [PROJECT_A_ROOT.id],
        }),
      );
      await screen.findByTestId('mn-ask-loading');
      roots.mockReturnValue(
        change === 'removed'
          ? [PERSONAL_ROOT]
          : [
              PERSONAL_ROOT,
              { ...PROJECT_A_ROOT, registrationId: 'replacement' },
            ],
      );
      rerender(<AskPane />);
      finish([
        {
          rootId: PROJECT_A_ROOT.id,
          recordId: 'old',
          score: 1,
          title: 'Old meeting',
          excerpt: 'Retired excerpt',
          category: 'meeting',
        },
      ]);
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(screen.queryByText('Retired excerpt')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Ask' }).hasAttribute('disabled'),
      ).toBe(true);
      fireEvent.change(screen.getByLabelText('Search scope'), {
        target: { value: PERSONAL_ROOT.id },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
      await screen.findByText('No matching excerpts found');
      expect(searchImpl).toHaveBeenLastCalledWith({
        query: 'plan',
        rootIds: [PERSONAL_ROOT.id],
      });
      expect(searchImpl).toHaveBeenCalledTimes(2);
    },
  );

  test('renders an honest NO_EMBEDDER error state with a fix affordance', async () => {
    // #5915: identified by the refusal's stable code, whatever its words.
    searchImpl.mockRejectedValue(
      Object.assign(new Error('No search model is ready.'), {
        status: 400,
        code: 'no_embedding_provider',
      }),
    );

    renderAskPane();

    fireEvent.change(screen.getByTestId('mn-ask-query'), {
      target: { value: 'anything' },
    });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));

    await waitFor(() =>
      expect(screen.getByText('No embedding model configured')).toBeTruthy(),
    );
    expect(screen.getByText(/embedding-capable provider/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open Providers' }));
    expect(navigateMock).toHaveBeenCalledWith('/customize/providers');
  });

  test('a refusal without the no_embedding_provider code is a plain search failure, whatever its words', async () => {
    searchImpl.mockRejectedValue(
      Object.assign(
        new Error('No embedding provider connection is configured'),
        { status: 400, code: 'invalid_query' },
      ),
    );

    renderAskPane();

    fireEvent.change(screen.getByTestId('mn-ask-query'), {
      target: { value: 'anything' },
    });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));

    await waitFor(() => expect(screen.getByText('Search failed')).toBeTruthy());
    expect(screen.queryByText('No embedding model configured')).toBeNull();
  });

  test('renders an honest empty state when a query has zero matching excerpts', async () => {
    searchImpl.mockResolvedValue([]);

    renderAskPane();

    fireEvent.change(screen.getByTestId('mn-ask-query'), {
      target: { value: 'nothing relevant' },
    });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));

    await waitFor(() =>
      expect(screen.getByText('No matching excerpts found')).toBeTruthy(),
    );
  });

  test('scope picker: "All roots" passes every relevant root id; a specific root passes only that id', async () => {
    searchImpl.mockResolvedValue([]);
    renderAskPane();

    // Personal + the active project's root only — root:proj-b is filtered out
    // (R3: never search another project's root).
    expect(screen.queryByText(/Project B/)).toBeNull();

    fireEvent.change(screen.getByTestId('mn-ask-query'), {
      target: { value: 'default scope' },
    });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));

    await waitFor(() =>
      expect(searchImpl).toHaveBeenCalledWith({
        query: 'default scope',
        rootIds: ['root:personal', 'root:proj-a'],
      }),
    );

    fireEvent.change(screen.getByTestId('mn-ask-scope'), {
      target: { value: 'root:proj-a' },
    });
    fireEvent.change(screen.getByTestId('mn-ask-query'), {
      target: { value: 'scoped query' },
    });
    fireEvent.click(screen.getByTestId('mn-ask-submit'));

    await waitFor(() =>
      expect(searchImpl).toHaveBeenCalledWith({
        query: 'scoped query',
        rootIds: ['root:proj-a'],
      }),
    );
  });
});
