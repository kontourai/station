/**
 * @vitest-environment jsdom
 */
// #5069: Pause/Resume and Archive send the right action, report what they
// stopped, and Delete's confirmation states the server's counts before the
// delete is sent.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lifecycle: vi.fn(),
  remove: vi.fn(),
  preview: undefined as unknown,
  previewError: null as unknown,
  refetch: vi.fn(async () => {}),
}));

beforeEach(() => {
  mocks.lifecycle.mockReset();
  mocks.remove.mockReset();
  mocks.preview = {
    removes: { layouts: 2, knowledgeDocuments: 1, schedules: 3 },
    stops: { runningSessions: 4 },
    keeps: { tasks: 7, sessions: 12 },
  };
  mocks.previewError = null;
});

vi.mock('@kontourai/station-sdk', () => {
  class StationHttpError extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
    }
  }
  return {
    StationHttpError,
    useProjectLifecycleMutation: () => ({
      mutateAsync: mocks.lifecycle,
      isPending: false,
      error: null,
    }),
    useDeleteProjectMutation: () => ({
      mutateAsync: mocks.remove,
      isPending: false,
    }),
    // As the SDK hook: enabled unless a caller turns it off.
    useProjectDeletionPreviewQuery: (
      _slug: string,
      config?: { enabled?: boolean },
    ) =>
      (config?.enabled ?? true)
        ? {
            data: mocks.previewError ? undefined : mocks.preview,
            error: mocks.previewError,
            isError: Boolean(mocks.previewError),
            refetch: mocks.refetch,
          }
        : {
            data: undefined,
            error: null,
            isError: false,
            refetch: mocks.refetch,
          },
  };
});

const { toastStore } = await import('../../../contexts/ToastContext');
const { ProjectLifecycleSection, lifecycleResultSummary } = await import(
  '../ProjectLifecycleSection'
);

