/**
 * @vitest-environment jsdom
 */
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  roots: { data: undefined as unknown, isError: false },
  canManage: true,
  disconnect: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useKnowledgeRootsQuery: () => mocks.roots,
  useKnowledgeSourceCapabilitiesQuery: () => ({
    isError: false,
    data: { canManageSources: mocks.canManage },
  }),
  useDeleteKnowledgeRootMutation: () => ({
    mutateAsync: mocks.disconnect,
    reset: vi.fn(),
    isPending: false,
    isError: false,
  }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ apiBase: 'http://station.test' }),
}));

const { LeftoverLibraries } = await import('../LeftoverLibraries');

const library = (
  name: string,
  projectSlug: string,
  projectId?: string,
): KnowledgeStoreRoot => ({
  id: `root:${name}`,
  scope: { kind: 'project', projectSlug },
  ...(projectId ? { projectId } : {}),
  adapterId: 'kit-default-store',
  storeRoot: `/station/knowledge/${name}`,
  displayName: name,
  createdAt: '2026-12-01T00:00:00.000Z',
});
const projects = [{ id: 'id-atlas', slug: 'atlas' }];

beforeEach(() => {
  mocks.canManage = true;
  mocks.disconnect.mockReset().mockResolvedValue({});
  mocks.roots = {
    isError: false,
    data: [
      library('Atlas library', 'renamed-since', 'id-atlas'),
      library('Early atlas library', 'atlas'),
      // The name is used again by another Project: the ID decides.
      library('Pier library', 'atlas', 'id-pier'),
      {
        ...library('Personal notes', 'x'),
        scope: { kind: 'personal' },
      },
    ],
  };
});

test('offers Disconnect only for a library whose Project is gone', async () => {
  render(<LeftoverLibraries projects={projects} />);
  expect(
    screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')),
  ).toEqual(['Disconnect Pier library']);
  // The long address is there for whoever asks for it.
  const folder = screen.getByText('/station/knowledge/Pier library');
  expect(folder.closest('details')).toHaveProperty('open', false);
  fireEvent.click(
    screen.getByRole('button', { name: 'Disconnect Pier library' }),
  );
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Its files stay where they are.');
  expect(mocks.disconnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(mocks.disconnect).toHaveBeenCalledWith({
    rootId: 'root:Pier library',
    expectedRoot: expect.objectContaining({ projectId: 'id-pier' }),
  });
});

test('says nothing while the Projects are unknown, or to someone who may not manage sources', () => {
  const view = render(<LeftoverLibraries projects={undefined} />);
  expect(screen.queryByRole('button')).toBeNull();
  mocks.canManage = false;
  view.rerender(<LeftoverLibraries projects={projects} />);
  expect(screen.queryByRole('button')).toBeNull();
});
