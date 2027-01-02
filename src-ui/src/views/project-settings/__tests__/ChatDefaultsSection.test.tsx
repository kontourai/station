/** @vitest-environment jsdom */
import type { CopiedChats } from '@kontourai/station-contracts/orchestration';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ProjectForm } from '../types';

const host = vi.hoisted(() => ({
  read: vi.fn(),
  remove: vi.fn(),
  scope: {
    apiBase: 'https://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  },
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original()),
  readCopiedProjectChats: (...args: unknown[]) => host.read(...args),
  deleteCopiedProjectChats: (...args: unknown[]) => host.remove(...args),
}));

const state = vi.hoisted(() => ({
  copiedChats: false,
  agents: [] as unknown[],
  resolved: {} as Record<string, unknown>,
}));
vi.mock('../../../contexts/AgentsContext', () => ({
  useAgents: () => state.agents,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => (state.copiedChats ? host.scope : null),
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => ({ newChatDefault: { agent: 'muse', reason: 'chosen' } }),
}));
vi.mock('../../../hooks/useResolvedProjectChatDefault', () => ({
  useResolvedProjectChatDefault: () => state.resolved,
}));
vi.mock('../../project-page/ProjectDefaultsCard', () => ({
  ProjectEngineAccount: () => null,
}));

import ChatDefaultsSection from '../ChatDefaultsSection';
import { CopiedChatsRow } from '../CopiedChatsRow';

const CLAUDE = { slug: 'claude', name: 'Claude Code', available: true };
const MUSE = { slug: 'muse', name: 'Muse Code', available: true };
const resolved = (settledGone: boolean) => ({
  selection: {
    modelConnections: [],
    agentConnections: [],
    settledAgent: { slug: 'muse', by: 'default' },
    defaultSelection: { settledGone },
  },
  engineLabel: settledGone ? undefined : 'Muse Code',
  externalEngine: false,
});
const show = (form: Partial<ProjectForm> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDefaultsSection
        slug="alpha"
        form={
          {
            name: 'Alpha',
            defaultModelSelection: 'fixed',
            defaultApprovalMode: 'inherit',
            taskEffort: 'inherit',
            coordinatorEffort: 'inherit',
            ...form,
          } as ProjectForm
        }
        setField={vi.fn()}
        coordinationOn={false}
      />
    </QueryClientProvider>,
  );

beforeEach(() => {
  state.agents = [CLAUDE, MUSE];
  state.resolved = resolved(false);
});
afterEach(() => cleanup());

test('the Station default that is there is named with the engine it runs on', () => {
  show();
  expect(
    screen.getByRole('option', { name: 'Station default (Muse Code)' }),
  ).toBeTruthy();
  expect(screen.getByText('Runs on Muse Code.')).toBeTruthy();
});

