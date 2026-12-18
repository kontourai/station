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
import {RoomConversation} from './src-ui/src/components/room/RoomConversation';
import {RoomAgentProfile} from './src-ui/src/components/room/RoomAgentProfile';
const scope = {apiBase:location.origin, authorityKey:'reader', isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:location.origin, requestAuthority:scope}));
const root = createRoot(document.getElementById('root'));
const client = new QueryClient();
window.showRoom = enabled => {
  const rows = [
    {kind:'message', id:'question', author:{id:'ada', label:'Ada Morris', agent:false}, body:'Which changes still need review?'},
    {kind:'message', id:'answer', author:{id:'reviewer', label:'Change reviewer', agent:true,
      avatar:enabled ? <RoomAgentProfile name="Change reviewer" scope={scope} projectSlug="client-app" agentId="reviewer" requestedBy="Ada Morris"/> : undefined},
      body:'The new sign-in screen still needs a keyboard check.'}
  ];
  root.render(<QueryClientProvider client={client}><DialogHistoryHostBoundary>
    <div style={{height:'100dvh',maxWidth:760,margin:'auto',display:'flex',flexDirection:'column'}}>
      <RoomConversation label="Conversation" rows={rows} />
    </div>
  </DialogHistoryHostBoundary></QueryClientProvider>);
};
window.showRoom(false);
`;

test.each([390, 1440])(
  'inspect an Agent by keyboard or touch at %ipx',
  async (width) => {
    const { page, browser, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width, height: 844 },
      hasTouch: width === 390,
      isMobile: width === 390,
      reducedMotion: 'reduce',
    });
    try {
      const reads: string[] = [];
      const agent = {
        slug: 'reviewer',
        name: 'Change reviewer',
        project: 'client-app',
        description: 'Checks changes for accessibility and missing tests.',
        engineDisplayName: 'Claude Code',
        execution: { approvalMode: 'ask' },
        maxSteps: 30,
        available: false,
        unavailableFix: {
          kind: 'connection-broken',
          target: 'private-connection',
        },
        unavailableReason: 'Credentials missing for a private account',
      };
      const owner = {
        kind: 'human',
        id: 'human:test:ada',
        display: 'Maria Chen',
      };
      let canManage = true;
      await page.route('**/api/projects/client-app/access', (route) => {
        if (!canManage)
          return route.fulfill({ status: 403, json: { success: false } });
        const member = {
          principal: owner,
          role: 'admin',
          actions: [
            'view',
            'discuss',
            'edit',
            'execute',
            'approve',
            'manage-members',
            'manage-layouts',
          ],
          status: 'active',
          revision: 1,
          grantedBy: owner,
          updatedAt: '2026-12-01T12:00:00.000Z',
        };
        return route.fulfill({
          json: {
            success: true,
            data: {
              version: 'station.project-membership/v1',
              actingPrincipal: owner,
              scope: {
                stationId: 'local',
                localProjectId: 'project-id',
                localProjectSlug: 'client-app',
                portableProjectId: 'portable',
              },
              members: [
                member,
                {
                  ...member,
                  status: 'revoked',
                  principal: {
                    ...owner,
                    id: 'human:test:old',
                    display: 'Former admin',
                  },
                },
                {
                  ...member,
                  principal: {
                    kind: 'service',
                    id: 'service:setup',
                    display: 'Setup bot',
                  },
                },
              ],
              invitations: [],
            },
          },
        });
      });
      let updating = false;
      let denied = false;
      await page.route('**/api/agents', (route) => {
        reads.push(route.request().method());
        if (denied)
          return route.fulfill({
            status: 403,
            json: { success: false, error: 'Private diagnostic' },
          });
        return route.fulfill({
          json: {
            success: true,
            data: [agent],
            ...(updating ? { catalogState: 'reconciling' } : {}),
          },
        });
      });
      await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      const trigger = page.getByRole('button', {
        name: 'View profile for Change reviewer',
      });
      const dialog = page.getByRole('dialog', { name: 'Agent profile' });
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.setAttribute('data-theme', value);
          (window as unknown as { showRoom(on: boolean): void }).showRoom(
            false,
          );
        }, theme);
        await page.getByText('Change reviewer', { exact: true }).waitFor();
        await trigger.waitFor({ state: 'detached' });
        const out = resolve('.kontourai/room-agent-profile');
        await page.screenshot({ path: `${out}/before-${width}-${theme}.png` });
        await page.evaluate(() =>
          (window as unknown as { showRoom(on: boolean): void }).showRoom(true),
        );
        await trigger.waitFor();
        const box = await trigger.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(44);
        expect(box?.height).toBeGreaterThanOrEqual(44);
        if (width === 390) await trigger.click();
        else {
          await page.locator('.room-conversation__scroller').focus();
          await page.keyboard.press('Tab');
          expect(
            await trigger.evaluate((node) => node.matches(':focus-visible')),
          ).toBe(true);
          await page.keyboard.press('Enter');
        }
        await dialog.getByText('Unavailable', { exact: true }).waitFor();
        expect(
          await dialog.getByText('Check the engine connection.').count(),
        ).toBe(1);
        expect(
          await dialog.getByText(/private-connection|private account/).count(),
        ).toBe(0);
        await dialog
          .getByText('Maria Chen · Project admin')
          .waitFor({ timeout: 3000 });
        expect(await dialog.getByText(/Former admin|Setup bot/).count()).toBe(
          0,
        );
        expect(
          await dialog.evaluate(
            (node) =>
              node.scrollWidth <= node.clientWidth &&
              node.contains(document.activeElement),
          ),
        ).toBe(true);
        await page.evaluate(() =>
          Promise.all(
            document.getAnimations().map((animation) => animation.finished),
          ),
        );
        await page.screenshot({ path: `${out}/after-${width}-${theme}.png` });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        if (width === 1440)
          await expect
            .poll(() =>
              trigger.evaluate((node) => document.activeElement === node),
            )
            .toBe(true);
      }
      expect(reads).toEqual(['GET', 'GET']);
      canManage = false;
      updating = true;
      if (width === 390) await trigger.tap();
      else await trigger.click();
      await dialog.getByText('Agents are updating').waitFor();
      expect(await dialog.getByText('Claude Code').count()).toBe(0);
      updating = false;
      agent.unavailableFix.kind = 'model-connection';
      await dialog.getByRole('button', { name: 'Retry' }).click();
      await dialog.getByText('Claude Code').waitFor();
      await dialog.getByText('Check the provider settings.').waitFor();
      expect(
        await dialog.getByText(/private-connection|private account/).count(),
      ).toBe(0);
      await dialog.getByText('Owners and Admins').waitFor();
      expect(await dialog.getByText(/Maria Chen/).count()).toBe(0);
      denied = true;
      await dialog.getByRole('button', { name: 'Refresh profile' }).click();
      await dialog.getByText("Couldn't load agent profile").waitFor();
      expect(
        await dialog.getByText(/Claude Code|Private diagnostic/).count(),
      ).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
