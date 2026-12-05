/**
 * @vitest-environment jsdom
 */
// Knowledge is one status page (customize-14): whether agents can search, the
// search model, what is indexed and when, where each kind of knowledge is set
// up, and the index's store behind Advanced. It adds nothing.

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { navigationStore } from '../contexts/navigation-store';

let connectionsQueryData: unknown[] = [];
let connectionsQueryState: Record<string, unknown> = {};
let knowledgeStatusQueryState: Record<string, unknown> = {};
let projectsData: Array<{ slug: string; name: string }> = [];

vi.mock('@kontourai/station-sdk', () => ({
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
  useProjectsQuery: () => ({ data: projectsData }),
  useSaveModelConnectionMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useTestVectorDbConnectionMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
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
        name: 'Station Built-In',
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

  it('says nothing was indexed rather than inventing a time', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus({
      totalChunks: 0,
      indexedProjectCount: 0,
      lastIndexedAt: null,
      lastIndexedProjectName: null,
    });

    render(<KnowledgeConnectionView />);

    expect(screen.getByText(/0 pieces/)).toBeTruthy();
    expect(screen.getByText('Nothing indexed yet')).toBeTruthy();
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

  // Change 3: what gets searched links to each project and to Settings, and
  // there is no "Add knowledge source" button.
  it('links to each project and to Your knowledge in Settings, and offers nothing to add', () => {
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
    ).toBe('/projects/acme-web/edit?section=knowledge');
    expect(
      within(group)
        .getByRole('link', { name: 'Notes API' })
        .getAttribute('href'),
    ).toBe('/projects/notes-api/edit?section=knowledge');
    expect(
      within(group)
        .getByRole('link', { name: 'Open in Settings' })
        .getAttribute('href'),
    ).toBe('/settings?view=knowledge&highlight=personal-knowledge-store');

    expect(screen.queryByRole('button', { name: /^Add\b/ })).toBeNull();
    expect(screen.queryByText(/Add a knowledge source/)).toBeNull();
    expect(screen.queryByText(/Knowledge infrastructure/)).toBeNull();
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

  it('reads the built-in store from the status payload when no connection record backs it', () => {
    connectionsQueryData = [ollamaEmbedding];
    knowledgeStatusQueryState = searchOnStatus();

    render(<KnowledgeConnectionView />);
    fireEvent.click(screen.getByRole('button', { name: /^Advanced/ }));

    expect(screen.getByText('Station Built-In')).toBeTruthy();
    expect(screen.getByText(/Station manages it/)).toBeTruthy();
    expect(screen.queryByLabelText('Data directory')).toBeNull();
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
