/**
 * @vitest-environment jsdom
 */
// Scoped recall adds search and personal note setup to the index status page.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { navigationStore } from '../contexts/navigation-store';

let connectionsQueryData: unknown[] = [];
let connectionsQueryState: Record<string, unknown> = {};
let knowledgeStatusQueryState: Record<string, unknown> = {};
let projectsData: Array<{ slug: string; name: string }> = [];
let scopedRecall = false;
let rootsQuery: Record<string, unknown> = {};

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'scoped-recall', enabled: scopedRecall }],
  }),
  useKnowledgeRootsQuery: () => rootsQuery,
  useKnowledgeSourceCapabilitiesQuery: () => ({
    data: { canManageSources: false },
  }),
  useCreateKnowledgeRootMutation: () => ({}),
  useDeleteKnowledgeRootMutation: () => ({}),
  useConnectionsQuery: () => ({
    data: connectionsQueryData,
    refetch: vi.fn(),
    ...connectionsQueryState,
  }),
  useGlobalKnowledgeStatusQuery: () => ({
    data: undefined,
    refetch: vi.fn(),
    ...knowledgeStatusQueryState,
  }),
  useSaveModelConnectionMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useTestVectorDbConnectionMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({ data: projectsData }),
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    navigate: navigationStore.navigate.bind(navigationStore),
  }),
}));

vi.mock('../hooks/useCloseShortcut', () => ({
  useCloseShortcut: vi.fn(),
}));

import { KnowledgeConnectionView } from '../views/KnowledgeConnectionView';

const ollamaEmbedding = {
  id: 'ollama-embed',
  kind: 'model',
  type: 'ollama',
  name: 'Ollama',
  enabled: true,
  capabilities: ['embedding'],
  config: { model: 'nomic-embed-text' },
  status: 'ready',
  prerequisites: [],
  lastCheckedAt: null,
};

const builtInStore = {
  id: 'lancedb-builtin',
  kind: 'model',
  type: 'lancedb',
  name: 'Built-in Vector Store',
  enabled: true,
  capabilities: ['vectordb'],
  config: { dataDir: '/data/lancedb' },
  status: 'ready',
  prerequisites: [],
  lastCheckedAt: null,
};

/** A status read the way the server answers it, with search on. */
function searchOnStatus(stats: Record<string, unknown> = {}) {
  return {
    data: {
      vectorDb: {
        id: 'lancedb-builtin',
        name: 'Station built-in',
        type: 'lancedb',
        enabled: true,
      },
      embedding: {
        id: 'ollama-embed',
        name: 'Ollama',
        type: 'ollama',
        enabled: true,
      },
      stats: {
        totalDocuments: 40,
        totalChunks: 1204,
        projectCount: 4,
        indexedProjectCount: 3,
        lastIndexedAt: new Date(Date.now() - 8 * 60_000).toISOString(),
        lastIndexedProjectName: 'Acme Web',
        ...stats,
      },
    },
  };
}