describe('ProjectLifecycleSection', () => {
  it('pauses and says how many running chats it stopped', async () => {
    mocks.lifecycle.mockResolvedValue({
      lifecycle: { state: 'paused', changedAt: '2026-11-16T00:00:00.000Z' },
      interrupted: 3,
      stillRunning: 0,
      failed: 0,
    });
    render(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={undefined}
        onDeleted={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(mocks.lifecycle).toHaveBeenCalledWith('pause');
    await screen.findByText('Paused. Stopped 3 running chats.');
  });

  it('offers Resume while paused and Unarchive while archived', () => {
    const { rerender } = render(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={{ state: 'paused', changedAt: '2026-11-16T00:00:00.000Z' }}
        onDeleted={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(mocks.lifecycle).toHaveBeenCalledWith('resume');
    rerender(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={{ state: 'archived', changedAt: '2026-11-16T00:00:00.000Z' }}
        onDeleted={vi.fn()}
      />,
    );
    expect(
      (screen.getByRole('button', { name: 'Pause' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive' }));
    expect(mocks.lifecycle).toHaveBeenLastCalledWith('unarchive');
  });

  it('with the preview off, offers Archive and still lifts a Pause', () => {
    const { rerender } = render(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={undefined}
        pauseArchiveEnabled={false}
        onDeleted={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeTruthy();
    rerender(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={{ state: 'paused', changedAt: '2026-11-16T00:00:00.000Z' }}
        pauseArchiveEnabled={false}
        onDeleted={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(mocks.lifecycle).toHaveBeenCalledWith('resume');
  });

  it("states the server's counts before deleting", async () => {
    const onDeleted = vi.fn();
    mocks.remove.mockResolvedValue({});
    render(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={undefined}
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog');
    const lines = [...dialog.querySelectorAll('li')].map((item) =>
      item.textContent?.trim(),
    );
    expect(lines).toEqual([
      '1 knowledge document',
      '3 schedules',
      '2 saved views',
      'Project settingsSuch as tools, agent teams and invitations',
      '7 TasksFind them with Search. Only title and status can still be opened',
      '12 chats',
      'Repository, branches and pull requests',
      '4 running chats',
    ]);
    // A second, deliberate step before anything can go.
    const confirm = screen.getByRole('button', { name: 'Delete Project' });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(confirm);
    expect(mocks.remove).not.toHaveBeenCalled();
    const accept = () =>
      screen.getByRole('checkbox', { name: 'Delete all of this for good' });
    fireEvent.click(accept());
    expect(confirm).toHaveProperty('disabled', false);
    // The tick belongs to one question: closing it takes the tick away.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    expect(accept()).toHaveProperty('checked', false);
    fireEvent.click(accept());
    fireEvent.click(screen.getByRole('button', { name: 'Delete Project' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(mocks.remove).toHaveBeenCalledWith('atlas');
  });
});

it('promises nothing for good while an older copy can still contain the Project', async () => {
  mocks.preview = {
    removes: { layouts: 2, knowledgeDocuments: 0, schedules: 0 },
    stops: { runningSessions: 0 },
    keeps: {
      tasks: 0,
      sessions: 0,
      checkout: false,
      olderCopies: 'in-updates',
    },
  };
  render(
    <ProjectLifecycleSection
      slug="atlas"
      name="Atlas"
      lifecycle={undefined}
      onDeleted={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain(
    'Copies of older data from a failed update',
  );
  expect(dialog.textContent).toContain(
    'They can still contain this Project (see Updates)',
  );
  expect(dialog.textContent).toContain('Gone from Station');
  expect(dialog.textContent).toContain('Delete all of this from Station');
  expect(dialog.textContent).not.toContain('for good');
});

it.each([
  ['says so while some of its data is still there', false, 1],
  ['says nothing more when all of it is gone', true, 0],
])('after a Delete %s', async (_, cleaned, notices) => {
  const show = vi.spyOn(toastStore, 'show').mockReturnValue('');
  mocks.preview = {
    removes: { layouts: 0, knowledgeDocuments: 0, schedules: 0 },
    stops: { runningSessions: 0 },
    keeps: { tasks: 0, sessions: 0 },
  };
  mocks.remove.mockResolvedValue({ cleaned });
  const onDeleted = vi.fn();
  render(
    <ProjectLifecycleSection
      slug="atlas"
      name="Atlas"
      lifecycle={undefined}
      onDeleted={onDeleted}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Delete Project' }),
  );
  await waitFor(() => expect(onDeleted).toHaveBeenCalled());
  expect(show).toHaveBeenCalledTimes(notices);
  show.mockRestore();
});

describe('copy helpers', () => {
  it('names the chats still finishing after the wait', () => {
    expect(
      lifecycleResultSummary({
        lifecycle: { state: 'archived', changedAt: 'x' },
        interrupted: 2,
        stillRunning: 1,
        failed: 0,
      }),
    ).toBe('Archived. Stopped 2 running chats. 1 chat still finishing.');
  });

  const empty = {
    removes: { layouts: 0, knowledgeDocuments: 0, schedules: 0 },
    stops: { runningSessions: 0 },
    keeps: { tasks: 0, sessions: 0 },
  };

  it('says why it can’t be deleted now, and offers nothing to press', async () => {
    mocks.preview = {
      ...empty,
      channels: {
        messages: 3,
        byOtherPeople: 0,
        agentChats: 0,
        copies: [{ station: 'Home', goesOn: true }],
        blocked: 'standby',
        losingAccess: 0,
      },
    };
    render(
      <ProjectLifecycleSection
        slug="atlas"
        name="Atlas"
        lifecycle={undefined}
        onDeleted={vi.fn()}
      />,
    );
    const why = 'This is the safety copy for the Project on Home.';
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: '“Atlas” can’t be deleted now',
    });
    expect(dialog.textContent).toContain(why);
    // It doesn't list what goes while nothing can go.
    expect(screen.queryByText('Gone for good')).toBeNull();
    expect(dialog.querySelector('input')).toBeNull();
    expect(
      [...dialog.querySelectorAll('.button')].map((b) => b.textContent),
    ).toEqual(['Close']);
  });

  it('asks for the second step only when more than settings goes', async () => {
    const ask = async () => {
      const view = render(
        <ProjectLifecycleSection
          slug="atlas"
          name="Atlas"
          lifecycle={undefined}
          onDeleted={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Delete…' }));
      await screen.findByRole('alertdialog');
      const state = {
        tick: screen.queryByRole('checkbox') !== null,
        ready: !(
          screen.getByRole('button', {
            name: 'Delete Project',
          }) as HTMLButtonElement
        ).disabled,
        text: screen.getByRole('alertdialog').textContent,
      };
      view.unmount();
      return state;
    };
    mocks.preview = empty;
    expect(await ask()).toMatchObject({ tick: false, ready: true });
    mocks.preview = {
      ...empty,
      removes: { ...empty.removes, knowledgeDocuments: null },
    };
    const unknown = await ask();
    expect(unknown).toMatchObject({ tick: true, ready: false });
    expect(unknown.text).toContain(
      'Knowledge documentsStation couldn’t count these yet',
    );
    expect(unknown.text).not.toContain('0 knowledge');
    mocks.previewError = new Error('Unavailable');
    expect(await ask()).toMatchObject({ tick: true, ready: false });
    // Still counting: nothing to agree to yet.
    mocks.previewError = null;
    mocks.preview = undefined;
    expect(await ask()).toMatchObject({ tick: false, ready: false });
  });
});
