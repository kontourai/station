// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import type {
  KnowledgeDocumentImportReceipt,
  KnowledgeStoreRoot,
} from '@kontourai/station-contracts/knowledge-store';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { navigationStore } from '../../../contexts/navigation-store';
import { ProjectDocumentImport } from '../ProjectDocumentImport';

const state = vi.hoisted(() => ({
  upload: vi.fn(),
  uploading: false,
  resume: vi.fn(),
  refetch: vi.fn(),
  readReceipt: vi.fn(),
  data: undefined as KnowledgeDocumentImportReceipt | undefined,
  error: false,
  fetching: false,
  placeholder: false,
}));
vi.mock('@kontourai/station-sdk', () => ({
  useImportKnowledgeDocumentsMutation: () => ({
    mutateAsync: state.upload,
    isPending: state.uploading,
  }),
  useResumeKnowledgeDocumentImportMutation: () => ({
    mutateAsync: state.resume,
  }),
  useKnowledgeDocumentImportQuery: (...args: unknown[]) => {
    state.readReceipt(...args);
    return {
      data: state.data,
      isError: state.error,
      isFetching: state.fetching,
      isPlaceholderData: state.placeholder,
      refetch: state.refetch,
    };
  },
}));
const authority = { apiBase: 'http://station.test', authorityKey: 'person-a' };
const root: KnowledgeStoreRoot = {
  id: 'root:research',
  scope: { kind: 'project', projectSlug: 'research' },
  projectId: 'project-research',
  registrationId: '11111111-1111-4111-8111-111111111111',
  adapterId: 'kit-default-store',
  storeRoot: '/test/store',
  displayName: 'Research',
  createdAt: '2026-10-22T00:00:00Z',
};
const key = `station.document-import:${JSON.stringify([authority.apiBase, authority.authorityKey, root.projectId])}`;
const props = {
  projectId: root.projectId!,
  roots: [root],
  authority,
  canManage: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  state.data = undefined;
  state.uploading = false;
  state.error = state.fetching = state.placeholder = false;
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function file(text: string, name = 'research.md') {
  const bytes = new TextEncoder().encode(text);
  const file = new File([text], name, { type: 'text/markdown' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer,
  });
  return file;
}
function saved() {
  localStorage.setItem(
    key,
    JSON.stringify({
      requestId: '22222222-2222-4222-8222-222222222222',
      rootId: root.id,
      registrationId: root.registrationId,
      files: [{ filename: 'research.md', sha256: 'a'.repeat(64) }],
    }),
  );
  state.data = {
    requestId: '22222222-2222-4222-8222-222222222222',
    rootId: root.id,
    registrationId: root.registrationId!,
    phase: 'uncertain',
    documents: [
      {
        filename: 'research.md',
        bytes: 10,
        sha256: 'a'.repeat(64),
        recordId: 'document-saved-0',
        phase: 'uncertain',
        originalAvailable: true,
      },
    ],
  };
}

const shownChoice = (label: string) =>
  screen.getByLabelText(label).getAttribute('aria-label')?.split(', ')[1];

function chooseStore(view: Pick<typeof screen, 'getByLabelText'>) {
  fireEvent.click(view.getByLabelText('Destination store'));
  fireEvent.click(
    screen.getByRole('menuitemradio', { name: root.displayName }),
  );
}

test('invalid documents explain how to reselect before a single upload', async () => {
  render(<ProjectDocumentImport {...props} />);
  chooseStore(screen);
  const choose = (...files: File[]) =>
    fireEvent.change(screen.getByLabelText('Documents'), { target: { files } });
  const malformed = new File([new Uint8Array([0xff])], 'private.md');
  Object.defineProperty(malformed, 'arrayBuffer', {
    value: async () => new Uint8Array([0xff]).buffer,
  });
  for (const [files, message] of [
    [[file('')], /nonempty Markdown/i],
    [[file('   ')], /UTF-8/i],
    [[malformed], /UTF-8/i],
    [[file('copy'), file('copy')], /only once/i],
  ] as const) {
    choose(...files);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(message),
    );
    expect(screen.queryByText(/SHA-256:/)).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Import documents' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(state.upload).not.toHaveBeenCalled();
  }
  choose(file('Corrected'));
  await screen.findByText(/SHA-256:/);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 document' }));
  expect(state.upload).toHaveBeenCalledTimes(1);
});

