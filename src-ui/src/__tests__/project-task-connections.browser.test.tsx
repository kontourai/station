import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect as expectBrowser } from '@playwright/test';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  fixtureRequestScope,
  scrollBrowserFixture,
} from './scroll-browser-fixture';

const fixture = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
  import {ConnectionsProvider} from '@kontourai/station-connect';
  import {_setApiBase} from '@kontourai/station-sdk';
  import {setClientCredentialResolver} from '@kontourai/station-sdk/client';
  import {NavigationProvider} from './src-ui/src/contexts/NavigationContext';
  import {TaskConnectionsSection} from './src-ui/src/views/project-settings/TaskConnectionsSection';
  import {AttachTaskProject} from './src-ui/src/views/project-settings/AttachTaskProject';
  import './src-ui/src/components/editor-controls.css';
  import './src-ui/src/views/editor-layout.css';
  import './src-ui/src/views/ProjectSettingsView.css';
  const root=createRoot(document.getElementById('root'));
  const client=new QueryClient();
  client.setQueryData(['system-status'], {devicePresentation:{stationName:'Studio'}});
  window.browseKeys = ()=>client.getQueryCache().findAll({queryKey:['fs','browse']}).map(item=>item.queryKey);
  _setApiBase('http://station.test');
  setClientCredentialResolver(()=>({origin:window.location.origin,requestAuthority:window.scope}));
  window.mountSetup = (mode) => {
    const scope={apiBase:window.location.origin,authorityKey:mode,isCurrent:()=>window.scope===scope};
    window.scope=scope;
    root.render(<QueryClientProvider client={client}><ConnectionsProvider defaultUrl={location.origin}><NavigationProvider>
      <div className="page page--narrow">
        {mode==='attach'?<AttachTaskProject stationName="Studio" />:
          <TaskConnectionsSection key={mode} scope={scope} slug="local" projectId="local-id" sources={()=>{}} />}
      </div>
    </NavigationProvider></ConnectionsProvider></QueryClientProvider>);
  };
  window.mountSetup('send');
