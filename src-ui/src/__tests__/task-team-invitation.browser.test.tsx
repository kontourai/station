import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import TaskTeamInvitation from './src-ui/src/workspace-panes/TaskTeamInvitation';
const client = new QueryClient();
const scope = {apiBase:location.origin, authorityKey:'reader',isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:location.origin,requestAuthority:scope}));
function Room(){
  const [task,setTask] = React.useState('');
  return task ? <TaskTeamInvitation scope={scope} projectSlug="store" taskId={task} taskCreatedAt="2026-12-01T00:00:00.000Z"
    onClose={()=>setTask('')} onPosted={()=>setTask('')}/> :
    <><button onClick={()=>setTask('first')}>First Task</button><button onClick={()=>setTask('second')}>Second Task</button></>;
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><DialogHistoryHostBoundary><Room/></DialogHistoryHostBoundary></QueryClientProvider>);
`;

test.each([390, 1440])(
  'reuse a Project team and recheck the exact members before posting at %ipx',
  async (width) => {
    const { page, browser, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width, height: 844 },
      isMobile: width === 390,
      hasTouch: width === 390,
      reducedMotion: 'reduce',
    });
    try {
      page.setDefaultTimeout(4000);
      const agents = [
        {
          slug: 'investigator',
          name: 'Investigator',
          project: 'store',
          engineDisplayName: 'Station',
        },
        {
          slug: 'builder',
          name: 'Builder',
          project: 'store',
          engineDisplayName: 'Claude Code',
        },
        {
          slug: 'verifier',
          name: 'Verifier',
          project: 'store',
          engineDisplayName: 'Codex',
        },
        { slug: 'hidden', name: 'Other Project', project: 'private' },
      ];
      const firstDefinition = `sha256:${'a'.repeat(64)}`;
      let builderDefinition = firstDefinition;
      let builderTarget = firstDefinition;
      let projectVerified = true;
      let suspended = false;
      let denied = false;
      const posts: Record<string, unknown>[] = [];
      const unexpected: string[] = [];
      await page.route('**/api/**', (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path === '/api/agents')
          return denied
            ? route.fulfill({ status: 403, json: { success: false } })
            : route.fulfill({
                json: {
                  success: true,
                  data: agents.map((agent) => ({
                    ...agent,
                    execution: { credentialProfileRef: 'private-profile' },
                    definitionFingerprint:
                      agent.slug === 'builder'
                        ? builderDefinition
                        : firstDefinition,
                  })),
                },
              });
        if (
          path === '/api/orchestration/delegations/options' &&
          req.postDataJSON().projectSlug === 'store'
        )
          return route.fulfill({
            json: {
              success: true,
              data: {
                environment: { kind: 'current', id: 'local', name: 'Local' },
                project: projectVerified
                  ? { slug: 'store', slugJoin: 'local' }
                  : undefined,
                targets: agents.map(({ slug }) => ({
                  kind: 'agent',
                  definitionFingerprint:
                    slug === 'builder' ? builderTarget : firstDefinition,
                  id: slug,
                  ready: slug !== 'builder' || !suspended,
                })),
              },
            },
          });
        if (path === '/api/tasks/second/room/messages') {
          const input = req.postDataJSON();
          posts.push(input);
          const hash = 'a'.repeat(64);
          return route.fulfill({
            json: {
              success: true,
              data: {
                kind: 'committed',
                receipt: {
                  schemaVersion: 'station.project-task-room-append-receipt/v1',
                  proposalId: input.proposalId,
                  proposalDigest: hash,
                  envelopeDigest: hash,
                  coordinate: { channelId: 'room', epoch: 1, seq: 1 },
                  checkpoint: {
                    channelId: 'room',
                    epoch: 1,
                    throughSeq: 1,
                    checkpointDigest: hash,
                    retainedAnchorSeq: 0,
                    retainedAnchorDigest: hash,
                  },
                  committedAt: '2026-12-01T00:00:00.000Z',
                  assurance: 'L0',
                },
              },
            },
          });
        }
        unexpected.push(path);
        return route.abort();
      });
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      await button('First Task').click();
      for (const name of ['Investigator', 'Builder', 'Verifier']) {
        const box = page.getByRole('checkbox', { name: new RegExp(name) });
        await box.waitFor();
        if (width === 390) await box.tap();
        else {
          await box.focus();
          await page.keyboard.press('Space');
        }
        expect(await box.isChecked()).toBe(true);
      }
      expect(await page.getByText('Other Project').count()).toBe(0);
      await button('Save team').click();
      await page.getByText(/Team saved/).waitFor();
      expect(
        await page.evaluate(() => JSON.stringify(sessionStorage)),
      ).not.toMatch(/private-profile|Claude Code|Investigator/);
      await page.keyboard.press('Escape');
      builderDefinition = `sha256:${'b'.repeat(64)}`;
      builderTarget = builderDefinition;
      await button('Second Task').click();
      const builder = page.getByRole('checkbox', { name: /Builder/ });
      await builder.waitFor();
      expect(await builder.isChecked()).toBe(false);
      await page
        .getByText('Setup changed. Select again to include this agent.')
        .waitFor();
      await builder.check();
      await page.getByText('3 of 3 selected agents available.').waitFor();
      await button('Save team').click();
      await page
        .getByLabel('Expected deliverable')
        .fill('Patch and test results');
      await page.getByLabel('Proposed sign-off').fill('Release manager');
      const budget = page.getByLabel('Proposed spending limit (USD, optional)');
      await budget.fill('-10');
      expect(await button('Review invitation').isDisabled()).toBe(true);
      await budget.fill('12.50');
      const capture = async (stage: string) => {
        for (const theme of ['light', 'dark']) {
          await page.evaluate(
            (value) =>
              document.documentElement.setAttribute('data-theme', value),
            theme,
          );
          const dialog = page.getByRole('dialog');
          expect(
            await dialog.evaluate(
              (node) =>
                node.scrollWidth <= node.clientWidth &&
                node.contains(document.activeElement),
            ),
          ).toBe(true);
          await page.screenshot({
            path: resolve(
              `.kontourai/task-team/${stage}-${width}-${theme}.png`,
            ),
          });
        }
      };
      await capture('members');
      const review = button('Review invitation');
      const post = button('Post invitation');
      await review.click();
      await capture('review');
      await page.getByText(/Proposed spending limit · USD 12.50/).waitFor();
      builderTarget = firstDefinition;
      await post.click();
      await page.getByText('2 of 3 selected agents available.').waitFor();
      expect(await review.isDisabled()).toBe(true);
      expect(posts).toHaveLength(0);
      await page.getByText('Claude Code · Availability unknown').waitFor();
      builderTarget = builderDefinition;
      await button('Refresh availability').click();
      await page.getByText('3 of 3 selected agents available.').waitFor();
      await review.click();
      suspended = true;
      await post.click();
      await page.getByText('Claude Code · Unavailable').waitFor();
      await page.getByText('2 of 3 selected agents available.').waitFor();
      expect(await review.isDisabled()).toBe(true);
      expect(posts).toHaveLength(0);
      await page.getByRole('checkbox', { name: /Builder/ }).uncheck();
      await review.click();
      agents[0].engineDisplayName = 'New engine';
      await post.click();
      await page.getByText('New engine · Available').waitFor();
      expect(posts).toHaveLength(0);
      expect(await review.isDisabled()).toBe(true);
      await page.getByRole('checkbox', { name: /Investigator/ }).check();
      await review.click();
      projectVerified = false;
      await post.click();
      await page.getByText('Couldn’t check Project agents').waitFor();
      expect(posts).toHaveLength(0);
      projectVerified = true;
      await button('Retry').click();
      await review.click();
      denied = true;
      await post.click();
      await page.getByText('Couldn’t check Project agents').waitFor();
      expect(await page.getByText(/Verifier/).count()).toBe(0);
      expect(posts).toHaveLength(0);
      denied = false;
      await button('Retry').click();
      await review.click();
      await page.getByText(/Everyone who can read/).waitFor();
      await post.click();
      await button('First Task').waitFor();
      expect(posts).toEqual([
        {
          proposalId: expect.any(String),
          occurredAt: expect.any(String),
          expectedTaskCreatedAt: '2026-12-01T00:00:00.000Z',
          text: 'Team invitation\n• Investigator (investigator)\n• Verifier (verifier)\nDeliverable · Patch and test results\nProposed spending limit · USD 12.50\nProposed sign-off · Release manager\nNo work started or spending authorized.',
        },
      ]);
      await button('First Task').click();
      expect(await budget.inputValue()).toBe('');
      await page.getByRole('checkbox', { name: /Investigator/ }).check();
      await button('Save team').click();
      await page.getByText(/Team saved/).waitFor();
      await page.keyboard.press('Escape');
      agents.splice(1, 1, {
        slug: 'another-builder',
        name: 'Builder',
        project: 'store',
        engineDisplayName: 'Station',
      });
      await button('First Task').click();
      await page.getByText('2 of 3 selected agents available.').waitFor();
      expect(
        await page.getByRole('checkbox', { name: /Builder/ }).isChecked(),
      ).toBe(false);
      await button('Remove missing members (1)').click();
      await page.getByText('2 of 2 selected agents available.').waitFor();
      await button('Save team').click();
      await page.getByText(/Team saved/).waitFor();
      await page.keyboard.press('Escape');
      agents.splice(0, 3);
      await button('Second Task').click();
      await page
        .getByText('There are no visible agents in this Project.')
        .waitFor();
      expect(await review.isDisabled()).toBe(true);
      await button('Remove missing members (2)').click();
      await button('Remove saved team').click();
      await page.getByText('Saved team removed.').waitFor();
      expect(posts).toHaveLength(1);
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  30000,
);