test('staged documents need a fresh choice after the same store ID is reconnected', async () => {
  const view = render(<ProjectDocumentImport {...props} />);
  const choose = () => chooseStore(screen);
  choose();
  fireEvent.change(screen.getByLabelText('Documents'), {
    target: { files: [file('A policy')] },
  });
  await screen.findByText(/SHA-256:/);
  const button = screen.getByRole('button', {
    name: 'Import 1 document',
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  view.rerender(<ProjectDocumentImport {...props} sourcesAvailable={false} />);
  expect(button.disabled).toBe(true);
  const replacement = {
    ...root,
    registrationId: '33333333-3333-4333-8333-333333333333',
  };
  view.rerender(<ProjectDocumentImport {...props} roots={[replacement]} />);
  expect(screen.getByText(/destination changed/i)).toBeTruthy();
  expect(button.disabled).toBe(true);
  expect(state.upload).not.toHaveBeenCalled();
  choose();
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() =>
    expect(state.upload).toHaveBeenCalledWith(
      expect.objectContaining({ expectedRoot: replacement }),
    ),
  );
});

test('preview precedes upload and lost acknowledgement retains only a recovery pointer without automatic resend', async () => {
  state.upload.mockImplementation(async () => {
    expect(Object.values(localStorage).join('')).toContain('requestId');
    throw new Error('Connection lost');
  });
  const view = render(<ProjectDocumentImport {...props} />);
  chooseStore(screen);
  expect(screen.getByText(/Preview up to 8 Markdown/)).toBeTruthy();
  const text = '\ufeff\nOriginal confidential source\r\n';
  fireEvent.change(screen.getByLabelText('Documents'), {
    target: { files: [file(text)] },
  });
  await screen.findByText(/SHA-256:/);
  expect(state.upload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 document' }));
  await screen.findByText('Try again in a moment.');
  expect(screen.queryByText('Connection lost')).toBeNull();
  expect(state.upload).toHaveBeenCalledTimes(1);
  expect(state.upload.mock.calls[0]?.[0]).toMatchObject({
    expectedRoot: root,
    documents: [
      {
        filename: 'research.md',
        contentBase64: Buffer.from(text).toString('base64'),
      },
    ],
  });
  const retained = Object.values(localStorage).join('');
  expect(retained).not.toContain('Original confidential');
  expect(retained).not.toContain('contentBase64');
  view.unmount();
  render(<ProjectDocumentImport {...props} />);
  expect(screen.getByLabelText('Saved imports')).toBeTruthy();
  expect(screen.queryByText(/Saved import:/)).toBeNull();
  expect(screen.queryByText(/Preview up to 8 Markdown/)).toBeNull();
  expect(screen.getByText(/Keep import ID/)).toBeTruthy();
  expect(state.upload).toHaveBeenCalledTimes(1);
  expect(state.resume).not.toHaveBeenCalled();
});

test('receipt checks wait for publication before offering recovery', () => {
  saved();
  state.uploading = true;
  state.error = true;
  const view = render(<ProjectDocumentImport {...props} />);
  expect(
    screen.getByRole('status', { name: 'Importing documents' }),
  ).toBeTruthy();
  expect(state.readReceipt).toHaveBeenLastCalledWith(
    authority,
    undefined,
    undefined,
  );
  expect(screen.queryByRole('button', { name: 'Check' })).toBeNull();
  state.uploading = false;
  view.rerender(<ProjectDocumentImport {...props} />);
  expect(state.readReceipt).toHaveBeenLastCalledWith(
    authority,
    root.id,
    state.data!.requestId,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
  expect(state.refetch).toHaveBeenCalledTimes(1);
});

test('a permission still being read is a wait, never the sentence that says it is missing (PR-04)', () => {
  saved();
  const view = render(
    <ProjectDocumentImport {...props} canManage={false} permissionPending />,
  );
  expect(
    screen.getByRole('status', { name: 'Checking permission' }),
  ).toBeTruthy();
  expect(screen.queryByText(/operator permission is required/i)).toBeNull();

  view.rerender(<ProjectDocumentImport {...props} canManage={false} />);
  expect(screen.getByText(/operator permission is required/i)).toBeTruthy();
  expect(
    screen.queryByRole('status', { name: 'Checking permission' }),
  ).toBeNull();
});

test.each([
  ['browser', 'this browser'],
  ['native shell', 'this device'],
])(
  'a %s without operator access offers only local recovery cleanup',
  (host, noun) => {
    if (host === 'native shell') vi.stubGlobal('__TAURI_INTERNALS__', {});
    saved();
    render(<ProjectDocumentImport {...props} canManage={false} />);
    const id = screen.getByText(state.data!.requestId, { selector: 'code' });
    expect(id.closest('p')?.textContent).toContain(
      `Set aside clears the reminder from ${noun} and leaves originals and records on Station.`,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Saved import actions' }),
    );
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set aside' }));
    expect(localStorage.getItem(key)).toBeNull();
    expect(state.resume).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
  },
);

test('uncertain retry needs explicit confirmation and cannot dispatch after permission loss', async () => {
  saved();
  const view = render(<ProjectDocumentImport {...props} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'More saved import actions' }),
  );
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Review uncertain retry' }),
  );
  expect(state.resume).not.toHaveBeenCalled();
  view.rerender(<ProjectDocumentImport {...props} canManage={false} />);
  const confirm = screen.getByRole('button', {
    name: 'Retry missing documents',
  });
  expect(confirm.hasAttribute('disabled')).toBe(true);
  fireEvent.click(confirm);
  expect(state.resume).not.toHaveBeenCalled();
  view.rerender(<ProjectDocumentImport {...props} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry missing documents' }),
  );
  await waitFor(() =>
    expect(state.resume).toHaveBeenCalledWith({
      expectedRoot: root,
      requestId: state.data!.requestId,
      retryUncertain: true,
    }),
  );
});