test('a Station default this Station has no more is said to be gone, by its name', () => {
  state.agents = [CLAUDE];
  state.resolved = resolved(true);
  show();
  expect(
    screen.getByRole('option', { name: 'Station default (Muse Code)' }),
  ).toBeTruthy();
  expect(
    screen.getByText("Muse Code isn't available any more. Choose one here."),
  ).toBeTruthy();
  cleanup();

  // One chosen here is what counts, so nothing is missing.
  show({ defaultAgent: 'claude' as ProjectForm['defaultAgent'] });
  expect(screen.queryByText(/isn't available any more/)).toBeNull();
});

describe('Copied chats', () => {
  const copies: CopiedChats = {
    deletable: 3,
    continued: 1,
    needed: 2,
    shared: 1,
  };
  const running: CopiedChats = {
    ...copies,
    deletable: 2,
    deletion: { state: 'running', deleted: 1, total: 3, waiting: 1 },
  };
  let client: QueryClient;
  beforeEach(() => {
    state.copiedChats = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client = new QueryClient();
    host.read.mockReset().mockResolvedValue(copies);
    host.remove.mockReset();
  });
  afterEach(() => {
    state.copiedChats = false;
    client.clear();
    vi.useRealTimers();
  });

  function row(copying = false) {
    return (
      <QueryClientProvider client={client}>
        <CopiedChatsRow
          project="acme"
          projectName="Acme"
          copying={copying}
          changing={false}
        />
      </QueryClientProvider>
    );
  }

  async function review() {
    fireEvent.click(await screen.findByRole('button', { name: 'Delete…' }));
    return screen.findByRole('alertdialog');
  }

  async function confirmDeletion() {
    const dialog = await review();
    const button = within(dialog).getByRole('button', {
      name: 'Delete 3 chats',
    });
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
  }

  const poll = () => act(() => vi.advanceTimersByTimeAsync(2_100));

  test('a refreshed count and the Project name precede confirmation, with reasons for retained copies', async () => {
    render(row());
    const loading = screen.getByRole('status', {
      name: 'Checking copied chats',
    });
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
    await screen.findByText('3 copied chats');
    expect(loading.isConnected).toBe(false);
    let respond!: (value: CopiedChats) => void;
    host.read.mockReturnValueOnce(
      new Promise<CopiedChats>((resolve) => {
        respond = resolve;
      }),
    );
    const question = await review();
    const staleButton = within(question).getByRole('button', {
      name: 'Delete 3 chats',
    });
    expect(staleButton.hasAttribute('disabled')).toBe(true);
    fireEvent.click(staleButton);
    respond({ ...copies, deletable: 1 });
    await screen.findByRole('alertdialog', { name: 'Delete 1 copied chat?' });
    for (const fact of [
      'from Acme',
      'can’t be undone',
      'originals stay',
      '1 chat stays because someone continued',
      '2 chats stay because other work',
      '1 chat stays because its folder',
      'copy these chats again',
    ]) {
      expect(question.textContent).toContain(fact);
    }
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(host.remove).not.toHaveBeenCalled();
  });

  test('one confirmed deletion follows the job total through retries and a reduced final count', async () => {
    host.remove.mockResolvedValue(running);
    render(row());
    await confirmDeletion();
    await screen.findByText('1 of 3');
    expect(host.remove).toHaveBeenCalledExactlyOnceWith(
      host.scope.apiBase,
      'acme',
      { requestScope: host.scope },
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
    const status = screen.getByRole('status', { name: 'Copied chat deletion' });
    expect(
      within(status).getByRole('progressbar', {
        name: 'Deleting copied chats',
      }),
    ).toMatchObject({ value: 1, max: 3 });
    expect(status.textContent).toContain('1 of 3');
    expect(status.textContent).toContain(
      '1 chat is waiting. Station will try again.',
    );
    expect(within(status).queryByRole('button')).toBeNull();
    host.read.mockResolvedValue({
      ...copies,
      deletable: 0,
      needed: 3,
      deletion: { state: 'done', deleted: 2, total: 2, waiting: 0 },
    });
    await poll();
    await screen.findByText('2 copied chats deleted');
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toContain('2 copied chats deleted');
    expect(status.textContent).toContain('3 chats stay because other work');
    expect(status.textContent).not.toContain('waiting');
    expect(screen.queryByRole('progressbar')).toBeNull();
    const reads = host.read.mock.calls.length;
    await poll();
    expect(host.read).toHaveBeenCalledTimes(reads);
  });

  test('returning follows a running job and reports when copying stops it', async () => {
    host.read.mockResolvedValue(running);
    const view = render(row());
    const status = await screen.findByRole('status', {
      name: 'Copied chat deletion',
    });
    expect(status.textContent).toContain('1 of 3');
    host.read.mockResolvedValue({
      ...copies,
      deletion: { state: 'stopped', deleted: 1, total: 3, waiting: 0 },
    });
    view.rerender(row(true));
    await poll();
    expect(await screen.findByText('Deletion stopped')).toBeTruthy();
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toContain(
      '1 of 3 deleted before copying resumed.',
    );
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
    expect(host.remove).not.toHaveBeenCalled();
  });

  test('an access refusal during confirmation withdraws the cached count and action', async () => {
    render(row());
    await screen.findByText('3 copied chats');
    host.read.mockRejectedValue(new StationHttpError(403, 'person_only'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    await waitFor(() =>
      expect(screen.queryByText('3 copied chats')).toBeNull(),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
    expect(host.remove).not.toHaveBeenCalled();
  });

  test('protected copies alone explain why there is no delete action', async () => {
    host.read.mockResolvedValue({ ...copies, deletable: 0 });
    render(row());
    await screen.findByText('Why these copied chats stay');
    expect(screen.getByText(/2 chats stay because other work/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull();
  });

  test('a copying refusal leaves the error in the question and cannot be replayed', async () => {
    host.remove.mockRejectedValue(
      new StationHttpError(
        409,
        'Turn off copying chats from other tools first.',
      ),
    );
    render(row());
    await confirmDeletion();
    const dialog = screen.getByRole('alertdialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBeTruthy();
    const retry = within(dialog).getByRole('button', {
      name: 'Delete 3 chats',
    });
    expect(retry.hasAttribute('disabled')).toBe(true);
    fireEvent.click(retry);
    expect(host.remove).toHaveBeenCalledTimes(1);
  });

  test('a lost delete reply triggers a read and never repeats the deletion', async () => {
    host.remove.mockImplementation(async () => {
      host.read.mockResolvedValue(running);
      throw new TypeError('Failed to fetch');
    });
    render(row());
    await confirmDeletion();
    await screen.findByText('1 of 3');
    await poll();
    expect(host.remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
