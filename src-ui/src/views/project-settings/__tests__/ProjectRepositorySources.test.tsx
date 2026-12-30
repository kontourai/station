/** @vitest-environment jsdom */
import type { IntegrationActionState } from '@kontourai/station-contracts/integration-status';
import {
  PROJECT_IDENTITY_NOT_PREPARED_CODE,
  type ProjectIdentityView,
  type ProjectResolutionView,
} from '@kontourai/station-contracts/project-identity';
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { stationQueryDefaults } from '../../../lib/queryDefaults';

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));

import { ProjectRepositorySources } from '../ProjectRepositorySources';

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function mount(
  identity: ProjectIdentityView,
  resolution: ProjectResolutionView,
  options: {
    legacyActionState?: IntegrationActionState;
    compact?: boolean;
    identityNotPrepared?: boolean;
    /** The app's retry policy instead of the test default of none. */
    appRetry?: boolean;
  } = {},
) {
  const authority = {
    apiBase: 'http://station.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  };
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  const replies = {
    identity,
    resolution,
    failResolution: false,
    failAuth: false,
    identityNotPrepared: options.identityNotPrepared ?? false,
    identityReads: 0,
    olderHostPreviewOff: false,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/integrations/status' && replies.olderHostPreviewOff)
        return Response.json(
          {
            success: false,
            code: 'feature_preview_disabled',
            error: 'Enable Repository sign-in details.',
          },
          { status: 404 },
        );
      if (path === '/api/integrations/status')
        return Response.json(
          replies.failAuth
            ? { success: false, error: 'Station unavailable' }
            : {
                success: true,
                data: {
                  connections: [
                    {
                      connectionId: 'github',
                      provider: 'github',
                      actions:
                        options.legacyActionState === undefined
                          ? []
                          : [
                              {
                                action: 'read',
                                computedBy: 'github.gh-auth-status',
                                state: options.legacyActionState,
                                reason:
                                  'Legacy action outcome without authentication metadata.',
                              },
                            ],
                      ...(options.legacyActionState === undefined
                        ? {
                            authentication: {
                              state: 'signed-in',
                              observedAt: 1_000,
                              account: 'checkout-owner',
                              scopes: ['repo', 'read:org'],
                            },
                          }
                        : {}),
                    },
                  ],
                },
              },
          { status: replies.failAuth ? 503 : 200 },
        );
      if (path.endsWith('/identity')) {
        replies.identityReads += 1;
        if (replies.identityNotPrepared)
          return Response.json(
            {
              success: false,
              error: 'This Project has no prepared portable identity.',
              code: PROJECT_IDENTITY_NOT_PREPARED_CODE,
            },
            { status: 404 },
          );
        return new Response(
          JSON.stringify({ success: true, data: replies.identity }),
        );
      }
      if (path.endsWith('/resolution'))
        return new Response(
          JSON.stringify(
            replies.failResolution
              ? { success: false, error: 'Station unavailable' }
              : { success: true, data: replies.resolution },
          ),
          { status: replies.failResolution ? 503 : 200 },
        );
      throw new Error(`Unexpected repository request ${path}`);
    }),
  );
  const client = new QueryClient({
    defaultOptions: {
      queries: options.appRetry
        ? { ...stationQueryDefaults(), retryDelay: 0 }
        : { retry: false },
      mutations: { retry: false },
    },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <ProjectRepositorySources
        slug="notes"
        projectId="local-notes"
        authority={authority}
        stationName="Kontour Station · build-host"
        compact={options.compact}
      />
    </QueryClientProvider>,
  );
  return Object.assign(replies, { client });
}

function project(): ProjectIdentityView {
  return {
    identity: {
      schemaVersion: 1,
      id: 'portable-notes',
      createdAt: '2026-11-05T00:00:00.000Z',
      updatedAt: '2026-11-05T00:00:00.000Z',
      repos: [
        {
          kind: 'git',
          id: 'github.com/example/station',
          canonicalRemote: 'github.com/example/station',
          role: 'primary',
          label: 'Station repository',
        },
        {
          kind: 'git',
          id: 'gitlab.com/example/docs',
          canonicalRemote: 'gitlab.com/example/docs',
        },
        {
          kind: 'git',
          id: 'forge.example/github.com/other',
          canonicalRemote: 'forge.example/github.com/other',
        },
      ],
      executionRoot: { repoId: 'gitlab.com/example/docs', path: 'manual' },
    },
    association: {
      portableProjectId: 'portable-notes',
      localProjectId: 'local-notes',
      localProjectSlug: 'notes',
    },
  };
}

