/** @vitest-environment jsdom */

import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { getPublication, share, unshare, access, enablement, copy } = vi.hoisted(
  () => ({
    access: vi.fn(),
    enablement: vi.fn(),
    copy: vi.fn(),
    getPublication: vi.fn(),
    share: vi.fn(),
    unshare: vi.fn(),
  }),
);
const preview = vi.hoisted(() => ({ enabled: false, access: vi.fn() }));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(preview.enabled ? ['task-collaboration'] : []),
}));
vi.mock('@kontourai/station-sdk/project-access', async (actual) => ({
  ...(await actual<typeof import('@kontourai/station-sdk/project-access')>()),
  getProjectAccess: preview.access,
  useProjectAccess: access,
  useProjectSharingEnablement: enablement,
}));
vi.mock('../../../lib/clipboard', () => ({ copyToClipboard: copy }));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));
const authorityState = vi.hoisted(() => ({ current: undefined as unknown }));
const authority = {
  apiBase: 'http://station.test',
  authorityKey: 'operator:1',
  isCurrent: () => true,
};
vi.mock('@kontourai/station-sdk/project-shared-tasks', () => ({
  getProjectSharedTaskPublication: getPublication,
  shareProjectTask: share,
  unshareProjectTask: unshare,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authorityState.current,
}));

import { ProjectTaskSharingControl } from '../ProjectTaskSharingControl';

const project = {
  stationId: 'station-1',
  localProjectId: 'project-1',
  localProjectSlug: 'example',
  portableProjectId: 'portable-1',
};
const identity = { id: 'task-1', createdAt: '2026-09-20T00:00:00.000Z' };
const task = { ...identity, title: 'Review the launch checklist' };
const unshared = { kind: 'unshared' as const, project, task: identity };