describe('KnowledgeConnectionView (customize-14)', () => {
  beforeEach(() => {
    navigationStore.navigate('/customize/knowledge');
    connectionsQueryData = [];
    connectionsQueryState = {};
    knowledgeStatusQueryState = {};
    projectsData = [];
    scopedRecall = false;
    rootsQuery = {};
  });

  it('renders no page header of its own: the frame owns it', () => {
    knowledgeStatusQueryState = searchOnStatus();
    const { container } = render(<KnowledgeConnectionView />);

    expect(container.querySelector('.page__header')).toBeNull();
    expect(container.querySelector('h1')).toBeNull();
  });

  // Change 1: one status, "Agents can search your files · On".
  it('says in one status that agents can search your files, and that it is on', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();

    render(<KnowledgeConnectionView />);

    const heading = screen.getByRole('heading', {
      name: /Agents can search your files/,
    });
    expect(within(heading).getByText('On')).toBeTruthy();
    expect(screen.queryByText('Off')).toBeNull();
  });

  it('says search is off, with its one next step, when no model makes embeddings', () => {
    knowledgeStatusQueryState = {
      data: {
        vectorDb: null,
        embedding: null,
        stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
      },
    };

    render(<KnowledgeConnectionView />);

    const heading = screen.getByRole('heading', {
      name: /Agents can search your files/,
    });
    expect(within(heading).getByText('Off')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Choose a search model' }),
    );
    expect(window.location.pathname).toBe('/customize/providers');
    expect(screen.getByText('If search is off')).toBeTruthy();
  });

  // A model that can make embeddings but has no server URL is not "never
  // chosen": the page names it, says it is not ready, and offers to fix it.
  it('names the search model that is not ready, and offers to fix it instead of choosing one', () => {
    connectionsQueryData = [
      {
        ...ollamaEmbedding,
        id: 'no-address',
        type: 'openai-compat',
        name: 'Office embeddings',
        config: { baseUrl: '' },
      },
    ];
    knowledgeStatusQueryState = {
      data: {
        vectorDb: null,
        embedding: null,
        stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
      },
    };

    render(<KnowledgeConnectionView />);

    const heading = screen.getByRole('heading', {
      name: /Agents can search your files/,
    });
    expect(within(heading).getByText('Off')).toBeTruthy();
    expect(
      screen.getByText(
        "No search model is ready, so search is off. Office embeddings can't be used until it's fixed.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Search model').nextElementSibling?.textContent,
    ).toBe('Office embeddings · Not ready');
    expect(screen.queryByText(/None chosen/)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Choose a search model' }),
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Fix search model' }));
    expect(window.location.pathname).toBe('/customize/providers/no-address');
  });

  // Change 2: the search model, the indexed count and the last update.
  it('shows the search model, how much is indexed from how many projects, and the last update', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();

    render(<KnowledgeConnectionView />);

    expect(screen.getByText('nomic-embed-text')).toBeTruthy();
    expect(screen.getByText(/1,?204 pieces/)).toBeTruthy();
    expect(screen.getByText(/from 3 projects/)).toBeTruthy();
    expect(screen.getByText(/8m ago|8 min ago/)).toBeTruthy();
    expect(screen.getByText(/Acme Web/)).toBeTruthy();
  });

  it('counts only the projects that hold indexed files, never every project', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus({
      projectCount: 9,
      indexedProjectCount: 1,
    });

    render(<KnowledgeConnectionView />);

    expect(screen.getByText(/from 1 project\b/)).toBeTruthy();
    expect(screen.queryByText(/9 projects/)).toBeNull();
  });

  // Nothing indexed is said once: "Nothing yet", with no row for a time that
  // does not exist and no "from 0 projects".
  it('says nothing was indexed once, with no time and no zeros', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus({
      totalChunks: 0,
      indexedProjectCount: 0,
      lastIndexedAt: null,
      lastIndexedProjectName: null,
    });

    render(<KnowledgeConnectionView />);

    expect(screen.getByText('Nothing yet')).toBeTruthy();
    expect(screen.queryByText('Last updated')).toBeNull();
    expect(screen.queryByText(/Nothing indexed yet/)).toBeNull();
    expect(screen.queryByText(/from 0/)).toBeNull();
    expect(screen.queryByText(/0 pieces/)).toBeNull();
  });

  it('says nothing was indexed when the status carries no counts at all', () => {
    knowledgeStatusQueryState = {
      data: { vectorDb: null, embedding: null, stats: undefined },
    };

    render(<KnowledgeConnectionView />);

    expect(screen.getByText('Nothing yet')).toBeTruthy();
    expect(screen.queryByText('Last updated')).toBeNull();
  });

  it('shows pieces without "from 0 projects" when only personal notes are indexed', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus({
      totalChunks: 12,
      indexedProjectCount: 0,
    });

    render(<KnowledgeConnectionView />);

    expect(screen.getByText(/12 pieces/)).toBeTruthy();
    expect(screen.queryByText(/from/)).toBeNull();
  });

  it('does not claim search is off while the status is loading or failed', () => {
    knowledgeStatusQueryState = { isLoading: true };
    const { rerender } = render(<KnowledgeConnectionView />);
    expect(screen.queryByText('Off')).toBeNull();
    expect(screen.queryByText('On')).toBeNull();

    knowledgeStatusQueryState = { isError: true };
    rerender(<KnowledgeConnectionView />);
    expect(screen.getByText("Couldn't load Knowledge.")).toBeTruthy();
    expect(screen.queryByText('Off')).toBeNull();
  });

  it('offers one setup link once the first search has no eligible sources', () => {
    scopedRecall = true;
    knowledgeStatusQueryState = searchOnStatus();
    rootsQuery = { isPending: true };
    const { rerender } = render(<KnowledgeConnectionView />);
    const search = within(
      screen.getByRole('region', { name: 'Search sources' }),
    );
    expect(search.queryByRole('link')).toBeNull();
    rootsQuery = { isError: true };
    rerender(<KnowledgeConnectionView />);
    expect(search.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(search.queryByRole('link')).toBeNull();
    rootsQuery = {
      data: [{ adapterId: 'conversation-store', registrationId: 'chats' }],
    };
    rerender(<KnowledgeConnectionView />);
    const setup = search.getByRole('link', { name: 'Connect a source' });
    expect(screen.getAllByRole('link')).toEqual([setup]);
    expect(search.queryByRole('button', { name: 'Refresh' })).toBeNull();
    fireEvent.click(setup);
    expect(window.location.pathname + window.location.search).toBe(
      '/settings?view=knowledge&highlight=personal-knowledge-store',
    );
  });

  it('links to each project and Your knowledge without setup actions when Scoped recall is off', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();
    projectsData = [
      { slug: 'acme-web', name: 'Acme Web' },
      { slug: 'notes-api', name: 'Notes API' },
    ];

    render(<KnowledgeConnectionView />);

    const group = screen.getByRole('region', { name: 'What gets searched' });
    expect(
      within(group)
        .getByRole('link', { name: 'Acme Web' })
        .getAttribute('href'),
    ).toBe('/projects/acme-web/settings?section=knowledge');
    expect(
      within(group)
        .getByRole('link', { name: 'Notes API' })
        .getAttribute('href'),
    ).toBe('/projects/notes-api/settings?section=knowledge');
    expect(
      within(group)
        .getByRole('link', { name: 'Open in Settings' })
        .getAttribute('href'),
    ).toBe('/settings?view=knowledge&highlight=personal-knowledge-store');

    expect(screen.queryByRole('button', { name: /^Add\b/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Search sources' })).toBeNull();
    expect(screen.queryByText(/Add a knowledge source/)).toBeNull();
    expect(screen.queryByText(/Knowledge infrastructure/)).toBeNull();
  });

  // The thirteenth project and every one after it has a link too: the rest are
  // behind "Show all N", expanded in place, not an inert "N more".
  it('reaches every project: twelve links, then Show all N, which lists the rest in place', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();
    projectsData = Array.from({ length: 15 }, (_, index) => ({
      slug: `project-${index + 1}`,
      name: `Project ${index + 1}`,
    }));

    render(<KnowledgeConnectionView />);

    const group = screen.getByRole('region', { name: 'What gets searched' });
    expect(
      within(group).getByRole('link', { name: 'Project 12' }),
    ).toBeTruthy();
    expect(
      within(group).queryByRole('link', { name: 'Project 13' }),
    ).toBeNull();
    expect(within(group).queryByText('3 more')).toBeNull();

    fireEvent.click(within(group).getByRole('button', { name: 'Show all 15' }));

    expect(
      within(group)
        .getByRole('link', { name: 'Project 15' })
        .getAttribute('href'),
    ).toBe('/projects/project-15/settings?section=knowledge');
    expect(
      within(group).queryByRole('button', { name: /Show all/ }),
    ).toBeNull();
  });

  it('offers no Show all while every project already has its link', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();
    projectsData = Array.from({ length: 12 }, (_, index) => ({
      slug: `project-${index + 1}`,
      name: `Project ${index + 1}`,
    }));

    render(<KnowledgeConnectionView />);

    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  // jsdom draws no CSS, so the two one-off rules the design pinned are read
  // from the stylesheet itself: the aside's notes sit at the page's small size,
  // and a link is a touch target on touch screens, not a fixed 44px everywhere.
  it('sets its notes at the same size and gives links a touch target, not a fixed height', () => {
    const css = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../views/KnowledgeConnectionView.css',
      ),
      'utf8',
    );
    const rule = (selector: string) =>
      css.match(
        new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`),
      )?.[1] ?? '';

    expect(rule('.knowledge-status__quiet-block')).toContain(
      'font-size: var(--k-text-sm)',
    );
    expect(rule('.knowledge-status__link')).toContain(
      'min-block-size: var(--touch-target-min, 0px)',
    );
    expect(rule('.knowledge-status__link')).not.toMatch(/min-height:\s*44px/);
  });

  // Change 4: the vector database sits behind Advanced.
  it('keeps the vector database behind Advanced, closed by default', () => {
    connectionsQueryData = [ollamaEmbedding, builtInStore];
    knowledgeStatusQueryState = searchOnStatus();

    render(<KnowledgeConnectionView />);

    expect(screen.queryByLabelText('Data directory')).toBeNull();
    const toggle = screen.getByRole('button', { name: /^Advanced/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(
      (screen.getByLabelText('Data directory') as HTMLInputElement).value,
    ).toBe('/data/lancedb');
  });

  // The summary is cut off at 390px when it carries the store's name, so the
  // first row inside names the store and the summary does not.
  it('keeps the store’s name out of the closed Advanced summary and shows it once Advanced is open', () => {
    connectionsQueryData = [ollamaEmbedding, builtInStore];
    knowledgeStatusQueryState = searchOnStatus();

    render(<KnowledgeConnectionView />);

    const toggle = screen.getByRole('button', { name: /^Advanced/ });
    expect(toggle.textContent).toBe('Advanced · where the index is stored');
    expect(screen.queryByText('Built-in Vector Store')).toBeNull();
    expect(screen.queryByText('Station built-in')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Advanced · where the index is stored');
    expect(screen.getByText('Built-in Vector Store')).toBeTruthy();
  });

  it('reads the built-in store from the status payload when no connection record backs it', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();

    render(<KnowledgeConnectionView />);
    expect(screen.queryByText('Station built-in')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Advanced/ }));

    expect(screen.getByText('Station built-in')).toBeTruthy();
    expect(screen.getByText(/Station manages it/)).toBeTruthy();
    expect(screen.queryByLabelText('Data directory')).toBeNull();
  });

  it('waits for the index store and never substitutes a different saved connection', () => {
    connectionsQueryData = [{ ...builtInStore, id: 'other-store' }];
    knowledgeStatusQueryState = { isLoading: true };
    const { rerender } = render(<KnowledgeConnectionView />);
    fireEvent.click(screen.getByRole('button', { name: /^Advanced/ }));
    expect(
      screen.getByRole('status', { name: 'Loading index storage' }),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Data directory')).toBeNull();

    knowledgeStatusQueryState = { isError: true };
    rerender(<KnowledgeConnectionView />);
    expect(screen.getByText("Couldn't load index storage")).toBeTruthy();
    expect(screen.queryByLabelText('Data directory')).toBeNull();

    knowledgeStatusQueryState = searchOnStatus();
    rerender(<KnowledgeConnectionView />);
    expect(screen.getByText('Station built-in')).toBeTruthy();
    expect(screen.queryByLabelText('Data directory')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Test connection' }),
    ).toBeNull();
  });

  it('a dirty data-directory edit intercepts navigation with the discard confirmation instead of silently navigating away', () => {
    connectionsQueryData = [ollamaEmbedding, builtInStore];
    knowledgeStatusQueryState = searchOnStatus();
    render(<KnowledgeConnectionView />);
    fireEvent.click(screen.getByRole('button', { name: /^Advanced/ }));

    fireEvent.change(screen.getByLabelText('Data directory'), {
      target: { value: '/data/lancedb-edited' },
    });
    fireEvent.click(screen.getByRole('link', { name: 'Open in Settings' }));

    expect(window.location.pathname).toBe('/customize/knowledge');
    expect(screen.getByText('Unsaved Changes')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(window.location.pathname).toBe('/settings');
    expect(new URLSearchParams(window.location.search).get('view')).toBe(
      'knowledge',
    );
  });
});