test('replacement registration cannot resume and setting aside preserves server records', () => {
  saved();
  render(
    <ProjectDocumentImport
      {...props}
      roots={[
        { ...root, registrationId: '33333333-3333-4333-8333-333333333333' },
      ]}
    />,
  );
  expect(state.readReceipt).toHaveBeenLastCalledWith(
    authority,
    undefined,
    undefined,
  );
  expect(screen.queryByRole('button', { name: /Check|Continue/ })).toBeNull();
  expect(screen.queryByText("Couldn't confirm")).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'More saved import actions' }),
  );
  expect(
    screen.queryByRole('menuitem', { name: 'Review uncertain retry' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Set aside' }));
  expect(localStorage.getItem(key)).toBeNull();
  expect(state.upload).not.toHaveBeenCalled();
  expect(state.resume).not.toHaveBeenCalled();
});

test('an open retry never transfers to another saved import when a tab clears the first', () => {
  saved();
  render(<ProjectDocumentImport {...props} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'More saved import actions' }),
  );
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Review uncertain retry' }),
  );
  expect(
    screen.getByRole('button', { name: 'Retry missing documents' }),
  ).toBeTruthy();
  const originalId = state.data!.requestId;
  expect(screen.getByText(originalId, { selector: 'code' })).toBeTruthy();
  const requestId = '44444444-4444-4444-8444-444444444444';
  localStorage.setItem(
    key,
    JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), requestId }),
  );
  state.data = { ...state.data!, requestId };
  fireEvent(window, new StorageEvent('storage'));
  expect(shownChoice('Saved imports')).toBe('research.md');
  expect(screen.getByText(requestId, { selector: 'code' })).toBeTruthy();
  expect(screen.queryByText(originalId, { selector: 'code' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Retry missing documents' }),
  ).toBeNull();
  expect(state.resume).not.toHaveBeenCalled();
});

