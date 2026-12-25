import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePublicStationHandshake } from '@kontourai/station-contracts/environment-security';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  captureSettledScreenshot,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

/**
 * #6397: the mounted Agent profile against a Station that keeps one record.
 * The fake Station applies each command to that record and refuses a stale
 * revision, so a control that sends the wrong thing shows up here.
 */
const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {RoomAgentProfile} from './src-ui/src/components/room/RoomAgentProfile';
const scope = {apiBase:location.origin, authorityKey:'reader', isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:location.origin, requestAuthority:scope}));
window.calls = [];
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}><DialogHistoryHostBoundary>
    <RoomAgentProfile name="Change reviewer" scope={scope} projectSlug="client-app" agentId="reviewer"
      onMessage={()=>window.calls.push('message')}
      onInvite={()=>window.calls.push('invite')}
      onAssign={()=>window.calls.push('assign')}/>
  </DialogHistoryHostBoundary></QueryClientProvider>);
`;
const ada = { principalId: 'human:test:ada', display: 'Maria Chen' };
const ben = { principalId: 'human:test:ben', display: 'Ben Okafor' };
const out = resolve('.kontourai/agent-stewardship');

/** The public handshake as a current Station answers it. */
function handshake(capabilities: Record<string, boolean>) {
  const answer = {
    schemaVersion: 1,
    environmentId: 'studio',
    authentication: { scheme: 'bearer', protocolVersion: 1 },
    transports: { http: 1, sse: 1, websocket: 1 },
    compatibility: {
      serverVersion: '0.13.0',
      protocolVersion: 1,
      minClientProtocol: 1,
    },
    capabilities,
  };
  // The page reads an incomplete handshake as no answer at all.
  expect(parsePublicStationHandshake(answer)).toBeDefined();
  return answer;
}

async function mount(
  width: number,
  station: 'current' | 'older' | 'unreadable' = 'current',
) {
  mkdirSync(out, { recursive: true });
  const harness = await scrollBrowserFixture(fixture, [], {
    viewport: { width, height: 844 },
    hasTouch: width === 390,
    isMobile: width === 390,
    reducedMotion: 'reduce',
  });
  const { page } = harness;
  const state = {
    me: ada,
    revision: 4,
    maintainer: ada as typeof ada | undefined,
    offer: undefined as { to: typeof ada; by: typeof ada } | undefined,
    suspended: false,
    left: false,
    may: ['offer', 'suspend'],
    commands: [] as Record<string, unknown>[],
  };
  const at = '2026-12-20T09:30:00.000Z';
  const view = () => ({
    agentId: 'reviewer',
    revision: state.revision,
    ...(state.maintainer ? { maintainer: state.maintainer } : {}),
    ...(state.offer ? { offer: { ...state.offer, at } } : {}),
    ...(state.suspended ? { suspended: { by: ada, at } } : {}),
    ...(state.left ? { maintainerLeftAt: at } : {}),
    history: [{ at, kind: 'claim', by: ada.display }],
    may: state.may,
    candidates: [ben],
    activity: 'idle',
    canMessage: !state.suspended && !state.left,
  });
  const ok = (data: unknown) => ({
    json: { success: true, data, principalId: state.me.principalId },
  });
  const reach = { station };
  await page.route('**/.well-known/station/v1', (route) =>
    reach.station === 'unreadable'
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({
          json: handshake(
            reach.station === 'current' ? { agentStewardship: true } : {},
          ),
        }),
  );
  await page.route('**/api/projects/client-app/access', (route) =>
    route.fulfill({ status: 403, json: { success: false } }),
  );
  await page.route('**/api/agents', (route) =>
    route.fulfill(
      ok([
        {
          slug: 'reviewer',
          name: 'Change reviewer',
          project: 'client-app',
          description: 'Checks changes for accessibility and missing tests.',
          engineDisplayName: 'Claude Code',
          available: !state.suspended && !state.left,
        },
      ]),
    ),
  );
  await page.route('**/api/tool-library/access', (route) =>
    route.fulfill(
      ok({
        principalId: state.me.principalId,
        name: state.me.display,
        station: { name: 'Studio', operator: true, canInstallTools: true },
        projects: [{ id: 'project-id', slug: 'client-app', name: 'Client' }],
      }),
    ),
  );
  await page.route('**/projects/client-app/stewardship', (route) =>
    route.fulfill(ok([{ name: 'Change reviewer', stewardship: view() }])),
  );
  await page.route('**/agents/reviewer/stewardship', (route) => {
    const command = route.request().postDataJSON();
    state.commands.push(command);
    if (command.expectedRevision !== state.revision)
      return route.fulfill({
        status: 409,
        json: { success: false, error: 'This agent changed.' },
      });
    state.revision += 1;
    if (command.action === 'suspend') {
      state.suspended = true;
      state.may = ['offer', 'resume'];
    } else if (command.action === 'resume') {
      state.suspended = false;
      state.may = ['offer', 'suspend'];
    } else if (command.action === 'offer') {
      state.offer = { to: ben, by: ada };
      state.may = ['offer', 'cancel', 'suspend'];
    } else if (command.action === 'accept') {
      state.offer = undefined;
      state.left = false;
      state.maintainer = state.me;
      state.may = ['offer', 'suspend'];
    }
    return route.fulfill(
      ok({
        view: view(),
        ...(command.action === 'suspend'
          ? { stop: { interrupted: 2, stillRunning: 0, failed: 0 } }
          : {}),
      }),
    );
  });
  await page.addStyleTag({
    content: resolveCssImports(resolve('src-ui/src/index.css')),
  });
  const dialog = page.getByRole('dialog', { name: 'Agent profile' });
  const open = async () => {
    await page
      .getByRole('button', { name: 'View profile for Change reviewer' })
      .click();
    await dialog.getByText('Change reviewer', { exact: true }).waitFor();
  };
  return { ...harness, state, dialog, open, reach };
}

test.each([390, 1440])(
  'suspend, resume and hand over an Agent at %ipx',
  async (width) => {
    const { page, browser, errors, state, dialog, open } = await mount(width);
    try {
      await open();
      await dialog.getByText('Idle', { exact: true }).waitFor();
      await dialog.getByText('Maria Chen', { exact: true }).waitFor();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        await captureSettledScreenshot(
          page,
          `${out}/profile-${width}-${theme}.png`,
        );
      }
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      const offer = dialog.getByRole('button', { name: 'Offer' });
      expect(await offer.isDisabled()).toBe(true);
      if (width === 390)
        for (const control of [
          offer,
          dialog.getByRole('button', { name: /^Hand over to/ }),
          dialog.getByRole('button', { name: 'Suspend…' }),
          dialog.getByRole('button', { name: 'Assign work' }),
          dialog.getByRole('button', { name: 'Invite to this Task' }),
          dialog.getByRole('button', { name: 'More agent actions' }),
          dialog.getByRole('button', { name: 'Refresh profile' }),
        ])
          expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(
            44,
          );

      // Nothing is sent until the person confirms.
      await dialog.getByRole('button', { name: 'Suspend…' }).click();
      const confirm = page.getByRole('alertdialog');
      await confirm.waitFor();
      expect(state.commands).toEqual([]);
      await confirm
        .getByRole('button', { name: 'Suspend', exact: true })
        .click();
      await dialog.getByText('Suspended. Stopped 2 running chats.').waitFor();
      await dialog.getByText('Suspended', { exact: true }).waitFor();
      // A held Agent offers no way to start work.
      expect(
        await dialog
          .getByRole('button', { name: /Assign|Invite|Message|More agent/ })
          .count(),
      ).toBe(0);
      await captureSettledScreenshot(page, `${out}/suspended-${width}.png`);
      await dialog.getByRole('button', { name: 'Resume agent' }).click();
      await dialog.getByRole('button', { name: 'Assign work' }).waitFor();

      await dialog.getByRole('button', { name: /^Hand over to/ }).click();
      await page.getByRole('menuitemradio', { name: 'Ben Okafor' }).click();
      await offer.click();
      await dialog.getByText('Waiting for Ben Okafor to accept.').waitFor();
      // Still Maria's until Ben accepts.
      await dialog.getByText('Maria Chen', { exact: true }).waitFor();
      expect(state.commands).toEqual(
        [
          { action: 'suspend', expectedRevision: 4 },
          { action: 'resume', expectedRevision: 5 },
          { action: 'offer', expectedRevision: 6, to: ben.principalId },
        ].map((command) => ({
          ...command,
          projectId: 'project-id',
          expectedActor: ada.principalId,
        })),
      );
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);

test('the person named accepts an Agent whose maintainer left', async () => {
  const { page, browser, state, dialog, open } = await mount(390);
  try {
    state.me = ben;
    state.left = true;
    state.offer = { to: ben, by: ada };
    state.may = ['accept', 'decline'];
    await open();
    await dialog.getByText('Needs a maintainer', { exact: true }).waitFor();
    await dialog.getByText('Nobody yet').waitFor();
    await captureSettledScreenshot(page, `${out}/accept-390.png`);
    await dialog.getByRole('button', { name: 'Accept' }).click();
    // The handover list names people too. This is the Maintainer row.
    await dialog.locator('dd', { hasText: /^Ben Okafor$/ }).waitFor();
    await dialog.getByText('Available', { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});

test('each action rechecks the Agent and does nothing once it is held', async () => {
  const { page, browser, state, dialog, open } = await mount(1440);
  const calls = () =>
    page.evaluate(() => (window as unknown as { calls: string[] }).calls);
  try {
    await open();
    await dialog.getByRole('button', { name: 'Assign work' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(await calls()).toEqual(['assign']);
    await open();
    const invite = dialog.getByRole('button', { name: 'Invite to this Task' });
    await invite.waitFor();
    state.suspended = true;
    await invite.click();
    await dialog
      .getByText(/This agent is suspended/)
      .first()
      .waitFor();
    expect(await calls()).toEqual(['assign']);
  } finally {
    await browser.close();
  }
});

test('an older Station still shows the profile, with the maintainer unknown', async () => {
  const { browser, dialog, open, state } = await mount(390, 'older');
  try {
    await open();
    await dialog.getByText('Unknown', { exact: true }).waitFor();
    expect(
      await dialog.getByRole('button', { name: /Suspend|Offer/ }).count(),
    ).toBe(0);
    expect(state.commands).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a Station that could not be read shows no guess, and Refresh asks again', async () => {
  const { browser, dialog, open, reach } = await mount(390, 'unreadable');
  try {
    await open();
    await dialog.getByText('Unknown', { exact: true }).waitFor();
    reach.station = 'current';
    await dialog.getByRole('button', { name: 'Refresh profile' }).click();
    await dialog.getByText('Maria Chen', { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});

const teamFixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import TaskTeamInvitation from './src-ui/src/workspace-panes/TaskTeamInvitation';
const scope = {apiBase:location.origin, authorityKey:'reader', isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:location.origin, requestAuthority:scope}));
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={new QueryClient()}><DialogHistoryHostBoundary>
    <TaskTeamInvitation scope={scope} projectSlug="client-app" taskId="task" taskCreatedAt="2026-12-01T00:00:00.000Z"
      invitee={window.invitee} onClose={()=>{}} onPosted={()=>{}}/>
  </DialogHistoryHostBoundary></QueryClientProvider>);
`;
type SavedTeam = {
  id: string;
  name: string;
  revision: number;
  members: { id: string; revision: string }[];
};

