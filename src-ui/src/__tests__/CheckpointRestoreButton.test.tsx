// @vitest-environment jsdom

import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const { preview, confirm, toast, host } = vi.hoisted(() => ({
  preview: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
  host: {
    authorityKey: 'authority-1',
    currentAuthorityKey: 'authority-1',
  },
}));
vi.mock('@kontourai/station-sdk/client/checkpoint-restore', () => ({
  previewCheckpointRestore: preview,
  confirmCheckpointRestore: confirm,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: host.authorityKey,
    isCurrent: () => host.authorityKey === host.currentAuthorityKey,
  }),
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: toast }),
}));

import { CheckpointRestoreButton } from '../components/chat/CheckpointRestoreButton';
import TurnActionsMenu from '../components/chat/TurnActionsMenu';
import { ConversationConnectionContext } from '../components/conversation/ConversationConnectionContext';

function mount() {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <CheckpointRestoreButton sessionId="session-1" turnId="turn-1" />
    </QueryClientProvider>,
  );
  return { client };
}

function holdConfirmation() {
  let finish!: () => void;
  confirm.mockReturnValueOnce(
    new Promise<void>((resolve) => (finish = resolve)),
  );
  return finish;
}

const result = {
  previewId: 'preview-1',
  threadId: 'session-1',
  turnId: 'turn-1',
  phase: 'settle',
  checkpointId: 'checkpoint-1',
  repoRoot: '/repo',
  targetTreeSha: 'a'.repeat(40),
  currentTreeSha: 'b'.repeat(40),
  paths: [{ status: 'M', path: 'src/app.ts' }],
  pathsTruncated: false,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

beforeEach(() => {
  preview.mockReset().mockResolvedValue(result);
  confirm.mockReset().mockResolvedValue({ restored: true });
  toast.mockReset();
  host.authorityKey = 'authority-1';
  host.currentAuthorityKey = 'authority-1';
});

test('previews current workspace effects and cancellation performs no restore', async () => {
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  expect((await screen.findByRole('alertdialog')).textContent).toContain(
    'src/app.ts',
  );
  expect(screen.getByRole('alertdialog').textContent).toContain(
    'Conversation history and external tool effects are not undone.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(confirm).not.toHaveBeenCalled();
});

test('confirms the exact preview and explains a proven pre-effect refusal', async () => {
  confirm.mockRejectedValueOnce(
    Object.assign(new Error('Workspace checkpoint restore failed'), {
      status: 409,
      reason: 'workspace_changed',
    }),
  );
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(
      'The workspace changed after the preview. Review a new preview. No files were changed.',
    ),
  );
  expect(confirm).toHaveBeenCalledWith(
    'http://station.test',
    'session-1',
    'turn-1',
    result,
    expect.objectContaining({ authorityKey: 'authority-1' }),
  );
});

test('a chat in a folder Station cannot name is given as the reason', async () => {
  confirm.mockRejectedValueOnce(
    Object.assign(new Error('Workspace checkpoint restore failed'), {
      status: 409,
      reason: 'workspace_of_active_turn_unknown',
    }),
  );
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Another chat is working, and Station can’t tell in which folder. Wait until it has finished, then review a new preview. No files were changed.',
  );
});

test('a busy folder requires a fresh preview before another restore', async () => {
  confirm.mockRejectedValueOnce(
    Object.assign(new Error('Workspace checkpoint restore failed'), {
      status: 409,
      reason: 'workspace_has_active_turn',
    }),
  );
  mount();
  const open = () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Restore workspace to here…' }),
    );
  const restore = () =>
    screen.getByRole('button', {
      name: 'Restore workspace',
    }) as HTMLButtonElement;
  open();
  await screen.findByRole('alertdialog');
  fireEvent.click(restore());
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Wait for work in this folder to finish, then review a new preview. No files were changed.',
  );
  expect(restore().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alert')).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Restore workspace to here…' }),
    ),
  );
  const fresh = { ...result, previewId: 'preview-2' };
  preview.mockResolvedValueOnce(fresh);
  const finish = holdConfirmation();
  const trigger = screen.getByRole('button', {
    name: 'Restore workspace to here…',
  });
  open();
  await screen.findByRole('alertdialog');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(restore());
  expect(trigger.matches(':disabled')).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Restoring workspace…');
  await act(async () => finish());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(toast).toHaveBeenCalledWith('Workspace restored.', {
    tone: 'success',
  });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(confirm.mock.calls[1]?.[3]).toEqual(fresh);
});

test('keeps an uncertain transport failure outcome unconfirmed', async () => {
  confirm.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(
      'Restore outcome not confirmed: Could not reach Station. Check the connection, then try again. Inspect the workspace before trying again.',
    ),
  );
  expect(screen.getByRole('alert').textContent).not.toContain(
    'No files were changed',
  );
});

test("in a chat with a part of somebody else's, a restore says why not and that nothing changed", async () => {
  const words =
    'Somebody else started all or part of this chat, so you can’t write in it. Start a new one instead.';
  confirm.mockRejectedValueOnce(
    new StationHttpError(403, words, { code: 'chat-part-somebody-elses' }),
  );
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(
      'Somebody else started all or part of this chat, so you can’t restore files from it. No files were changed.',
    ),
  );
});