function notifyOtherTab(storageKey: string) {
  fireEvent(
    window,
    new StorageEvent('storage', {
      key: storageKey,
      newValue: localStorage.getItem(storageKey),
      storageArea: localStorage,
    }),
  );
}

function unloadPrevented() {
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
}

test('a saved import arriving during the file read waits for an explicit discard', async () => {
  const view = render(<ProjectDocumentImport {...props} />);
  fireEvent.change(screen.getByLabelText('Documents'), {
    target: { files: [file('Reading', 'local.md')] },
  });
  // Deliver the storage event before the file's arrayBuffer promise settles.
  saved();
  notifyOtherTab(key);
  expect(unloadPrevented()).toBe(true);
  expect(screen.getByLabelText('Documents')).toHaveProperty('disabled', true);
  const origin = window.location.pathname;
  act(() => navigationStore.navigate('/projects'));
  expect(window.location.pathname).toBe(origin);
  await screen.findByText(/SHA-256:/);
  expect(screen.getByText(/local\.md/)).toBeTruthy();
  expect(state.readReceipt).toHaveBeenLastCalledWith(
    authority,
    undefined,
    undefined,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(window.location.pathname).toBe('/projects');
  view.unmount();
  render(<ProjectDocumentImport {...props} />);
  expect(
    screen.getByText(state.data!.requestId, { selector: 'code' }),
  ).toBeTruthy();
  expect(state.upload).not.toHaveBeenCalled();
  expect(state.resume).not.toHaveBeenCalled();
});

test('another tab starting an import preserves the local preview and navigation warning', async () => {
  state.upload.mockResolvedValue(undefined);
  const a = render(<ProjectDocumentImport {...props} />);
  const b = render(<ProjectDocumentImport {...props} />);
  for (const [view, document] of [
    [a, file('Local policy', 'local.md')],
    [b, file('Other policy', 'other.md')],
  ] as const) {
    const tab = within(view.container);
    chooseStore(tab);
    fireEvent.change(tab.getByLabelText('Documents'), {
      target: { files: [document] },
    });
    await tab.findByText(/SHA-256:/);
  }
  fireEvent.click(
    within(b.container).getByRole('button', { name: 'Import 1 document' }),
  );
  const otherId = state.upload.mock.calls[0][0].requestId;
  const otherKey = `${key}:${otherId}`;
  const newValue = localStorage.getItem(otherKey);
  expect(newValue).toContain('other.md');
  b.unmount();
  notifyOtherTab(otherKey);
  expect(unloadPrevented()).toBe(true);
  expect(screen.getByText('local.md · 12 bytes')).toBeTruthy();
  expect(shownChoice('Destination store')).toBe(root.displayName);
  const origin = window.location.pathname;
  act(() => navigationStore.navigate('/workspace-away'));
  expect(window.location.pathname).toBe(origin);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText(/SHA-256:/)).toBeTruthy();
  expect(state.upload).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: 'Import 1 document' }));
  expect(state.upload).toHaveBeenCalledTimes(2);
  const local = state.upload.mock.calls[1][0];
  expect(local.documents).toEqual([
    { filename: 'local.md', contentBase64: btoa('Local policy') },
  ]);
  expect(local.requestId).not.toBe(otherId);
  expect(screen.getByText(local.requestId, { selector: 'code' })).toBeTruthy();
  expect(localStorage.getItem(otherKey)).toBe(newValue);
  expect(unloadPrevented()).toBe(false);
  fireEvent.click(
    screen.getByRole('button', { name: 'More saved import actions' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Set aside' }));
  expect(screen.getByText(otherId, { selector: 'code' })).toBeTruthy();
  expect(state.upload).toHaveBeenCalledTimes(2);
  expect(state.resume).not.toHaveBeenCalled();
});

test('stale tabs retain separate import pointers and setting aside cannot delete another import', async () => {
  state.upload.mockRejectedValue(new Error('Lost response'));
  const a = render(<ProjectDocumentImport {...props} />);
  const b = render(<ProjectDocumentImport {...props} />);
  for (const view of [a, b]) {
    const tab = within(view.container);
    chooseStore(tab);
    fireEvent.change(tab.getByLabelText('Documents'), {
      target: { files: [file('Tab source')] },
    });
    await tab.findByText(/SHA-256:/);
    fireEvent.click(tab.getByRole('button', { name: 'Import 1 document' }));
    await tab.findByText('Try again in a moment.');
    expect(tab.queryByText('Lost response')).toBeNull();
  }
  const ids = state.upload.mock.calls.map(([input]) => input.requestId);
  expect(new Set(ids).size).toBe(2);
  for (const id of ids)
    expect(localStorage.getItem(`${key}:${id}`)).toContain(id);
  fireEvent.click(
    within(a.container).getByRole('button', {
      name: 'More saved import actions',
    }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Set aside' }));
  expect(localStorage.getItem(`${key}:${ids[0]}`)).toBeNull();
  expect(localStorage.getItem(`${key}:${ids[1]}`)).toContain(ids[1]);
});

test('recovery survives a new live activation without resending the import', () => {
  const stable = { ...authority, draftRecoveryKey: 'stable-account-route' };
  const stableKey = `station.document-import:${JSON.stringify([stable.apiBase, stable.draftRecoveryKey, root.projectId])}`;
  saved();
  localStorage.setItem(stableKey, localStorage.getItem(key)!);
  localStorage.removeItem(key);
  const first = render(<ProjectDocumentImport {...props} authority={stable} />);
  expect(screen.getByLabelText('Saved imports')).toBeTruthy();
  expect(screen.queryByText(/Saved import:/)).toBeNull();
  first.unmount();
  render(
    <ProjectDocumentImport
      {...props}
      authority={{ ...stable, authorityKey: 'new-live-activation' }}
    />,
  );
  expect(screen.getByLabelText('Saved imports')).toBeTruthy();
  expect(screen.queryByText(/Saved import:/)).toBeNull();
  expect(state.upload).not.toHaveBeenCalled();
  expect(state.resume).not.toHaveBeenCalled();
});

test('held import receipts cannot authorize continuation or an already open uncertain retry', () => {
  saved();
  const view = render(<ProjectDocumentImport {...props} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'More saved import actions' }),
  );
  fireEvent.click(
    screen.getByRole('menuitem', { name: 'Review uncertain retry' }),
  );
  state.placeholder = true;
  view.rerender(<ProjectDocumentImport {...props} />);
  const confirm = screen.getByRole('button', {
    name: 'Retry missing documents',
  });
  expect(confirm.hasAttribute('disabled')).toBe(true);
  fireEvent.click(confirm);
  expect(state.resume).not.toHaveBeenCalled();
  expect(screen.queryByText("Couldn't confirm")).toBeNull();
  expect(screen.getByLabelText('Saved imports')).toBeTruthy();
  expect(screen.queryByText(/Saved import:/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  state.data = { ...state.data!, phase: 'partial' };
  view.rerender(<ProjectDocumentImport {...props} />);
  expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  state.placeholder = false;
  view.rerender(<ProjectDocumentImport {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(state.resume).toHaveBeenCalledWith({
    expectedRoot: root,
    requestId: state.data.requestId,
    retryUncertain: false,
  });
});

test.each([
  ['pending', 'Not finished', 'Continue'],
  ['partial', 'Partly imported', 'Continue'],
  ['imported', 'Imported', undefined],
  ['uncertain', "Couldn't confirm", 'Check'],
  ['unavailable', "Can't reach store", 'Check'],
] as const)(
  'a %s import reads as one chip, %s, and no raw phase word',
  (phase, chip, action) => {
    saved();
    state.data = { ...state.data!, phase, documents: [] };
    render(<ProjectDocumentImport {...props} />);
    expect(screen.getByText(chip)).toBeTruthy();
    if (action)
      expect(screen.getByRole('button', { name: action })).toBeTruthy();
    else
      expect(
        screen.queryByRole('button', { name: /Continue|Check/ }),
      ).toBeNull();
    expect(
      screen.queryByText(new RegExp(`Import status|: ${phase}$`)),
    ).toBeNull();
    expect(document.body.textContent).not.toContain(`status: ${phase}`);
  },
);

test('a receipt that cannot be read reads Couldn’t confirm · Check', () => {
  saved();
  state.error = true;
  render(<ProjectDocumentImport {...props} />);
  expect(screen.getByText("Couldn't confirm")).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Check' })).toBeTruthy();
});

test('an uncertain import says Couldn’t confirm once: its files repeat nothing the import’s chip already says', () => {
  saved();
  render(<ProjectDocumentImport {...props} />);
  expect(screen.getAllByText("Couldn't confirm")).toHaveLength(1);
});

test('a file whose phase differs from the import’s says its own, with no action of its own', () => {
  saved();
  state.data = {
    ...state.data!,
    phase: 'partial',
    documents: [{ ...state.data!.documents[0]!, phase: 'imported' }],
  };
  render(<ProjectDocumentImport {...props} />);
  const item = document.querySelector('li')!;
  expect(item.textContent).toContain('Imported');
  expect(item.querySelector('button')).toBeNull();
});

test('the import’s files are a list of rows, not a bulleted list', () => {
  saved();
  render(<ProjectDocumentImport {...props} />);
  const list = document.querySelector('li')!.closest('ul')!;
  expect(list.classList.contains('project-sources__import-files')).toBe(true);
  expect(list.textContent).toContain('research.md');
});

test('the source registration is not called unavailable while the sources are still being read (PR-04)', () => {
  saved();
  const view = render(
    <ProjectDocumentImport {...props} roots={[]} permissionPending />,
  );
  expect(
    screen.queryByText(/original source registration is unavailable/i),
  ).toBeNull();
  view.rerender(
    <ProjectDocumentImport
      {...props}
      roots={[]}
      sourcesAvailable={false}
      canManage={false}
    />,
  );
  expect(screen.queryByText(/operator permission is required/i)).toBeNull();
  expect(
    screen.queryByText(/original source registration is unavailable/i),
  ).toBeNull();
  view.rerender(<ProjectDocumentImport {...props} roots={[]} />);
  expect(
    screen.getByText(/original source registration is unavailable/i),
  ).toBeTruthy();
});

test('saved imports of one file are told apart, and choosing one shows it', () => {
  const ids = [
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
  ];
  for (const requestId of ids)
    localStorage.setItem(
      `${key}:${requestId}`,
      JSON.stringify({
        requestId,
        rootId: root.id,
        registrationId: root.registrationId,
        files: [{ filename: 'research.md', sha256: 'a'.repeat(64) }],
      }),
    );
  render(<ProjectDocumentImport {...props} />);
  for (const requestId of ids) {
    const name = `research.md · ${requestId.slice(0, 8)}`;
    fireEvent.click(screen.getByLabelText('Saved imports'));
    fireEvent.click(screen.getByRole('menuitemradio', { name }));
    expect(shownChoice('Saved imports')).toBe(name);
    expect(screen.getByText(requestId, { selector: 'code' })).toBeTruthy();
  }
});