function wrapper(projects: { id: string; slug: string; name: string }[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    ['projects', 'list', authority.apiBase, authority.authorityKey],
    projects,
  );
  client.setQueryData(
    ['projects', 'list', authority.apiBase, 'other-account'],
    [
      {
        id: project.localProjectId,
        slug: project.localProjectSlug,
        name: 'Other account',
      },
    ],
  );
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('ProjectTaskSharingControl', () => {
  beforeEach(() => {
    preview.enabled = false;
    preview.access.mockReset();
    getPublication.mockReset();
    access.mockReset().mockReturnValue({ query: {} });
    enablement
      .mockReset()
      .mockReturnValue({ isSuccess: true, data: { enable: 'unavailable' } });
    copy.mockReset();
    share.mockReset();
    unshare.mockReset();
    authorityState.current = authority;
  });

  test('reviews and publishes the exact Task through the captured authority', async () => {
    getPublication.mockResolvedValue(unshared);
    share.mockResolvedValue({
      kind: 'shared',
      publication: {
        version: 'station.shared-project-task/v1',
        project,
        task: { ...task, title: 'Task', status: 'ready' },
        shareId: '11111111-1111-4111-8111-111111111111',
        sharedAt: '2026-09-20T01:00:00.000Z',
      },
    });
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    expect(
      await screen.findByText('Not shared with Project viewers'),
    ).toBeTruthy();
    expect(
      screen.getByText(/all past and future messages from people/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Share Task' }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    expect(share).toHaveBeenCalledWith(
      authority.apiBase,
      'example',
      { project, task: identity },
      expect.objectContaining({ requestScope: authority }),
    );
  });

  const owner = { id: 'owner', display: 'Ada' };
  const audience = {
    actingPrincipal: owner,
    scope: project,
    members: [
      {
        principal: owner,
        status: 'active',
        role: 'owner',
        actions: ['view', 'manage-members'],
        revision: 1,
      },
      {
        principal: { id: 'commenter', display: 'Lin' },
        status: 'active',
        role: 'commenter',
        actions: ['view', 'discuss'],
        revision: 3,
      },
      {
        principal: { id: 'old', display: 'Former member' },
        status: 'revoked',
        role: 'viewer',
        actions: ['view'],
        revision: 2,
      },
    ],
    invitations: [
      {
        id: 'pending',
        status: 'pending',
        recipientEmail: 'private@example.com',
      },
      { id: 'cancelled', status: 'revoked' },
    ],
  };

  test.each([true, false])(
    'reviews active viewers before publishing without disclosing invitations (compact=%s)',
    async (compact) => {
      preview.enabled = true;
      preview.access.mockResolvedValue(audience);
      getPublication.mockResolvedValue(unshared);
      render(
        <ProjectTaskSharingControl
          slug="example"
          projectId="project-1"
          task={task}
          compact={compact}
        />,
        { wrapper: wrapper() },
      );
      if (compact) {
        const trigger = await waitFor(() => {
          const button = screen.getByRole('button', { name: 'Share' });
          expect(button.getAttribute('aria-description')).toBe('Private Task');
          return button;
        });
        fireEvent.click(trigger);
      }
      const review = await screen.findByRole('button', {
        name: 'Review audience',
      });
      expect(preview.access).not.toHaveBeenCalled();
      fireEvent.click(review);
      const dialog = within(
        await screen.findByRole('dialog', { name: 'Review audience' }),
      );
      expect(await dialog.findByText('Lin')).toBeTruthy();
      expect(dialog.getByText('Commenter')).toBeTruthy();
      expect(dialog.getByText(task.title)).toBeTruthy();
      expect(dialog.getByText('example')).toBeTruthy();
      expect(dialog.queryByText('Other account')).toBeNull();
      expect(
        dialog.getByText(/all past and future messages from people/i),
      ).toBeTruthy();
      expect(
        dialog.getByText(/Sessions, tool events and attachment details/),
      ).toBeTruthy();
      expect(
        dialog.getByText(/1 pending invitation grants access once accepted/),
      ).toBeTruthy();
      expect(dialog.queryByText('Former member')).toBeNull();
      expect(dialog.queryByText(/private@example/)).toBeNull();
      expect(share).not.toHaveBeenCalled();
      expect(preview.access).toHaveBeenCalledWith(
        authority.apiBase,
        'example',
        expect.objectContaining({ requestScope: authority }),
      );
      fireEvent.click(dialog.getByRole('button', { name: 'Share Task' }));
      await waitFor(() => expect(share).toHaveBeenCalledOnce());
      expect(share).toHaveBeenCalledWith(
        authority.apiBase,
        'example',
        {
          project,
          task: identity,
          review: {
            title: task.title,
            actorId: 'owner',
            viewers: [
              { id: 'commenter', revision: 3 },
              { id: 'owner', revision: 1 },
            ],
            pendingInvitationIds: ['pending'],
          },
        },
        expect.objectContaining({ requestScope: authority }),
      );
    },
  );

  test.each([
    ['project-1', 'example', 'Release planning'],
    ['replaced', 'example', 'example'],
    ['project-1', 'renamed', 'example'],
  ])(
    'names only the matching Project in the review (%s, %s)',
    async (id, slug, label) => {
      preview.enabled = true;
      preview.access.mockResolvedValue(audience);
      getPublication.mockResolvedValue(unshared);
      render(
        <ProjectTaskSharingControl
          slug="example"
          projectId="project-1"
          task={task}
        />,
        { wrapper: wrapper([{ id, slug, name: 'Release planning' }]) },
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Review audience' }),
      );
      const dialog = within(
        await screen.findByRole('dialog', { name: 'Review audience' }),
      );
      await dialog.findByText('Lin');
      expect(dialog.getByText(label)).toBeTruthy();
      if (label === 'example')
        expect(dialog.queryByText('Release planning')).toBeNull();
      expect(share).not.toHaveBeenCalled();
    },
  );

  test('blocks a replaced Project, retries the review, and drops the audience on authority change', async () => {
    preview.enabled = true;
    preview.access
      .mockResolvedValueOnce({
        ...audience,
        scope: { ...project, portableProjectId: 'replacement' },
      })
      .mockResolvedValue(audience);
    getPublication.mockResolvedValue(unshared);
    const control = (
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />
    );
    const view = render(control, { wrapper: wrapper() });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review audience' }),
    );
    await screen.findByText('Couldn’t confirm the audience');
    expect(
      screen
        .getByRole('button', { name: 'Share Task' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(screen.queryByText('Lin')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText('Lin');
    authorityState.current = { ...authority, authorityKey: 'second' };
    view.rerender(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
    );
    await screen.findByRole('button', { name: 'Review audience' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(share).not.toHaveBeenCalled();
  });

  test('never falls back to an unreviewed share when the host refuses the review', async () => {
    preview.enabled = true;
    preview.access.mockResolvedValue(audience);
    getPublication.mockResolvedValue(unshared);
    share.mockRejectedValueOnce(
      new StationHttpError(404, 'Shared Task not found'),
    );
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review audience' }),
    );
    await screen.findByText('Lin');
    fireEvent.click(screen.getByRole('button', { name: 'Share Task' }));
    await screen.findByText(/Not saved/);
    expect(share).toHaveBeenCalledOnce();
    expect(share.mock.calls[0]![2].review).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('does not expose management when the operator-only read is denied', async () => {
    getPublication.mockRejectedValue(new StationHttpError(404, 'not found'));
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    expect(screen.getByRole('button', { name: 'Share Task' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Share|Revoke/ })).toBeNull();
    });
    expect(getPublication).toHaveBeenCalledOnce();
  });

  test('an unavailable enablement read keeps Share disabled and opens the Settings fix', async () => {
    getPublication.mockRejectedValue(new StationHttpError(404, 'not found'));
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
        compact
      />,
      { wrapper: wrapper() },
    );
    const control = screen.getByRole('button', { name: 'Share' });
    fireEvent.focus(control);
    expect(
      await screen.findByText("Sharing isn't available from here."),
    ).toBeTruthy();
    expect(control.getAttribute('aria-disabled')).toBe('true');
    expect(
      screen
        .getByRole('link', { name: 'Sharing settings' })
        .getAttribute('href'),
    ).toBe('/settings?view=system&highlight=project-sharing');
    expect(enablement).toHaveBeenCalledWith('example', authority, true);
    expect(access).not.toHaveBeenCalledWith('example', authority);
    expect(screen.queryByText('Not shared with Project viewers')).toBeNull();
    expect(share).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    'enabling Project sharing keeps the Task private (audience review=%s)',
    async (review) => {
      preview.enabled = review;
      getPublication
        .mockRejectedValueOnce(new StationHttpError(404, 'not found'))
        .mockResolvedValue(unshared);
      enablement.mockReturnValue({
        isSuccess: true,
        data: { enable: 'direct' },
      });
      const change = vi
        .fn()
        .mockResolvedValue({ kind: 'enabled', view: { scope: project } });
      access.mockReturnValue({
        query: {
          isError: true,
          error: new StationHttpError(403, 'forbidden', {
            code: 'project_access_forbidden',
            details: { sharing: 'off', canEnable: true },
          }),
        },
        mutation: { isPending: false },
        change,
      });
      render(
        <ProjectTaskSharingControl
          compact
          slug="example"
          projectId="project-1"
          task={task}
        />,
        { wrapper: wrapper() },
      );
      const trigger = await waitFor(() => {
        const button = screen.getByRole('button', { name: 'Share' });
        expect(button.getAttribute('aria-haspopup')).toBe('dialog');
        return button;
      });
      expect(access).not.toHaveBeenCalledWith('example', authority);
      fireEvent.click(trigger);
      expect(await screen.findByText(/This Task stays private/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Share Task' })).toBeNull();
      expect(change).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Enable sharing' }));
      expect(
        await screen.findByRole('button', {
          name: review ? 'Review audience' : 'Share Task',
        }),
      ).toBeTruthy();
      if (review)
        expect(screen.queryByRole('button', { name: 'Share Task' })).toBeNull();
      expect(preview.access).not.toHaveBeenCalled();
      expect(change).toHaveBeenCalledWith({
        kind: 'enable',
        localProjectId: 'project-1',
      });
      expect(getPublication).toHaveBeenCalledTimes(2);
      expect(share).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
    },
  );

  test.each([false, true])(
    'recovers a temporary sharing read failure (compact=%s)',
    async (compact) => {
      getPublication
        .mockRejectedValueOnce(
          new StationHttpError(503, 'Shared Task unavailable'),
        )
        .mockResolvedValue(unshared);
      render(
        <ProjectTaskSharingControl
          slug="example"
          projectId="project-1"
          task={task}
          compact={compact}
        />,
        { wrapper: wrapper() },
      );
      const trigger = await screen.findByRole('button', {
        name: compact ? 'Share' : 'Share Task',
      });
      fireEvent.focus(trigger);
      expect(
        await screen.findByText("Station couldn't check sharing."),
      ).toBeTruthy();
      expect(trigger.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(
        await screen.findByRole('button', { name: 'Share Task' }),
      ).toBeTruthy();
      expect(getPublication).toHaveBeenCalledTimes(2);
      expect(share).not.toHaveBeenCalled();
    },
  );

  test('copies just the published destination for members, with no invitation or personal URL', async () => {
    const shareId = '11111111-1111-4111-8111-111111111111';
    getPublication.mockResolvedValue({
      kind: 'shared',
      publication: { project, task: { ...task, title: 'Task' }, shareId },
    });
    access.mockReturnValue({
      query: {
        isSuccess: true,
        data: { scope: project, invitationOrigin: 'https://guest.example' },
      },
    });
    copy.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    render(
      <ProjectTaskSharingControl
        compact
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    const trigger = await screen.findByRole('button', {
      name: 'Shared',
    });
    expect(access).not.toHaveBeenCalledWith('example', authority);
    fireEvent.click(trigger);
    const button = await screen.findByRole('button', {
      name: 'Copy link',
    });
    fireEvent.click(button);
    expect(await screen.findByText('Member link copied.')).toBeTruthy();
    const href = `https://guest.example/account#project=project-1&share=${shareId}`;
    expect(copy).toHaveBeenCalledWith(href);
    fireEvent.click(button);
    const manual = await screen.findByRole('textbox', {
      name: 'Copy member link manually',
    });
    expect((manual as HTMLInputElement).value).toBe(href);
    expect(share).not.toHaveBeenCalled();
    expect(unshare).not.toHaveBeenCalled();
  });

  test.each([
    {
      scope: { ...project, stationId: 'other' },
      invitationOrigin: 'https://guest.example',
    },
    {
      scope: { ...project, localProjectId: 'other' },
      invitationOrigin: 'https://guest.example',
    },
    { scope: project, invitationOrigin: undefined },
  ])(
    'omits the member link when the current Project or configured origin is unavailable (%#)',
    async (data) => {
      getPublication.mockResolvedValue({
        kind: 'shared',
        publication: {
          project,
          task: { ...task, title: 'Task' },
          shareId: '11111111-1111-4111-8111-111111111111',
        },
      });
      access.mockReturnValue({ query: { isSuccess: true, data } });
      render(
        <ProjectTaskSharingControl
          compact
          slug="example"
          projectId="project-1"
          task={task}
        />,
        { wrapper: wrapper() },
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Shared' }));
      expect(
        await screen.findByRole('button', { name: 'Invite' }),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
      expect(copy).not.toHaveBeenCalled();
    },
  );

  test.each([
    'https://user@guest.example/path',
    'https://localhost.',
    'https://[::1]',
    'https://127.2.3.4',
    'https://0.0.0.0',
  ])(
    'replaces both sharing actions for %s without affecting withdrawal',
    async (invitationOrigin) => {
      getPublication.mockResolvedValue({
        kind: 'shared',
        publication: {
          project,
          task: { ...task, title: 'Task' },
          shareId: '11111111-1111-4111-8111-111111111111',
        },
      });
      access.mockReturnValue({
        query: { isSuccess: true, data: { scope: project, invitationOrigin } },
      });
      render(
        <ProjectTaskSharingControl
          compact
          slug="example"
          projectId="project-1"
          task={task}
        />,
        { wrapper: wrapper() },
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Shared' }));
      await screen.findByRole('button', { name: 'Sign-in address' });
      expect(
        screen.queryByRole('button', { name: /Copy link|^Invite$/ }),
      ).toBeNull();
      expect(screen.queryByText(invitationOrigin)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Revoke sharing' }),
      ).toBeTruthy();
      expect(copy).not.toHaveBeenCalled();
    },
  );

  test('closing the sharing review returns to the Task without publishing', async () => {
    getPublication.mockResolvedValue(unshared);
    render(
      <ProjectTaskSharingControl
        compact
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    const trigger = await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Share' });
      expect(button.getAttribute('aria-haspopup')).toBe('dialog');
      expect(button.getAttribute('aria-description')).toBe('Private Task');
      return button;
    });
    trigger.focus();
    fireEvent.click(trigger);
    const review = await screen.findByRole('dialog', { name: 'Task sharing' });
    expect(screen.getByRole('button', { name: 'Share Task' })).toBeTruthy();
    fireEvent.keyDown(review, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(share).not.toHaveBeenCalled();
    expect(unshare).not.toHaveBeenCalled();
  });

  test('missing request authority cannot read or mutate through an ambient target', () => {
    authorityState.current = undefined;
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    expect(getPublication).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
    expect(unshare).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Share|Revoke/ })).toBeNull();
  });

  test('shows shared status and revokes with the exact share incarnation', async () => {
    const publication = {
      version: 'station.shared-project-task/v1' as const,
      project,
      task: { ...task, title: 'Task', status: 'ready' as const },
      shareId: '11111111-1111-4111-8111-111111111111',
      sharedAt: '2026-09-20T01:00:00.000Z',
    };
    getPublication.mockResolvedValue({ kind: 'shared', publication });
    unshare.mockResolvedValue({ unshared: true });
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    expect(await screen.findByText('Shared with Project viewers')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke sharing' }));
    await waitFor(() => expect(unshare).toHaveBeenCalledOnce());
    expect(unshare).toHaveBeenCalledWith(
      authority.apiBase,
      'example',
      publication.shareId,
      { project, task: identity },
      expect.objectContaining({ requestScope: authority }),
    );
  });

  // #2708 A-2: the revoke's refusal as the REAL shared-task fetcher throws it
  // for the route's validation body (`validate()` on DELETE
  // /:slug/shared-work/:taskId): the notice shows the server's reason, not
  // "Validation failed: shareId …".
  test('a refused revoke shows the fixed reason and hides transport text', async () => {
    const actual = await vi.importActual<
      typeof import('@kontourai/station-sdk/project-shared-tasks')
    >('@kontourai/station-sdk/project-shared-tasks');
    const publication = {
      version: 'station.shared-project-task/v1' as const,
      project,
      task: { ...task, title: 'Task', status: 'ready' as const },
      shareId: '11111111-1111-4111-8111-111111111111',
      sharedAt: '2026-09-20T01:00:00.000Z',
    };
    getPublication.mockResolvedValue({ kind: 'shared', publication });
    const previous = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: false,
          error: 'Validation failed',
          details: {
            formErrors: [],
            fieldErrors: { shareId: ['Invalid uuid'] },
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    unshare.mockImplementationOnce(
      (apiBase: string, slug: string, shareId: string, expected: never) =>
        actual.unshareProjectTask(apiBase, slug, shareId, expected),
    );
    try {
      render(
        <ProjectTaskSharingControl
          slug="example"
          projectId="project-1"
          task={task}
        />,
        { wrapper: wrapper() },
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Revoke sharing' }),
      );
      await waitFor(() =>
        expect(
          screen.getByText('It said: Station refused the sharing change.'),
        ).toBeTruthy(),
      );
      expect(screen.queryByText(/Validation failed|Invalid uuid/)).toBeNull();
    } finally {
      globalThis.fetch = previous;
    }
  });

  test('a stale revoke refusal refreshes publication state', async () => {
    const publication = {
      version: 'station.shared-project-task/v1' as const,
      project,
      task: { ...task, title: 'Task', status: 'ready' as const },
      shareId: '11111111-1111-4111-8111-111111111111',
      sharedAt: '2026-09-20T01:00:00.000Z',
    };
    getPublication.mockResolvedValue({ kind: 'shared', publication });
    unshare.mockRejectedValue(
      new StationHttpError(404, 'Shared Task not found'),
    );
    render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Revoke sharing' }),
    );
    await waitFor(() => expect(getPublication).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Not saved')).toBeTruthy();
  });

  test('same-slug Project replacement cannot reuse the old review for mutation', async () => {
    let releaseOld!: (value: typeof unshared) => void;
    getPublication
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseOld = resolve)),
      )
      .mockResolvedValueOnce({
        ...unshared,
        project: { ...project, localProjectId: 'project-2' },
      });
    const view = render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(getPublication).toHaveBeenCalledOnce());
    view.rerender(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-2"
        task={task}
      />,
    );
    expect(
      await screen.findByText('Not shared with Project viewers'),
    ).toBeTruthy();
    releaseOld(unshared);
    fireEvent.click(screen.getByRole('button', { name: 'Share Task' }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    expect(share.mock.calls[0]![2].project.localProjectId).toBe('project-2');
  });

  test('late old Task mutation cannot settle notice or invalidate the new identity', async () => {
    getPublication.mockResolvedValue(unshared);
    let releaseShare!: (value: unknown) => void;
    share.mockImplementationOnce(
      () => new Promise((resolve) => (releaseShare = resolve)),
    );
    const view = render(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={task}
      />,
      { wrapper: wrapper() },
    );
    await screen.findByText('Not shared with Project viewers');
    fireEvent.click(screen.getByRole('button', { name: 'Share Task' }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    authorityState.current = {
      ...authority,
      authorityKey: 'operator:2',
    };
    const nextTask = {
      title: 'Another Task',
      id: 'task-2',
      createdAt: '2026-09-20T02:00:00.000Z',
    };
    getPublication.mockResolvedValue({
      kind: 'unshared',
      project,
      task: nextTask,
    });
    view.rerender(
      <ProjectTaskSharingControl
        slug="example"
        projectId="project-1"
        task={nextTask}
      />,
    );
    expect(
      await screen.findByText('Not shared with Project viewers'),
    ).toBeTruthy();
    releaseShare({ kind: 'shared' });
    await waitFor(() => expect(getPublication).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.queryByText('Not saved')).toBeNull();
    expect(screen.getByRole('button', { name: 'Share Task' })).toBeTruthy();
  });
});
