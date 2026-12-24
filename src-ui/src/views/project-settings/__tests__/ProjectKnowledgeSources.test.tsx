// @vitest-environment jsdom
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import ProjectKnowledgeSources from '../ProjectKnowledgeSources';

const state = vi.hoisted(() => ({
  roots: [] as KnowledgeStoreRoot[],
  manage: true,
  capabilitiesError: false,
  checkingPermissions: false,
  placeholderPermissions: false,
  create: vi.fn(),
  attach: vi.fn(),
  validate: vi.fn(),
  disconnect: vi.fn(),
}));
const root = {
  id: 'root:acme',
  projectId: 'project-acme',
  scope: { kind: 'project' as const, projectSlug: 'acme' },
  adapterId: 'kit-default-store',
  displayName: 'Notes',
  storeRoot: '/host/notes',
  createdAt: '2026-10-22T00:00:00Z',
};
vi.mock('../../../components/MarkdownFolderRow', () => ({
  MarkdownFolderRow: ({ root }: { root: KnowledgeStoreRoot }) => (
    <span>{root.displayName}</span>
  ),
}));
vi.mock('../ProjectDocumentImport', () => ({
  ProjectDocumentImport: () => null,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useAttachKnowledgeRootProjectMutation: () => ({
    mutateAsync: state.attach,
    reset: vi.fn(),
  }),
  useKnowledgeSourceCapabilitiesQuery: () => ({
    isError: state.capabilitiesError,
    isFetching: state.checkingPermissions,
    isPlaceholderData: state.placeholderPermissions,
    error: new Error('Permissions unavailable'),
    data: {
      canManageSources: state.manage,
      canAttachLegacy: state.manage,
      canCheckHostPaths: state.manage,
    },
    refetch: vi.fn(),
  }),
  useKnowledgeRootsQuery: () => ({ data: state.roots, refetch: vi.fn() }),
  useKnowledgeAdaptersQuery: () => ({
    data: [
      { id: 'kit-default-store', displayName: 'Default store' },
      { id: 'markdown-folder', displayName: 'Markdown folder · read only' },
    ],
  }),
  useCreateKnowledgeRootMutation: () => ({
    mutateAsync: state.create,
    data: root,
  }),
  useValidateKnowledgeRootMutation: () => ({ mutateAsync: state.validate }),
  useDeleteKnowledgeRootMutation: () => ({
    mutateAsync: state.disconnect,
    reset: vi.fn(),
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  state.manage = true;
  state.capabilitiesError = false;
  state.checkingPermissions = false;
  state.placeholderPermissions = false;
  state.roots = [root];
  state.validate.mockResolvedValue({ ok: true });
  state.create.mockResolvedValue(root);
  state.disconnect.mockResolvedValue({ id: root.id });
});
const authority = { apiBase: 'http://station.test', authorityKey: 'a' };

test('editing an existing source invalidates validation before connection', async () => {
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  const path = screen.getByLabelText('Path on the Station host');
  const connect = screen.getByRole('button', { name: 'Connect library' });
  expect(connect.hasAttribute('disabled')).toBe(true);
  fireEvent.change(path, { target: { value: '/host/first' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check library' }));
  await waitFor(() => expect(connect.hasAttribute('disabled')).toBe(false));
  fireEvent.change(path, { target: { value: '/host/second' } });
  expect(connect.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Check library' }));
  await waitFor(() => expect(connect.hasAttribute('disabled')).toBe(false));
  fireEvent.click(connect);
  await waitFor(() =>
    expect(state.create).toHaveBeenCalledWith({
      scope: { kind: 'project', projectSlug: 'acme' },
      expectedProjectId: 'project-acme',
      adapterId: 'kit-default-store',
      storeRoot: '/host/second',
    }),
  );
});

test('sharing a folder names the audience and requires a new check after switching formats', async () => {
  state.create.mockResolvedValue({ ...root, adapterId: 'markdown-folder' });
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  fireEvent.change(screen.getByLabelText('Path on the Station host'), {
    target: { value: '/host/notes' },
  });
  const check = screen.getByRole('button', { name: 'Check library' });
  fireEvent.click(check);
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: 'Connect library' })
        .hasAttribute('disabled'),
    ).toBe(false),
  );
  fireEvent.change(screen.getByLabelText('Library format'), {
    target: { value: 'markdown-folder' },
  });
  expect(
    screen.getByText(/Project members and agents with access/),
  ).toBeTruthy();
  const share = screen.getByRole('button', { name: 'Share folder' });
  expect(share.hasAttribute('disabled')).toBe(true);
  fireEvent.click(check);
  await screen.findByText('Update Station to verify this folder.');
  expect(share.hasAttribute('disabled')).toBe(true);
  state.validate.mockResolvedValueOnce({
    ok: true,
    folderIdentity: 'checked-folder',
  });
  fireEvent.click(check);
  await waitFor(() => expect(share.hasAttribute('disabled')).toBe(false));
  fireEvent.click(share);
  expect(state.create).toHaveBeenCalledWith({
    scope: { kind: 'project', projectSlug: 'acme' },
    expectedProjectId: 'project-acme',
    adapterId: 'markdown-folder',
    expectedFolderIdentity: 'checked-folder',
    storeRoot: '/host/notes',
  });
  await screen.findByText('Connected Notes for read-only search.');
  expect(screen.queryByText(/You can add documents/)).toBeNull();
});

test('a rejected folder share keeps the draft and requires a fresh folder check', async () => {
  state.validate
    .mockResolvedValueOnce({ ok: true, folderIdentity: 'original' })
    .mockResolvedValueOnce({ ok: true, folderIdentity: 'replacement' });
  state.create
    .mockRejectedValueOnce(
      Object.assign(new Error('Folder changed.'), {
        status: 409,
        stationEnvelope: true,
      }),
    )
    .mockResolvedValueOnce({
      ...root,
      adapterId: 'markdown-folder',
      displayName: 'Team notes',
    });
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  fireEvent.change(screen.getByLabelText('Library format'), {
    target: { value: 'markdown-folder' },
  });
  const path = screen.getByLabelText('Path on the Station host');
  const name = screen.getByLabelText('Library name (optional)');
  fireEvent.change(path, { target: { value: '/host/notes' } });
  fireEvent.change(name, { target: { value: 'Team notes' } });
  const check = screen.getByRole('button', { name: 'Check library' });
  const share = screen.getByRole('button', { name: 'Share folder' });
  fireEvent.click(check);
  await screen.findByText(/Folder checked/);
  fireEvent.click(share);
  await screen.findByText('Check the folder again before sharing.');
  expect(state.create).toHaveBeenCalledWith(
    expect.objectContaining({ expectedFolderIdentity: 'original' }),
  );
  expect(share).toHaveProperty('disabled', true);
  expect(screen.queryByText(/Folder checked/)).toBeNull();
  expect(path).toHaveProperty('value', '/host/notes');
  expect(name).toHaveProperty('value', 'Team notes');
  fireEvent.click(share);
  expect(state.create).toHaveBeenCalledTimes(1);
  fireEvent.click(check);
  await screen.findByText(/Folder checked/);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(share);
  await screen.findByText('Connected Team notes for read-only search.');
  expect(state.create).toHaveBeenLastCalledWith(
    expect.objectContaining({
      expectedFolderIdentity: 'replacement',
      storeRoot: '/host/notes',
      displayName: 'Team notes',
    }),
  );
});

test('disconnect confirmation submits the observed root and explains retained files', async () => {
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
  expect(screen.getByText(/Its files stay on the Station host/)).toBeTruthy();
  const buttons = screen.getAllByRole('button', { name: 'Disconnect' });
  fireEvent.click(buttons[buttons.length - 1]);
  await waitFor(() =>
    expect(state.disconnect).toHaveBeenCalledWith({
      rootId: root.id,
      expectedRoot: root,
    }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('legacy attachment confirms member visibility and pins the exact registration and current Project', async () => {
  const legacy = { ...root, projectId: undefined };
  state.roots = [legacy];
  state.attach.mockResolvedValue(root);
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Attach to this Project' }),
  );
  expect(screen.getByText(/Members with view access/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Attach library' }));
  await waitFor(() =>
    expect(state.attach).toHaveBeenCalledWith({
      expectedRoot: legacy,
      projectSlug: 'acme',
      projectId: 'project-acme',
    }),
  );
});

test('an author-private legacy root is not offered for Project attachment', () => {
  state.roots = [
    {
      ...root,
      projectId: undefined,
      readPolicy: { kind: 'author-private', ownerId: 'human:owner' },
    },
  ];
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  expect(
    screen.queryByRole('button', { name: 'Attach to this Project' }),
  ).toBeNull();
  expect(screen.queryByText('Notes')).toBeNull();
});

test('a read-only connection can inspect its source without management actions', () => {
  state.manage = false;
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  expect(screen.getByText('Notes')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Create document library' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check library' })).toBeNull();
  expect(screen.queryByLabelText('Path on the Station host')).toBeNull();
  expect(screen.getByText(/The Station operator manages them/)).toBeTruthy();
  expect(screen.queryByText(root.storeRoot)).toBeNull();
});

test('a refused path has a different message from an unavailable check', async () => {
  state.validate.mockResolvedValueOnce({ ok: false });
  state.validate.mockRejectedValueOnce(new Error('fixture transport error'));
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  fireEvent.click(
    screen.getByText('Connect an existing library on this Station'),
  );
  fireEvent.change(screen.getByLabelText('Path on the Station host'), {
    target: { value: '/work/research-notes' },
  });
  const check = screen.getByRole('button', { name: 'Check library' });
  fireEvent.click(check);
  expect(
    await screen.findByText(/Station can't use this path as a library/),
  ).toBeTruthy();
  fireEvent.click(check);
  expect(
    await screen.findByText("Couldn't check the library path."),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Connect library' }),
  ).toHaveProperty('disabled', true);
});

test('failed fresh permissions withhold cached management controls', () => {
  const view = render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
  state.capabilitiesError = true;
  view.rerender(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check library' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Retry permissions' }),
  ).toBeTruthy();
});

test.each([
  {
    legacy: false,
    action: 'Disconnect',
    title: 'Disconnect this library?',
    confirm: 'Disconnect',
  },
  {
    legacy: true,
    action: 'Attach to this Project',
    title: 'Attach this library?',
    confirm: 'Attach library',
  },
])(
  'an open $confirm confirmation cannot submit after a fresh permission failure',
  ({ legacy, action, title, confirm }) => {
    state.roots = [{ ...root, ...(legacy ? { projectId: undefined } : {}) }];
    const view = render(
      <ProjectKnowledgeSources
        slug="acme"
        projectId="project-acme"
        authority={authority}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: action }));
    const dialog = screen.getByRole('dialog', { name: title });
    state.capabilitiesError = true;
    view.rerender(
      <ProjectKnowledgeSources
        slug="acme"
        projectId="project-acme"
        authority={authority}
      />,
    );
    const submit = within(dialog).getByRole('button', { name: confirm });
    expect(submit.hasAttribute('disabled')).toBe(true);
    expect(
      within(dialog).getByText(/This connection can no longer/),
    ).toBeTruthy();
    fireEvent.click(submit);
    expect(state.attach).not.toHaveBeenCalled();
    expect(state.disconnect).not.toHaveBeenCalled();
  },
);

test.each(['fetching', 'placeholder'])(
  'an open confirmation waits for %s permissions before becoming actionable',
  (status) => {
    const view = render(
      <ProjectKnowledgeSources
        slug="acme"
        projectId="project-acme"
        authority={authority}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    state.checkingPermissions = status === 'fetching';
    state.placeholderPermissions = status === 'placeholder';
    view.rerender(
      <ProjectKnowledgeSources
        slug="acme"
        projectId="project-acme"
        authority={authority}
      />,
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Disconnect this library?',
    });
    expect(
      within(dialog)
        .getByRole('button', { name: 'Disconnect' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      within(dialog).getByText('Checking library permissions…'),
    ).toBeTruthy();
    state.checkingPermissions = false;
    state.placeholderPermissions = false;
    view.rerender(
      <ProjectKnowledgeSources
        slug="acme"
        projectId="project-acme"
        authority={authority}
      />,
    );
    expect(
      within(dialog)
        .getByRole('button', { name: 'Disconnect' })
        .hasAttribute('disabled'),
    ).toBe(false);
  },
);

const folder = { ...root, id: 'root:folder', adapterId: 'markdown-folder' };
test.each([
  { label: 'no libraries', roots: [] },
  { label: 'only read-only folders', roots: [folder] },
])('creates a library for a Project with $label', async ({ roots }) => {
  state.roots = roots;
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  state.create.mockRejectedValueOnce(new Error('fixture refusal'));
  const create = screen.getByRole('button', { name: 'Create library' });
  fireEvent.click(create);
  expect(await screen.findByText("Couldn't create the library.")).toBeTruthy();
  fireEvent.click(create);
  expect(await screen.findByText('Created Notes.')).toBeTruthy();
  expect(screen.queryByText("Couldn't create the library.")).toBeNull();
  const request = {
    scope: { kind: 'project', projectSlug: 'acme' },
    expectedProjectId: 'project-acme',
    adapterId: 'kit-default-store',
  };
  expect(state.create.mock.calls).toEqual([[request], [request]]);
});

test.each([
  { label: 'the Project already has one', roots: [folder, root] },
  { label: 'the connection is read-only', manage: false },
  { label: 'permissions are held over', placeholder: true },
  { label: 'permissions failed', failed: true },
])('withholds Create library when $label', (scenario) => {
  state.roots = scenario.roots ?? [];
  state.manage = scenario.manage ?? true;
  state.placeholderPermissions = scenario.placeholder ?? false;
  state.capabilitiesError = scenario.failed ?? false;
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Create library' })).toBeNull();
});

test('an empty Project tells a read-only viewer who can add a library', () => {
  state.roots = [];
  state.manage = false;
  render(
    <ProjectKnowledgeSources
      slug="acme"
      projectId="project-acme"
      authority={authority}
    />,
  );
  expect(screen.getByText('Knowledge libraries appear here')).toBeTruthy();
  expect(
    screen.getByText('The Station operator can create or connect one.'),
  ).toBeTruthy();
  expect(screen.queryByText(/You can read connected libraries/)).toBeNull();
});