test('repository links lead the cards, chat placement is plain, and access belongs to the checkout Station', async () => {
  const replies = mount(project(), {
    posture: 'backing',
    primary: { named: true, resourceId: 'github.com/example/station' },
    resources: [
      {
        state: 'bound',
        resourceId: 'github.com/example/station',
        path: '/srv/code/station',
      },
      {
        state: 'drifted',
        resourceId: 'gitlab.com/example/docs',
        unverifiedPath: '/srv/code/docs',
        reason: 'Origin changed',
      },
      {
        state: 'unbound',
        resourceId: 'forge.example/github.com/other',
        reason: 'Not bound',
      },
    ],
  });
  const link = await screen.findByRole('link', { name: 'example/station' });
  expect(link.getAttribute('href')).toBe('https://github.com/example/station');
  const station = link.closest('li')!;
  const docs = screen
    .getByRole('link', { name: 'example/docs' })
    .closest('li')!;
  expect(within(station).queryByText('Used for new chats')).toBeNull();
  expect(within(docs).getByText('Used for new chats')).toBeTruthy();
  expect(within(station).queryByText('Working copy verified')).toBeNull();
  expect(
    within(docs).getByText(
      'This folder points to a different repository. Choose the right folder.',
    ),
  ).toBeTruthy();
  fireEvent.click(within(station).getByText('Checkout and access details'));
  await within(station).findByText('checkout-owner');
  expect(
    within(station)
      .getByRole('link', { name: 'Manage the GitHub sign-in' })
      .getAttribute('href'),
  ).toBe('/customize/engines');
  expect(within(station).getByText('Signed in')).toBeTruthy();
  expect(
    within(station).getByRole('region', {
      name: 'Checkout on Kontour Station · build-host',
    }),
  ).toBeTruthy();
  expect(
    within(station).getByText('/srv/code/station').closest('dl')?.textContent,
  ).toContain('Checkout folder');
  expect(within(station).getByText('repo, read:org')).toBeTruthy();
  expect(
    within(station).getByText('Not checked by this sign-in check'),
  ).toBeTruthy();
  expect(
    within(station).getByText('Primary resource').closest('details')?.open,
  ).toBe(false);
  fireEvent.click(within(docs).getByText('Checkout and access details'));
  expect(
    within(docs).getByText('/srv/code/docs').closest('dl')?.textContent,
  ).toContain('Folder to check');
  expect(within(docs).queryByText('checkout-owner')).toBeNull();
  expect(within(docs).getByText('manual')).toBeTruthy();
  const other = screen
    .getByRole('link', { name: /github.com\/other.*forge.example/ })
    .closest('li')!;
  expect(station.querySelector('.project-repositories__mark')).toBeTruthy();
  expect(docs.querySelector('.project-repositories__mark')).toBeTruthy();
  expect(other.querySelector('.project-repositories__mark')).toBeNull();
  replies.failAuth = true;
  fireEvent.click(
    within(station).getByRole('button', { name: 'Check sign-in' }),
  );
  await within(station).findByText('GitHub sign-in details unavailable');
  expect(screen.getByRole('link', { name: 'example/station' })).toBeTruthy();
  expect(within(station).queryByText('checkout-owner')).toBeNull();
  expect(within(station).queryByText('repo, read:org')).toBeNull();
  replies.failAuth = false;
  fireEvent.click(
    within(station).getByRole('button', { name: 'Retry sign-in check' }),
  );
  await within(station).findByText('checkout-owner');
  // A Station from before sign-in details graduated, with its preview off.
  replies.olderHostPreviewOff = true;
  fireEvent.click(
    within(station).getByRole('button', { name: 'Check sign-in' }),
  );
  await within(station).findByText(
    /Enable Repository sign-in details in Settings → Advanced → Feature previews on/,
  );
  expect(within(station).queryByText('checkout-owner')).toBeNull();
  expect(within(station).queryByText('repo, read:org')).toBeNull();
});

