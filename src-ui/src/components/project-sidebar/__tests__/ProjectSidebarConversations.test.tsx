/** @vitest-environment jsdom */

import { PROJECT_MEMBER_ROLES } from '@kontourai/station-contracts/project-membership';
import { _setApiBase } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setClientCredentialResolver } from '../../../../../packages/sdk/src/client/http';
import {
  NavigationProvider,
  navigationStore,
} from '../../../contexts/NavigationContext';
import { useNewChannelRequest } from '../../project-conversations/new-channel-request';
import { ProjectSidebarConversations } from '../ProjectSidebarConversations';

const scope = vi.hoisted(() => ({
  apiBase: 'https://station.example',
  authorityKey: 'one',
  isCurrent: () => true,
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => scope,
}));

type SidebarProject = ComponentProps<
  typeof ProjectSidebarConversations
>['project'];

const general = '11111111-1111-4111-8111-111111111111';
const design = '22222222-2222-4222-8222-222222222222';
const operatorProject: SidebarProject = {
  slug: 'team',
  id: 'project-team',
  name: 'Team',
};
const memberProject = (
  role: keyof typeof PROJECT_MEMBER_ROLES,
): SidebarProject => ({
  ...operatorProject,
  kind: 'member-project',
  actions: PROJECT_MEMBER_ROLES[role],
});

beforeEach(() => {
  _setApiBase(scope.apiBase);
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const { pathname } = new URL(input);
      const ok = (data: unknown) => Response.json({ success: true, data });
      if (pathname === '/api/feature-previews') return ok([]);
      if (pathname === '/api/projects/team/channels')
        return ok({
          channels: [
            { channelId: general, name: 'general', isDefault: true },
            { channelId: design, name: 'design', isDefault: false },
          ],
        });
      if (pathname === '/api/read-markers/summary') {
        const { targets } = JSON.parse(String(init?.body)) as {
          targets: unknown[];
        };
        return ok({
          items: targets.map((target) => ({ target, unavailable: true })),
        });
      }
      return new Response('Not Found', { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  _setApiBase('');
});

function renderSidebar(project: SidebarProject) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = (current: SidebarProject) => (
    <QueryClientProvider client={client}>
      <NavigationProvider>
        <ProjectSidebarConversations project={current} />
      </NavigationProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(view(project));
  return { update: (next: SidebarProject) => rerender(view(next)) };
}

const openChannel = (channel: string) =>
  act(() =>
    navigationStore.navigate('/projects/team', { section: 'room', channel }),
  );
const newChannel = () =>
  screen.queryByRole('button', { name: 'New channel in Team' });

test.each([
  { reader: 'the operator', project: operatorProject },
  { reader: 'a member who can edit', project: memberProject('contributor') },
])(
  'New channel asks the open room for its form for $reader',
  async ({ project }) => {
    openChannel(design);
    const onRequest = vi.fn();
    renderHook(() => useNewChannelRequest('team', true, onRequest));
    renderSidebar(project);
    await screen.findByRole('button', { name: 'design' });

    await userEvent.setup().click(newChannel()!);

    expect(onRequest).toHaveBeenCalledTimes(1);
    const search = new URLSearchParams(window.location.search);
    expect(search.get('section')).toBe('room');
    expect(search.get('channel')).toBe(design);
  },
);

test.each(['viewer', 'commenter'] as const)(
  'a member downgraded to %s loses New channel and still opens channels',
  async (role) => {
    openChannel(general);
    const { update } = renderSidebar(memberProject('contributor'));
    await screen.findByRole('button', { name: 'design' });
    expect(newChannel()).toBeTruthy();

    update(memberProject(role));

    expect(newChannel()).toBeNull();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'design' }));
    expect(new URLSearchParams(window.location.search).get('channel')).toBe(
      design,
    );
  },
);
