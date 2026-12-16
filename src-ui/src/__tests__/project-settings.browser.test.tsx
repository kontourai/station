import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'esbuild';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { fixtures } from './project-settings-fixtures';
import {
  scrollBrowserFixture,
  serveInterfaceFonts,
} from './scroll-browser-fixture';

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
createRoot(document.getElementById('root')).render(<NavigationProvider><DialogHistoryHostBoundary><div style={{position:'fixed',inset:0,height:'calc(100dvh - 72px)',display:'flex',flexDirection:'column',overflow:'visible','--dock-bottom-clearance':'72px'}}><ProjectSettingsView slug="demo"/></div></DialogHistoryHostBoundary></NavigationProvider>);
`;

test('phone Memory keeps its header in place while the last note scrolls above the dock', async () => {
  const memoryFixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {DialogHistoryHostBoundary} from './src-ui/src/components/DialogHistoryHost';
    import {ProjectSettingsView} from './src-ui/src/views/ProjectSettingsView';
    setClientCredentialResolver(() => ({
      origin: 'http://station.test',
      requestAuthority: {
        apiBase: 'http://station.test',
        authorityKey: 'fixture',
        isCurrent: () => true,
      },
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={client}>
        <NavigationProvider>
          <DialogHistoryHostBoundary>
            <main className="main-content" style={{ height: '100dvh', '--dock-slot-size': '53px' }}>
              <div className="content-view">
                <div className="route-transition"><ProjectSettingsView slug="demo" /></div>
              </div>
              <div data-testid="fixture-dock" style={{
                position: 'fixed', inset: 'auto 0 0', height: 'var(--dock-bottom-clearance)', zIndex: 9200,
              }}>Inbox</div>
            </main>
          </DialogHistoryHostBoundary>
        </NavigationProvider>
      </QueryClientProvider>
    );
  `;
  const { browser, page, errors } = await scrollBrowserFixture(
    memoryFixture,
    [fixtures],
    {
      viewport: { width: 390, height: 680 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    },
    async (browserPage) => {
      await browserPage.route(
        'http://station.test/api/projects/demo/memory',
        (route) =>
          route.fulfill({
            json: {
              success: true,
              data: {
                notes: ['First note', 'Second note', 'Third note'].map(
                  (title, index) => ({
                    id: String(index),
                    title,
                    updatedAt: '2026-11-17T00:00:00Z',
                    updatedBy: { kind: 'person', label: 'Project owner' },
                  }),
                ),
              },
            },
          }),
      );
    },
  );
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(resolve(import.meta.dirname, '../index.css')) +
        resolveCssImports(
          resolve(import.meta.dirname, '../app-shell/route-transition.css'),
        ),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    await page
      .getByLabel('Project settings section', { exact: true })
      .selectOption('memory');
    const edit = page.getByRole('button', { name: 'Edit note: Third note' });
    const remove = page.getByRole('button', {
      name: 'Delete note: Third note',
    });
    await edit.waitFor();
    const heading = page.getByRole('heading', {
      name: 'Demo project',
      exact: true,
    });
    const pane = page.locator('.project-settings__body');
    const dock = page.getByTestId('fixture-dock');
    const dockTop = (await dock.boundingBox())!.y;
    const headingTop = (await heading.boundingBox())!.y;
    const paneBox = (await pane.boundingBox())!;
    expect(paneBox.y + paneBox.height).toBeLessThanOrEqual(dockTop);
    const hittableAboveDock = (control: typeof edit) =>
      control.evaluate((element, boundary) => {
        const { left, top, width, height, bottom } =
          element.getBoundingClientRect();
        return (
          bottom <= boundary &&
          element.contains(
            document.elementFromPoint(left + width / 2, top + height / 2),
          )
        );
      }, dockTop);
    await pane.hover();
    await page.mouse.wheel(0, 1000);
    await expect.poll(() => hittableAboveDock(edit)).toBe(true);
    expect(await hittableAboveDock(remove)).toBe(true);
    expect((await heading.boundingBox())!.y).toBeCloseTo(headingTop, 0);
    await page.mouse.wheel(0, -1000);
    await expect
      .poll(() => pane.evaluate((element) => element.scrollTop))
      .toBe(0);
    await page
      .getByRole('button', { name: 'Delete note: Second note' })
      .focus();
    await page.keyboard.press('Tab');
    expect(
      await edit.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    expect(await hittableAboveDock(edit)).toBe(true);
    await page.keyboard.press('Tab');
    expect(
      await remove.evaluate((element) => element === document.activeElement),
    ).toBe(true);
    expect(await hittableAboveDock(remove)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('project settings remain usable above the dock at phone and desktop widths in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    fixtures,
  ]);
  page.setDefaultTimeout(5000);
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    await page.addStyleTag({
      content:
        'html,body,#root{height:100%;margin:0;overflow:hidden}*,*::before,*::after{box-sizing:border-box}',
    });
    const out = resolve('.kontourai/project-settings-audit');
    mkdirSync(out, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('workspace');
        else
          await page
            .getByRole('link', { name: 'Workspace', exact: true })
            .click();
        await page
          .locator('#section-workspace')
          .evaluate((element) => element.focus({ preventScroll: true }));
        expect(
          await page.getByRole('textbox', { name: 'Name *' }).count(),
        ).toBe(0);
        // Before any animation settles: the previous pass ended on Danger
        // zone, and a fading fill read as a second selected tab.
        expect(
          await page
            .getByRole('link', {
              name: 'Danger zone',
              exact: true,
              includeHidden: true,
            })
            .evaluate((element) => getComputedStyle(element).backgroundColor),
        ).toBe('rgba(0, 0, 0, 0)');
        // The stale checkout warning renders in the Workspace section.
        await page
          .locator('#section-workspace')
          .getByTestId('project-checkout-stale')
          .waitFor();
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        await page.locator('.project-settings__body').evaluate((element) => {
          element.scrollTop = 0;
          for (
            let parent = element.parentElement;
            parent;
            parent = parent.parentElement
          )
            parent.scrollTop = 0;
        });
        await page.mouse.move(0, 0);
        await page.evaluate(() =>
          Promise.all(
            document.getAnimations().map((animation) => animation.finished),
          ),
        );
        const nav = page.getByRole('navigation', {
          name: 'Project settings sections',
          includeHidden: true,
        });
        expect(await nav.locator('[aria-current="location"]').count()).toBe(1);
        expect(
          await nav
            .getByRole('link', {
              name: 'Workspace',
              exact: true,
              includeHidden: true,
            })
            .getAttribute('aria-current'),
        ).toBe('location');
        const leafLines = await page
          .locator('.project-settings__identity-path .station-path__value')
          .last()
          .evaluate((element) => {
            const walker = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
            );
            let last: Node | null = null;
            while (walker.nextNode()) last = walker.currentNode;
            if (!last?.textContent?.endsWith('station'))
              throw new Error('Expected fixture path leaf');
            const range = document.createRange();
            range.setStart(last, last.textContent.length - 7);
            range.setEnd(last, last.textContent.length);
            return new Set(Array.from(range.getClientRects(), (rect) => rect.y))
              .size;
          });
        expect(leafLines).toBe(1);
        await page.screenshot({ path: `${out}/${width}-${theme}.png` });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        const windowScroll = await page.evaluate(() => window.scrollY);
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('basic-info');
        else
          await page
            .getByRole('link', { name: 'Basic info', exact: true })
            .click();
        expect(await page.evaluate(() => window.scrollY)).toBe(windowScroll);
        expect(await page.locator('#section-workspace').isVisible()).toBe(
          false,
        );
        const name = page.getByRole('textbox', { name: 'Name *' });
        const save = page.getByRole('button', {
          name: 'Save',
          exact: true,
        });
        const header = page.locator('.detail-header');
        const cleanHeader = await header.boundingBox();
        expect(await save.isVisible()).toBe(false);
        await name.fill('Unsaved project title');
        await save.waitFor();
        expect((await header.boundingBox())?.height).toBe(cleanHeader?.height);
        const icon = await page
          .getByRole('button', { name: 'Choose project icon' })
          .boundingBox();
        expect(icon!.width).toBeGreaterThanOrEqual(44);
        expect(icon!.height).toBeGreaterThanOrEqual(44);
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('agents');
        else
          await page.getByRole('link', { name: 'Agents', exact: true }).click();
        expect(await name.isVisible()).toBe(false);
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('overview');
        else
          await page
            .getByRole('link', {
              name: 'Overview and notifications',
              exact: true,
            })
            .click();
        await page
          .getByRole('combobox', { name: 'Notify me', exact: true })
          .selectOption('all');
        expect(
          await page.locator('html').getAttribute('data-fixture-notification'),
        ).toBe('all');
        expect(await save.isVisible()).toBe(true);
        await page.getByRole('button', { name: 'Back to project' }).click();
        const discardDraft = page.getByRole('dialog', {
          name: 'Unsaved Changes',
        });
        await discardDraft.getByRole('button', { name: 'Cancel' }).click();
        expect(await save.isVisible()).toBe(true);

        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('basic-info');
        else
          await page
            .getByRole('link', { name: 'Basic info', exact: true })
            .click();
        expect(await name.inputValue()).toBe('Unsaved project title');
        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('agents');
        else
          await page.getByRole('link', { name: 'Agents', exact: true }).click();
        const agent = page.getByRole('checkbox', {
          name: /Make Builder available/,
        });
        await page.locator('label[for="project-agent-builder"]').click();
        expect(await agent.isChecked()).toBe(false);
        await page.locator('label[for="project-agent-builder"]').click();
        await save.press('Enter');
        await save.waitFor({ state: 'hidden' });
        expect(
          await page
            .getByRole('button', { name: 'Back to project' })
            .evaluate((element) => element === document.activeElement),
        ).toBe(true);
        await page.screenshot({ path: `${out}/agents-${width}-${theme}.png` });
        for (const [key, sectionName, labels] of [
          [
            'overview',
            'Overview and notifications',
            [
              ['Resolve idle Tasks', /Moves an Idle Task to Resolved/],
              ['Notify me', /Nothing is sent to a device/],
            ],
          ],
          [
            'new-chat',
            'New chats',
            [
              [
                'Starting model',
                /AI model above|Agent’s own model|starting model/,
              ],
              ['Starting approval mode', /approval mode below/],
              ['Set approval mode', /Full access requires permission/],
            ],
          ],
        ] as const) {
          if (width <= 768)
            await page
              .getByLabel('Project settings section', { exact: true })
              .selectOption(key);
          else
            await page
              .getByRole('link', { name: sectionName, exact: true })
              .click();

          for (const [label, hint] of labels) {
            const choice = page.getByRole('combobox', {
              name: label,
              exact: true,
            });
            await page
              .locator('label')
              .filter({ hasText: new RegExp(`^${label}$`) })
              .click();
            expect(
              await choice.evaluate(
                (element) => document.activeElement === element,
              ),
            ).toBe(true);
            expect(
              await choice.evaluate((element) => {
                const id = element.getAttribute('aria-describedby');
                const description = id ? document.getElementById(id) : null;
                return description?.textContent;
              }),
            ).toMatch(hint);
            await choice.scrollIntoViewIfNeeded();
            const measure = () =>
              choice.evaluate((element) => {
                const box = element.getBoundingClientRect();
                const chevron =
                  element.nextElementSibling?.getBoundingClientRect();
                if (!chevron) throw new Error('Expected an inset chevron');
                return {
                  appearance: getComputedStyle(element).appearance,
                  start: chevron.left - box.left,
                  end: box.right - chevron.right,
                  width: chevron.width,
                  hits44: [-21, 21].every(
                    (offset) =>
                      document.elementFromPoint(
                        box.x + box.width / 2,
                        box.y + box.height / 2 + offset,
                      ) === element,
                  ),
                };
              });
            const ltr = await measure();
            expect(ltr.appearance).toBe('none');
            expect(ltr.end).toBeGreaterThan(8);
            expect(ltr.width).toBeGreaterThan(8);
            if (width <= 768) expect(ltr.hits44).toBe(true);
            await page.evaluate(() => {
              document.documentElement.dir = 'rtl';
            });
            expect((await measure()).start).toBeCloseTo(ltr.end, 0);
            await page.evaluate(() => {
              document.documentElement.dir = '';
            });
          }
        }

        if (width <= 768)
          await page
            .getByLabel('Project settings section', { exact: true })
            .selectOption('danger');
        else
          await page
            .getByRole('link', { name: 'Danger zone', exact: true })
            .click();
        const remove = page.getByRole('button', {
          name: 'Delete Project',
          exact: true,
        });
        await page.locator('.project-settings__body').evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        const bounds = await remove.boundingBox();
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(900 - 72);
        await page.screenshot({ path: `${out}/danger-${width}-${theme}.png` });
        await remove.click();
        await page
          .getByRole('alertdialog', { name: 'Delete Project' })
          .waitFor();
        await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      }
    }
    expect(errors).toEqual([]);
  } catch (error) {
    await page.screenshot({
      path: resolve('.kontourai/project-settings-audit/failure.png'),
    });
    throw error;
  } finally {
    await browser.close();
  }
}, 60000);