`;
const repoId = 'git.example/acme/repo';
const identity = {
  schemaVersion: 1,
  id: 'prj_shared',
  repos: [{ kind: 'git', id: repoId, canonicalRemote: repoId }],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};
const key = { portableProjectId: identity.id, localProjectId: 'local-id' };
const view = { identity, association: { ...key, localProjectSlug: 'local' } };
const folder = '/private/studio/checkout';

test('prepare, transfer setup, attach and review an exact folder before offering or withdrawing it', async () => {
  let prepared = false;
  let denied = false;
  let offer: unknown = null;
  const writes: unknown[] = [];
  const { browser, page, errors } = await scrollBrowserFixture(
    fixture,
    [fixtureRequestScope],
    {},
    async (page) => {
      await page.route('http://station.test/api/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const success = (data: unknown) =>
          route.fulfill({ json: { success: true, data } });
        if (request.method() !== 'GET')
          writes.push([
            request.method(),
            url.pathname,
            request.postData() ? request.postDataJSON() : null,
          ]);
        if (url.pathname === '/api/project-contributions/offer') {
          if (denied)
            return route.fulfill({
              status: 403,
              json: { success: false, error: 'Forbidden' },
            });
          if (request.method() === 'PUT') {
            const data = request.postDataJSON();
            offer = {
              enabled: data.enabled,
              execution: { repoIds: data.enabled ? [data.resourceId] : [] },
            };
            return success(offer);
          }
          if (url.searchParams.has('localProjectId'))
            return success({ ...key, expected: offer });
          return success({ canManage: true });
        }
        if (url.pathname === '/api/projects/local/identity/prepare') {
          prepared = true;
          return success(view);
        }
        if (url.pathname === '/api/projects/local/identity')
          return prepared
            ? success(view)
            : route.fulfill({
                status: 404,
                json: {
                  success: false,
                  code: 'project_identity_not_prepared',
                  error: 'Missing',
                },
              });
        if (url.pathname === '/api/projects/local/resolution')
          return success({
            posture: 'backing',
            resources: [{ resourceId: repoId, state: 'bound', path: folder }],
            primary: { named: true, resourceId: repoId },
          });
        if (url.pathname === '/api/projects/attach')
          return request.postDataJSON().slug === 'local'
            ? // Something of a deleted Project still names it.
              route.fulfill({
                status: 409,
                json: {
                  success: false,
                  error: 'The short name “local” is already used.',
                  data: { takenSlug: 'local', suggestedSlug: 'local-2' },
                },
              })
            : // As Station does, it answers with the name it was asked for.
              success({
                ...view,
                association: {
                  ...view.association,
                  localProjectSlug: 'local-2',
                },
                outcome: 'created',
              });
        if (url.pathname === '/api/fs/browse')
          return success({ path: '/receiver/repo', entries: [] });
        return route.abort();
      });
    },
  );
  try {
    const artifacts = resolve('.surface/project-task-connections');
    await mkdir(artifacts, { recursive: true });
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    const capture = async (state: string) => {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        for (const theme of ['dark', 'light']) {
          await page.evaluate((value) => {
            document.documentElement.dataset.theme = value;
          }, theme);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            animations: 'disabled',
            path: resolve(artifacts, `${state}-${width}-${theme}.png`),
          });
        }
      }
    };
    await expectBrowser(button('Prepare project')).toBeVisible();
    expect(writes).toEqual([]);
    await button('Prepare project').click();
    await expectBrowser(button('Offer folder')).toBeVisible();
    expect(writes).toEqual([
      ['POST', '/api/projects/local/identity/prepare', null],
    ]);
    const waiting = page.waitForEvent('download');
    await button('Download').click();
    const file = await (await waiting).path();
    expect(file).toBeTruthy();
    const body = await readFile(file!, 'utf8');
    expect(JSON.parse(body)).toEqual(identity);
    expect(body).not.toContain(folder);
    await capture('setup');
    await button('Offer folder').click();
    const dialog = page.getByRole('dialog');
    await expectBrowser(dialog).toContainText(repoId);
    await expectBrowser(
      dialog.getByText('Studio', { exact: true }),
    ).toBeVisible();
    await expectBrowser(dialog).toContainText(folder);
    expect(writes).toHaveLength(1);
    await dialog.getByRole('button', { name: 'Offer folder' }).click();
    await expectBrowser(button('Withdraw')).toBeVisible();
    expect(writes[1]).toEqual([
      'PUT',
      '/api/project-contributions/offer',
      {
        ...key,
        resourceId: repoId,
        enabled: true,
        expected: null,
        expectedFolder: folder,
      },
    ]);
    await button('Withdraw').click();
    await dialog.getByRole('button', { name: 'Withdraw folder' }).click();
    await expectBrowser(button('Offer folder')).toBeVisible();
    expect(writes[2]).toEqual([
      'PUT',
      '/api/project-contributions/offer',
      {
        ...key,
        resourceId: repoId,
        enabled: false,
        expected: { enabled: true, execution: { repoIds: [repoId] } },
      },
    ]);
    await page.evaluate("window.mountSetup('attach')");
    await button('Attach a project').click();
    await page
      .getByLabel('Paste setup')
      .fill(JSON.stringify({ ...identity, workingDirectory: folder }));
    await button('Review setup').click();
    await expectBrowser(dialog).toContainText('Invalid project setup');
    await page.getByLabel('Or open a setup file').setInputFiles(file!);
    await page.getByLabel('Project name here').fill('Local');
    await button('Browse').click();
    await expectBrowser(
      page.getByRole('dialog', { name: 'Select Folder' }),
    ).toContainText('/receiver/repo');
    expect(await page.evaluate('window.browseKeys()')).toContainEqual([
      'fs',
      'browse',
      '',
      'http://station.test',
      'attach',
    ]);
    await button('Select This Folder').click();
    await expectBrowser(
      page.getByLabel('Existing folder on Studio'),
    ).toHaveValue('/receiver/repo/');
    await button('Attach project').focus();
    await capture('attach');
    expect(writes).toHaveLength(3);
    await button('Attach project').click();
    await expectBrowser(page.getByText('Name taken')).toBeVisible();
    await expectBrowser(dialog).not.toContainText("Couldn't attach");
    await capture('attach-name-taken');
    await button('Use Local 2').click();
    await expectBrowser(page.getByText('Name taken')).toHaveCount(0);
    await button('Attach project').click();
    await expectBrowser(button('Review folders')).toBeVisible();
    expect(writes[4]).toEqual([
      'POST',
      '/api/projects/attach',
      {
        name: 'Local 2',
        slug: 'local-2',
        identity,
        workingDirectory: '/receiver/repo',
      },
    ]);
    denied = true;
    await page.evaluate("window.mountSetup('other')");
    await expectBrowser(page.getByText('Owner access required')).toBeVisible();
    await expectBrowser(button('Offer folder')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