test.each(['unverified', 'failed', 'works'] as const)(
  'a legacy %s action does not establish GitHub authentication',
  async (legacyActionState) => {
    const view = project();
    view.identity.repos = [view.identity.repos[0]];
    delete view.identity.executionRoot;
    mount(
      view,
      {
        posture: 'backing',
        primary: { named: true, resourceId: view.identity.repos[0].id },
        resources: [
          {
            state: 'bound',
            resourceId: view.identity.repos[0].id,
            path: '/srv/code/station',
          },
        ],
      },
      { legacyActionState },
    );
    const link = await screen.findByRole('link', { name: 'example/station' });
    const card = within(link.closest('li')!);
    fireEvent.click(card.getByText('Checkout and access details'));
    const check = await card.findByRole<HTMLButtonElement>('button', {
      name: 'Check sign-in',
    });
    await waitFor(() => expect(check.disabled).toBe(false));
    expect(card.queryByText('GitHub sign-in details unavailable')).toBeNull();
    expect(card.getByText('Not confirmed')).toBeTruthy();
    expect(card.getAllByText('Not reported')).toHaveLength(2);
    expect(card.queryByText('Signed in')).toBeNull();
    expect(card.queryByText('Needs attention')).toBeNull();
  },
);

test('compact repositories mark the one used for new chats as a Tag, not a filled box', async () => {
  mount(
    project(),
    {
      posture: 'backing',
      primary: { named: true, resourceId: 'github.com/example/station' },
      resources: [
        {
          state: 'bound',
          resourceId: 'github.com/example/station',
          path: '/srv/code/station',
        },
      ],
    },
    { compact: true },
  );
  const docs = (
    await screen.findByRole('link', { name: 'example/docs' })
  ).closest('li')!;
  const marker = within(docs).getByText('Default');
  expect(marker.className).toBe('tag');
  expect(within(docs).queryByText('Used for new chats')).toBeNull();
});

test('failed refresh retains source identity but withdraws cached verified paths, and retry restores the current mapping', async () => {
  const view = project();
  view.identity.repos = [view.identity.repos[0]];
  delete view.identity.executionRoot;
  const replies = mount(view, {
    posture: 'backing',
    primary: { named: true, resourceId: view.identity.repos[0].id },
    resources: [
      {
        state: 'bound',
        resourceId: view.identity.repos[0].id,
        path: '/srv/code/station',
      },
    ],
  });
  await screen.findByText('/srv/code/station');
  replies.failResolution = true;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh repositories' }));
  await screen.findByText('Checkout details unavailable');
  expect(screen.getByText('Station repository')).toBeTruthy();
  expect(
    screen.getByText('Checkout details have not been checked.'),
  ).toBeTruthy();
  expect(screen.queryByText('/srv/code/station')).toBeNull();
  replies.failResolution = false;
  replies.resolution = {
    posture: 'backing',
    primary: { named: true, resourceId: view.identity.repos[0].id },
    resources: [
      {
        state: 'bound',
        resourceId: view.identity.repos[0].id,
        path: '/srv/repaired/station',
      },
    ],
  };
  fireEvent.click(screen.getByRole('button', { name: 'Retry checkouts' }));
  await screen.findByText('/srv/repaired/station');
  expect(screen.queryByText('/srv/code/station')).toBeNull();
});

test.each([true, false])(
  'repo-free or viewing-only Station does not invent a missing checkout (repo-free %s)',
  async (empty) => {
    const view = project();
    if (empty) {
      view.identity.repos = [];
      delete view.identity.executionRoot;
    }
    mount(view, { posture: 'not-backing' });
    if (empty)
      await screen.findByText('Start with documents or connected tools');
    else
      await waitFor(() =>
        expect(
          screen.getAllByText(
            'This Station does not provide a checkout for this Project.',
          ),
        ).toHaveLength(3),
      );
    expect(
      screen.queryByText('The saved folder was not found. Check its location.'),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /repair|clone/i })).toBeNull();
  },
);

test('a Project created before portable identity reads as having no recorded repositories, asked once, never as a failure', async () => {
  const replies = mount(
    project(),
    { posture: 'not-backing' },
    { identityNotPrepared: true, appRetry: true, compact: true },
  );
  await screen.findByText('Repositories not recorded yet');
  // The verified absence is not retried: a retry only moved the section a
  // second later, from its placeholder to an error it was not.
  await new Promise((settle) => setTimeout(settle, 50));
  expect(replies.identityReads).toBe(1);
  expect(screen.queryByText("Couldn't load repositories")).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Retry repositories' }),
  ).toBeNull();
});