// #2708 A-3b: the restore fetcher's validation refusal names each field in its
// message for CLI readers; the dialog shows the server's reason instead.
test('an unconfirmed validation refusal reads as its reason, not its field key', async () => {
  confirm.mockRejectedValueOnce(
    new StationHttpError(400, 'Validation failed: previewId Choose a preview', {
      details: {
        formErrors: [],
        fieldErrors: { previewId: ['Choose a preview'] },
      },
    }),
  );
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(
      'Restore outcome not confirmed: Choose a preview. Inspect the workspace before trying again.',
    ),
  );
});

test('refreshes every view of the restored folder, and only of that one, after confirmed success', async () => {
  const { client } = mount();
  const reads = (folder: string) => [
    ['git-status', folder, 'harbor'],
    ['git-log', folder, 5],
    ['git-branches', folder],
    ['coding-diff', folder, 'harbor', ''],
    ['coding-files', folder, 'harbor', ''],
  ];
  const restored = reads('/repo');
  const others = [...reads('/repo-old'), ['projects']];
  for (const key of [...restored, ...others]) client.setQueryData(key, 'read');
  const stale = (keys: unknown[][]) =>
    keys.map((key) => client.getQueryState(key)?.isInvalidated);
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  expect(stale(restored)).toEqual(restored.map(() => false));
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(stale(restored)).toEqual(restored.map(() => true));
  expect(stale(others)).toEqual(others.map(() => false));
});

test.each([
  ['publishes a late preview while the same turn still owns it', false],
  ['does not publish a late preview after the owning turn changes', true],
])('%s', async (_name, ownerChanges) => {
  let finish!: (value: typeof result) => void;
  preview.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <CheckpointRestoreButton sessionId="session-1" turnId="turn-1" />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  if (ownerChanges) {
    view.rerender(
      <QueryClientProvider client={client}>
        <CheckpointRestoreButton sessionId="session-2" turnId="turn-2" />
      </QueryClientProvider>,
    );
  }
  // Settle the preview and flush the render it schedules, so an absent
  // dialog means the late result was dropped, not that React had not
  // rendered it yet.
  await act(async () => {
    finish(result);
  });
  expect(screen.queryByRole('alertdialog') !== null).toBe(!ownerChanges);
});

test('closes an open preview when its session owner changes', async () => {
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <CheckpointRestoreButton sessionId="session-1" turnId="turn-1" />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  view.rerender(
    <QueryClientProvider client={client}>
      <CheckpointRestoreButton sessionId="session-2" turnId="turn-2" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

test('a late confirmation from an expired authority cannot invalidate or reopen UI', async () => {
  const finish = holdConfirmation();
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={client}>
      <CheckpointRestoreButton sessionId="session-1" turnId="turn-1" />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Restore workspace to here…' }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Restore workspace' }));
  host.currentAuthorityKey = 'authority-2';
  host.authorityKey = 'authority-2';
  view.rerender(
    <QueryClientProvider client={client}>
      <CheckpointRestoreButton sessionId="session-2" turnId="turn-2" />
    </QueryClientProvider>,
  );
  finish();
  await Promise.resolve();
  expect(invalidate).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

function openAnswerMenu() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TurnActionsMenu
        restorePoint={{ sessionId: 'session-1', turnId: 'turn-1' }}
        redesigned
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'More answer actions' }));
  return screen.getByRole('menuitem', { name: 'Restore files to here…' });
}

test('opening and focusing Restore in the answer menu do not request a preview', async () => {
  preview.mockResolvedValueOnce({
    ...result,
    repoRoot: '/private-workspace',
    paths: [{ status: 'M', path: 'https://file-names.example.test/x' }],
  });
  const button = openAnswerMenu();
  fireEvent.mouseEnter(button);
  fireEvent.focus(button);
  expect(preview).not.toHaveBeenCalled();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  fireEvent.click(button);
  const dialog = await screen.findByRole('alertdialog');
  expect(preview).toHaveBeenCalledOnce();
  expect(dialog.textContent).toContain('https://file-names.example.test/x');
  expect(dialog.innerHTML).not.toContain('/private-workspace');
  expect(dialog.querySelector('a')).toBeNull();
  host.currentAuthorityKey = 'reader';
  fireEvent.click(screen.getByRole('button', { name: 'Restore 1 file' }));
  expect(confirm).not.toHaveBeenCalled();
  expect(toast).toHaveBeenCalledWith(
    expect.stringContaining('authority changed'),
    { tone: 'error' },
  );
});

test('a refused preview leaves the confirmation closed and explains why', async () => {
  preview.mockRejectedValueOnce(
    Object.assign(new StationHttpError(409, 'Checkpoint missing'), {
      reason: 'checkpoint_missing',
    }),
  );
  fireEvent.click(openAnswerMenu());
  await waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      'That checkpoint is no longer available. Choose another checkpoint. No files were changed.',
      { tone: 'error' },
    ),
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

test.each([
  ['another Station', 'direct-connection-required', 0],
  ['a device without the permission', 'permission-required', 1],
])('a chat reached through %s', (_name, reason, buttons) => {
  const target = {
    apiBase: 'http://station.test',
    requestScope: { isCurrent: () => true },
    station: {
      isCurrent: () => true,
      capabilities: { checkpointRestore: { state: 'denied', reason } },
    },
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationConnectionContext.Provider value={target as never}>
        <CheckpointRestoreButton sessionId="session-1" turnId="turn-1" />
      </ConversationConnectionContext.Provider>
    </QueryClientProvider>,
  );
  expect(screen.queryAllByRole('button')).toHaveLength(buttons);
});