test('a team saved for the Project is reused in another browser, and a changed Agent needs a new choice', async () => {
  const saved: SavedTeam[] = [];
  const writes: Record<string, unknown>[] = [];
  let definition = 'a';
  const mountTeams = async (width: number, invitee?: string) => {
    const harness = await scrollBrowserFixture(
      teamFixture,
      [],
      {
        viewport: { width, height: 844 },
        reducedMotion: 'reduce',
      },
      async (page) => {
        await page.addInitScript((id) => {
          (window as unknown as { invitee?: string }).invitee = id;
        }, invitee);
        const agents = ['reviewer', 'builder'].map((slug) => ({
          slug,
          name: slug === 'reviewer' ? 'Reviewer' : 'Builder',
          project: 'client-app',
          engineDisplayName: 'Claude Code',
          definitionFingerprint: `sha256:${(slug === 'builder' ? definition : 'a').repeat(64)}`,
        }));
        const ok = (data: unknown) => ({ json: { success: true, data } });
        await page.route('**/.well-known/station/v1', (route) =>
          route.fulfill({ json: handshake({ agentStewardship: true }) }),
        );
        await page.route('**/api/**', (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname;
          if (path === '/api/agents') return route.fulfill(ok(agents));
          if (path === '/api/orchestration/delegations/options')
            return route.fulfill(
              ok({
                environment: { kind: 'current', id: 'local', name: 'Local' },
                project: { slug: 'client-app', slugJoin: 'local' },
                targets: agents.map(({ slug, definitionFingerprint }) => ({
                  kind: 'agent',
                  id: slug,
                  ready: true,
                  definitionFingerprint,
                })),
              }),
            );
          if (path === '/api/tool-library/access')
            return route.fulfill(
              ok({
                principalId: ada.principalId,
                name: ada.display,
                station: { name: 'S', operator: true, canInstallTools: true },
                projects: [{ id: 'project-id', slug: 'client-app' }],
              }),
            );
          if (path.endsWith('/stewardship')) return route.fulfill(ok([]));
          if (path.endsWith('/teams')) {
            if (request.method() === 'POST') {
              const body = request.postDataJSON();
              writes.push(body);
              saved.push({
                id: '11111111-1111-4111-8111-111111111111',
                name: body.name,
                revision: 1,
                members: body.members,
              });
              return route.fulfill(ok(saved[0]));
            }
            return route.fulfill(ok({ canEdit: true, teams: saved }));
          }
          return route.abort();
        });
      },
    );
    await harness.page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    return harness;
  };

  const first = await mountTeams(390, 'reviewer');
  try {
    const { page } = first;
    page.setDefaultTimeout(8000);
    // The profile's Invite chose this Agent, and only this one.
    const reviewer = page.getByRole('checkbox', { name: /Reviewer/ });
    await expect.poll(() => reviewer.isChecked()).toBe(true);
    const builder = page.getByRole('checkbox', { name: /Builder/ });
    expect(await builder.isChecked()).toBe(false);
    await builder.check();
    await page.getByText('Save as a team').click();
    await page.getByLabel('Team name').fill('Triage');
    await page.getByRole('button', { name: 'Save team' }).click();
    await page.getByText('Team saved for this Project.').waitFor();
    expect(writes).toEqual([
      {
        projectId: 'project-id',
        expectedActor: ada.principalId,
        expectedRevision: 0,
        name: 'Triage',
        members: [
          { id: 'reviewer', revision: expect.stringMatching(/^[a-f0-9]{64}$/) },
          { id: 'builder', revision: expect.stringMatching(/^[a-f0-9]{64}$/) },
        ],
      },
    ]);
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    await captureSettledScreenshot(page, `${out}/team-390.png`);
  } finally {
    await first.browser.close();
  }

  definition = 'b';
  const second = await mountTeams(1440);
  try {
    const { page, errors } = second;
    page.setDefaultTimeout(8000);
    await page.getByRole('button', { name: /^Saved team/ }).click();
    await page.getByRole('button', { name: 'Triage', exact: true }).click();
    await expect
      .poll(() => page.getByRole('checkbox', { name: /Reviewer/ }).isChecked())
      .toBe(true);
    expect(
      await page.getByRole('checkbox', { name: /Builder/ }).isChecked(),
    ).toBe(false);
    await page
      .getByText('Setup changed. Select again to include this agent.')
      .waitFor();
    await page.getByLabel('Expected deliverable').fill('A fix');
    await page.getByLabel('Proposed sign-off').fill('Maria');
    expect(
      await page
        .getByRole('button', { name: 'Review invitation' })
        .isDisabled(),
    ).toBe(true);
    await captureSettledScreenshot(page, `${out}/team-1440.png`);
    expect(errors).toEqual([]);
  } finally {
    await second.browser.close();
  }
});

test('resuming an Agent that was suspended when opened makes it available at once', async () => {
  const { browser, state, dialog, open } = await mount(390);
  try {
    state.suspended = true;
    state.may = ['offer', 'resume'];
    await open();
    await dialog.getByText('Suspended', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Resume agent' }).click();
    await dialog.getByText('Available', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Assign work' }).waitFor();
  } finally {
    await browser.close();
  }
});