test('account conflict recovery is legible at phone and desktop widths in both themes', async () => {
  const accountFixture = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { AccountIdentityConflict } from './src-ui/src/components/AccountIdentityConflict';
    createRoot(document.getElementById('root')).render(<main style={{padding:'24px'}}><AccountIdentityConflict apiBase="http://station.test" onRecovered={()=>{}} /></main>);
  `;
  const accountMocks: Plugin = {
    name: 'account-conflict-fixture',
    setup(builder) {
      builder.onResolve(
        {
          filter: /^@kontourai\/station-sdk\/(account-authentication|client)$/,
        },
        (args) => ({ path: args.path, namespace: 'account-fixture' }),
      );
      builder.onLoad(
        { filter: /.*/, namespace: 'account-fixture' },
        (args) => ({
          loader: 'js',
          contents: args.path.endsWith('/client')
            ? 'export class StationHttpError extends Error {}; export const envelopeReasons = () => [];'
            : 'export async function runAccountOperation() {}',
        }),
      );
    },
  };
  const { browser, page, errors } = await scrollBrowserFixture(accountFixture, [
    accountMocks,
  ]);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    const out = resolve('.kontourai/account-conflict-visual');
    mkdirSync(out, { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const button = page.getByRole('button', {
          name: 'Sign out of account',
        });
        await button.evaluate(async (element) => {
          await Promise.all(
            element
              .getAnimations()
              .map((animation) => animation.finished.catch(() => undefined)),
          );
        });
        expect(await button.isVisible()).toBe(true);
        expect(
          await page
            .getByText(
              'This browser is signed in to a Station account. Sign out of that account to use owner controls.',
            )
            .isVisible(),
        ).toBe(true);
        await page.screenshot({ path: `${out}/${theme}-${width}.png` });
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('invitation setup and its created link remain usable at both widths and themes', async () => {
  const invitationFixture = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {humanPrincipal} from '@kontourai/station-contracts/principal';
    import {PROJECT_MEMBER_ROLES,PROJECT_MEMBERSHIP_VERSION} from '@kontourai/station-contracts/project-membership';
    import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
    import {AccessSection} from './src-ui/src/views/project-settings/AccessSection';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
    import {ConnectionsProvider} from '@kontourai/station-connect';
    import {_setApiBase} from '@kontourai/station-sdk';
    _setApiBase('http://station.test');
    const owner=humanPrincipal('deployment','owner','Station owner');
    const at=new Date().toISOString();
    const invitation={id:'invite-one',recipientEmail:null,role:'viewer',actions:['view'],invitedBy:owner,status:'pending',expiresAt:new Date(Date.now()+7*86400_000).toISOString(),createdAt:at};
    const view={version:PROJECT_MEMBERSHIP_VERSION,actingPrincipal:owner,invitationOrigin:'http://127.0.0.1:45678',scope:{stationId:'station-one',localProjectId:'one',localProjectSlug:'example',portableProjectId:'prj_one'},members:[{principal:owner,role:'owner',actions:PROJECT_MEMBER_ROLES.owner,status:'active',revision:1,grantedBy:owner,updatedAt:at}],invitations:[]};
    setClientCredentialResolver(()=>({origin:'http://station.test',requestAuthority:{apiBase:'http://station.test',authorityKey:'fixture',isCurrent:()=>true}}));
    window.fetch=async(input,init)=>{
      const path=new URL(String(input),'http://station.test').pathname;
      if(path==='/api/feature-previews') return Response.json({success:true,data:[{id:'dynamic-route-publications',enabled:true}]});
      if(path==='/api/attention') return Response.json({success:true,data:{items:window.offerRoute?[{kind:'device-pairing',viewerCanDecide:true,requiresAccountBinding:true,source:{requestId:'one'}}]:[]}});
      if(path==='/api/system/routes' && window.interruptRoutes){
        window.interruptRoutes=false;
        throw new TypeError('Network unavailable');
      }
      if(path==='/api/system/routes') return Response.json({environmentId:'station-one',routes:[{kind:'tailscale-https',url:'https://design.team.example'}],invitation:window.offerRoute ? {defaultOrigin:view.invitationOrigin,passwordOrigins:['https://design.team.example']} : undefined});
      if(path==='/api/pairing/endpoint-check') return Response.json({...JSON.parse(init.body),result:'same-station'});
      if(path==='/api/projects/example/access') return Response.json({success:true,data:view});
      if(path==='/api/projects/example/access/invitations' && init?.method==='POST') {
        const requested=JSON.parse(init.body);
        const created={...invitation,id:"invite-"+(view.invitations.length+1),recipientEmail:requested.email,role:requested.role,actions:PROJECT_MEMBER_ROLES[requested.role],expiresAt:requested.expiresAt};
        view.invitations.push(created);
        return Response.json({success:true,data:{token:'k'.repeat(43),invitation:created}});
      }
      throw new Error('Unexpected invitation fixture request: '+path);
    };
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    window.addEventListener('guest-request-decided',()=>{
      window.offerRoute=false;
      void client.invalidateQueries();
    });
    window.addEventListener('interrupt-routes',()=>{ window.interruptRoutes=true; });
    window.addEventListener('guest-route-ready',()=>{
      window.offerRoute=true;
      void client.invalidateQueries();
    });
    window.addEventListener('guest-origin-ready',()=>{
      view.invitationOrigin='https://192.168.1.20:8443';
      void client.invalidateQueries();
    });
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><NavigationProvider><main style={{width:'100%',maxWidth:'1000px',boxSizing:'border-box',margin:'auto',padding:'16px'}}><ConnectionsProvider seedDefault={false}><AccessSection slug="example" projectId="one"/></ConnectionsProvider></main></NavigationProvider></QueryClientProvider>);
  `;
  const authorityFixture: Plugin = {
    name: 'invitation-authority-fixture',
    setup(builder) {
      builder.onResolve({ filter: /ApiBaseContext$/ }, () => ({
        path: 'ApiBaseContext',
        namespace: 'invitation-authority',
      }));
      builder.onLoad(
        { filter: /.*/, namespace: 'invitation-authority' },
        () => ({
          loader: 'js',
          contents:
            "export const useHostRequestAuthorityScope=()=>({apiBase:'http://station.test',authorityKey:'fixture',isCurrent:()=>true});",
        }),
      );
    },
  };
  const { browser, page, errors } = await scrollBrowserFixture(
    invitationFixture,
    [authorityFixture],
    {},
    serveInterfaceFonts,
  );
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    expect(
      await page.evaluate(
        async () => (await document.fonts.load('400 16px "DM Sans"')).length,
      ),
    ).toBeGreaterThan(0);
    const out = resolve('.kontourai/invitation-journey-audit');
    mkdirSync(out, { recursive: true });
    page.setDefaultTimeout(5000);
    const create = page.getByRole('button', { name: 'Create link' });
    const checkSteps = async () => {
      const steps = page
        .getByRole('list', { name: 'Invitation steps' })
        .getByRole('listitem');
      const rows = await steps.evaluateAll((items) =>
        items.map((item) => Math.round(item.getBoundingClientRect().top)),
      );
      expect(rows).toHaveLength(3);
      expect(new Set(rows).size).toBe(1);
      const title = await page
        .getByRole('heading', { name: 'People and access' })
        .boundingBox();
      const first = await steps.first().boundingBox();
      expect(Math.abs(title!.x - first!.x)).toBeLessThanOrEqual(1);
      const typography = await page
        .getByRole('heading')
        .evaluateAll((headings) =>
          headings.map((node) => {
            const style = getComputedStyle(node);
            return [style.fontFamily, style.fontSize, style.fontWeight];
          }),
        );
      expect(typography.length).toBeGreaterThan(2);
      for (const heading of typography) expect(heading).toEqual(typography[0]);
    };
    try {
      const setup = page.getByRole('button', { name: 'Sign-in address' });
      await setup.waitFor();
      for (const theme of ['dark', 'light']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await setup.focus();
          expect(await page.getByText('This computer only').isVisible()).toBe(
            true,
          );
          expect(await page.getByText(/127\.0\.0\.1/).count()).toBe(0);
          expect(await create.count()).toBe(0);
          expect(
            await page.getByRole('button', { name: 'Copy link' }).count(),
          ).toBe(0);
          const stats = await setup.evaluate((button) => {
            const box = button.getBoundingClientRect();
            const parent = button.parentElement!;
            return {
              height: box.height,
              gap:
                parent.getBoundingClientRect().right -
                box.right -
                Number.parseFloat(getComputedStyle(parent).paddingRight),
              hit: button.contains(
                document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2,
                ),
              ),
            };
          });
          expect(stats.hit).toBe(true);
          expect(stats.height).toBeGreaterThanOrEqual(44);
          expect(Math.abs(stats.gap)).toBeLessThanOrEqual(1);
          await page.screenshot({
            path: `${out}/setup-${width}-${theme}.png`,
            fullPage: true,
            animations: 'disabled',
          });
        }
      }
      await page.evaluate(() =>
        window.dispatchEvent(new Event('guest-origin-ready')),
      );
      await create.waitFor();
      expect(
        await page
          .getByRole('heading', { name: 'Pending invitations' })
          .count(),
      ).toBe(0);
      expect(
        await page.getByRole('button', { name: /Invitation history/ }).count(),
      ).toBe(0);
      for (const theme of ['dark', 'light']) {
        await page.evaluate(
          (value) => document.documentElement.setAttribute('data-theme', value),
          theme,
        );
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await checkSteps();
          const fieldSize = await page
            .getByLabel('Project role')
            .evaluate((field) =>
              Number.parseFloat(getComputedStyle(field).fontSize),
            );
          if (width === 390) expect(fieldSize).toBeGreaterThanOrEqual(16);
          const box = await create.boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          const gap = await create.evaluate(
            (button) =>
              button.parentElement!.getBoundingClientRect().right -
              button.getBoundingClientRect().right,
          );
          expect(Math.abs(gap)).toBeLessThanOrEqual(1);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            path: `${out}/before-${width}-${theme}.png`,
            fullPage: true,
            animations: 'disabled',
          });
          const restrict = page.getByRole('checkbox', {
            name: 'Require a verified email address',
          });
          await restrict.press('Space');
          const address = page.getByRole('textbox', { name: 'Email address' });
          await address.waitFor();
          await page.getByText(/A local username alone/).waitFor();
          expect(await create.isDisabled()).toBe(true);
          await address.fill('guest@example.test');
          expect(await create.isEnabled()).toBe(true);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            path: `${out}/restricted-${width}-${theme}.png`,
            fullPage: true,
            animations: 'disabled',
          });
          await address.clear();
          await restrict.press('Space');
          await address.waitFor({ state: 'detached' });
          expect(await create.isEnabled()).toBe(true);
        }
      }
      // A medium-width pane must not strand the third step on its own.
      await page.setViewportSize({ width: 640, height: 900 });
      await checkSteps();
      await create.press('Enter');
      await page
        .getByRole('region', { name: 'Share this invitation' })
        .waitFor();
    } catch (cause) {
      await page.screenshot({
        path: `${out}/render-failed.png`,
        fullPage: true,
      });
      throw new Error(
        `Invitation fixture did not reach creation: ${JSON.stringify(errors)}; ${await page.locator('body').textContent()}`,
        { cause },
      );
    }
    await page.getByRole('button', { name: 'Cancel invitation' }).waitFor();
    expect(await create.count()).toBe(0);
    expect(
      await page
        .getByRole('button', { name: 'Copy link' })
        .evaluate((node) => node === document.activeElement),
    ).toBe(true);
    for (const theme of ['dark', 'light']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await checkSteps();
        expect(await page.getByText('This computer only').count()).toBe(0);
        expect(
          (await page
            .getByRole('button', { name: 'Invite another' })
            .boundingBox())!.height,
        ).toBeGreaterThanOrEqual(44);
        for (const name of [
          'Copy link',
          'Browser requests',
          'Cancel invitation',
        ]) {
          const action = page.getByRole('button', { name, exact: true });
          const geometry = await action.evaluate(async (button) => {
            await Promise.all(
              button.getAnimations().map((animation) => animation.finished),
            );
            const parent = button.parentElement!;
            const box = button.getBoundingClientRect();
            const style = getComputedStyle(parent);
            const right =
              parent.getBoundingClientRect().right -
              Number.parseFloat(style.paddingRight) -
              Number.parseFloat(style.borderRightWidth);
            return {
              gap: Math.abs(right - box.right),
              height: box.height,
              width: box.width,
            };
          });
          expect(geometry.gap, name).toBeLessThanOrEqual(1);
          expect(geometry.height, name).toBeGreaterThanOrEqual(44);
          expect(geometry.width, name).toBeLessThan(200);
        }
        const setup = page.getByRole('button', { name: 'Sharing setup' });
        expect(await setup.isEnabled()).toBe(true);
        expect((await setup.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(
          await page.getByRole('button', { name: 'Feature previews' }).count(),
        ).toBe(0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: `${out}/${width}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
    await page
      .locator('summary')
      .filter({ hasText: 'Invitation link' })
      .click();
    expect(
      await page.getByRole('textbox', { name: 'Invitation link' }).inputValue(),
    ).toMatch(/^https:\/\/192\.168\.1\.20:8443\/account\/join#invitation=/);
    await page.getByRole('button', { name: 'Invite another' }).press('Enter');
    expect(
      await page
        .getByRole('heading', { name: 'Invite a person' })
        .evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await create.isEnabled()).toBe(true);
    expect(
      await page.getByRole('textbox', { name: 'Invitation link' }).count(),
    ).toBe(0);
    await page.evaluate(() =>
      window.dispatchEvent(new Event('guest-route-ready')),
    );
    const review = page.getByRole('button', { name: 'Review', exact: true });
    await review.waitFor();
    const route = page.getByRole('combobox', { name: 'Guest sign-in address' });
    await route.selectOption('https://design.team.example');
    await page.getByText('Password only').waitFor();
    for (const theme of ['dark', 'light']) {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
          (t) => document.documentElement.setAttribute('data-theme', t),
          theme,
        );
        const reviewBox = await review.boundingBox();
        expect(reviewBox!.height).toBeGreaterThanOrEqual(44);
        const request = await page.getByText('1 browser request').boundingBox();
        expect(reviewBox!.y).toBeLessThan((await route.boundingBox())!.y);
        expect(reviewBox!.y).toBeLessThanOrEqual(request!.y);
        expect(reviewBox!.x).toBeGreaterThan(request!.x + request!.width);
        await page.screenshot({
          path: `${out}/review-${width}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
        const field = await route.evaluate((el) => ({
          height: el.getBoundingClientRect().height,
          size: parseFloat(getComputedStyle(el).fontSize),
          overflow: document.documentElement.scrollWidth > innerWidth,
        }));
        expect(field.height).toBeGreaterThanOrEqual(44);
        if (width === 390) expect(field.size).toBeGreaterThanOrEqual(16);
        expect(field.overflow).toBe(false);
        await page.locator('.invite-flow').screenshot({
          path: `${out}/routes-${width}-${theme}.png`,
          animations: 'disabled',
        });
        await page.evaluate(() =>
          window.dispatchEvent(new Event('interrupt-routes')),
        );
        await create.click();
        const retry = page.getByRole('button', { name: 'Retry' });
        await retry.scrollIntoViewIfNeeded();
        await retry.focus();
        expect(await create.isDisabled()).toBe(true);
        expect(
          await retry.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return (
              (innerWidth > 390 || box.height >= 44) &&
              document.documentElement.scrollWidth <= innerWidth &&
              button.contains(
                document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2,
                ),
              )
            );
          }),
        ).toBe(true);
        await page.locator('.invite-flow').screenshot({
          path: `${out}/route-retry-${width}-${theme}.png`,
          animations: 'disabled',
        });
        await retry.press('Enter');
        await page.getByText('Password only').waitFor();
        expect(
          await route.evaluate((el) => el === document.activeElement),
        ).toBe(true);
      }
    }
    await create.click();
    await page
      .locator('summary')
      .filter({ hasText: 'Invitation link' })
      .click();
    expect(
      await page.getByRole('textbox', { name: 'Invitation link' }).inputValue(),
    ).toMatch(/^https:\/\/design\.team\.example\/account\/join#/);
    await page.evaluate(() =>
      window.dispatchEvent(new Event('guest-request-decided')),
    );
    await page
      .getByRole('button', { name: 'Browser requests', exact: true })
      .click();
    expect(new URL(page.url()).pathname).toBe('/notifications');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('Layouts settings: closing Add layout puts focus back on the Add layout button', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [
    fixtures,
  ]);
  page.setDefaultTimeout(5000);
  try {
    const baseStyles = await page.addStyleTag({
      content:
        resolveCssImports(
          resolve(import.meta.dirname, '../components/editor-controls.css'),
        ) + resolveCssImports(resolve(import.meta.dirname, '../index.css')),
    });
    await baseStyles.evaluate((element) => document.head.prepend(element));
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (width <= 768)
        await page
          .getByLabel('Project settings section', { exact: true })
          .selectOption('layouts');
      else
        await page.getByRole('link', { name: 'Layouts', exact: true }).click();
      await page.waitForFunction(
        () => document.activeElement?.id === 'section-layouts',
      );
      const opener = page.getByRole('button', { name: 'Add layout' });
      await opener.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Add layout' });
      await dialog.waitFor();
      for (const close of ['Escape', 'button']) {
        if (close === 'Escape') await page.keyboard.press('Escape');
        else
          await dialog
            .getByRole('button', { name: 'Close layout picker' })
            .click();
        await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction(
          (button) => document.activeElement === button,
          await opener.elementHandle(),
        );
        await opener.focus();
        await page.keyboard.press('Enter');
        await dialog.waitFor();
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
