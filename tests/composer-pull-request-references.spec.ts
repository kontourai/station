/**
 * The reply composer's `#` pull request menu (Pull request references
 * preview) in a real browser: the production composer, menu, chip, link offer
 * and Markdown renderer, with Station HTTP as the fixture boundary.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, type Request } from '@playwright/test';
import { build } from 'esbuild';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { workspaceConnectSource } from './helpers/workspace-connect-source';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let script = '';
let stylesheet = '';

test.beforeAll(async () => {
  script = (
    await build({
      stdin: {
        resolveDir: ROOT,
        loader: 'tsx',
        contents: `
import React,{createRef,useState} from 'react';import{createRoot}from'react-dom/client';
import{QueryClient,QueryClientProvider}from'@tanstack/react-query';
import{setClientCredentialResolver}from'@kontourai/station-sdk/client';
import{ChatInputArea}from'./src-ui/src/components/chat/ChatInputArea';
import{expandComposerMentions}from'./src-ui/src/components/chat/composer-mention-wire';
import{LazyMarkdown}from'./src-ui/src/components/chat/LazyMarkdown';
import{PreviewProvider}from'./src-ui/src/contexts/PreviewContext';
const scope={apiBase:'http://station.test',authorityKey:'owner-a',isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:scope.apiBase,requestAuthority:scope}));
const preview=new URLSearchParams(location.search).get('preview')!=='off';
const target={projectSlug:'project',sessionId:'session-1',conversationId:'conversation-1',requestScope:scope};
const base={attachments:[],disabled:false,turnInFlight:false,modelSupportsAttachments:true,fontSize:14,dockHeight:500,canModelSelect:false,availableModels:[],modelQuery:null,commandQuery:null,slashCommands:[],onCancel:()=>{},onClearInput:()=>{},onRemoveAttachment:()=>{},onClearAttachments:()=>{},onModelSelect:()=>{},onModelReset:()=>{},onModelClose:()=>{},onModelOpen:()=>{},onModelRuntimeOptionChange:()=>{},onApprovalModeChange:()=>{},onCommandSelect:async()=>{},onCommandClose:()=>{},onHistoryUp:()=>{},onHistoryDown:()=>{},updateFromInput:()=>{},closeAll:()=>{}};
function App(){const[input,setInput]=useState('');const[sent,setSent]=useState(null);const ref=createRef();
return <main>{sent!==null&&<article aria-label="Sent message"><LazyMarkdown>{sent}</LazyMarkdown></article>}<ChatInputArea {...base} sessionId="session-1" activeConversationId="conversation-1" input={input} textareaRef={ref} mentionRequestScope={scope} mentionAuthority="station-stable" mentionProjectSlug={target.projectSlug} pullRequestConversationId={preview?target.conversationId:undefined} onInputChange={setInput} onSend={async()=>{const result=expandComposerMentions(input,null,'station-stable');setSent(result.text??result.error);setInput('');}} /></main>}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><PreviewProvider><App/></PreviewProvider></QueryClientProvider>);`,
      },
      bundle: true,
      format: 'iife',
      jsx: 'automatic',
      write: false,
      platform: 'browser',
      define: {
        'process.env.NODE_ENV': '"production"',
        'import.meta.env': '{"DEV":false}',
      },
      loader: { '.css': 'empty' },
      plugins: [workspaceConnectSource],
    })
  ).outputFiles[0].text;
  stylesheet = (
    await build({
      stdin: {
        contents:
          '@import "./src-ui/src/index.css";@import "./src-ui/src/components/chat/chat.css";@import "./src-ui/src/components/control-surfaces.css";main{margin-top:320px}',
        resolveDir: ROOT,
        loader: 'css',
      },
      bundle: true,
      write: false,
      loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.png': 'dataurl' },
      plugins: [
        {
          name: 'public-assets',
          setup(builder) {
            builder.onResolve({ filter: /^\/(fonts\/|favicon)/ }, (args) => ({
              path: join(ROOT, 'src-ui/public', args.path.slice(1)),
            }));
          },
        },
      ],
    })
  ).outputFiles[0].text;
});

const repository = { owner: 'kontourai', name: 'station' };
const reference = (ref: string, title: string, state = 'OPEN') => ({
  provider: 'github',
  host: 'github.com',
  repository,
  ref,
  title,
  state,
  url: `https://github.com/kontourai/station/pull/${ref}`,
  author: 'casey',
});
const envelope = (data: unknown) => ({
  contentType: 'application/json',
  body: JSON.stringify({ success: true, data }),
});

async function mount(page: Page, preview: 'on' | 'off' = 'on') {
  const requests: Request[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('http://station.test/api/'))
      requests.push(request);
  });
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route(
    'http://station.test/api/pull-requests/references?**',
    (route) => {
      const url = new URL(route.request().url());
      const ref = url.searchParams.get('ref');
      const search = url.searchParams.get('q');
      const pullRequests = ref
        ? ref === '4242'
          ? [reference('4242', 'Old merged change', 'MERGED')]
          : []
        : search
          ? [reference('30', `Search result for ${search}`)]
          : [
              reference('12', 'Composer polish'),
              reference('7', 'Fix login'),
              reference('9', 'Docs refresh'),
            ];
      return route.fulfill(
        envelope({
          available: true,
          provider: 'github',
          providerLabel: 'GitHub',
          host: 'github.com',
          repository,
          pullRequests,
        }),
      );
    },
  );
  let linked = false;
  await page.route(
    'http://station.test/api/conversation-pull-requests/conversation-1',
    (route) => {
      const link = (ref: string, title: string) => ({
        provider: 'github',
        host: 'github.com',
        repository,
        ref,
        source: 'explicit',
        observedAt: '2026-12-17T00:00:00.000Z',
        status: {
          state: 'current',
          title,
          pullRequestState: 'OPEN',
          url: `https://github.com/kontourai/station/pull/${ref}`,
        },
      });
      if (route.request().method() === 'POST') {
        linked = true;
        return route.fulfill({
          status: 201,
          ...envelope({ conversationId: 'conversation-1', links: [] }),
        });
      }
      return route.fulfill(
        envelope({
          conversationId: 'conversation-1',
          observedAt: '2026-12-17T00:00:00.000Z',
          links: [
            link('7', 'Fix login'),
            ...(linked ? [link('4242', 'Old merged change')] : []),
          ],
        }),
      );
    },
  );
  await page.route('http://station.test/**', (route) =>
    route.request().url().includes('/api/')
      ? route.fallback()
      : route.fulfill({
          contentType: 'text/html',
          body: '<div id="root"></div>',
        }),
  );
  await page.goto(`http://station.test/?preview=${preview}`);
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: script });
  return requests;
}

test('# lists linked then recent pull requests, finds a number, inserts a chip, sends a link and links the chat', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests = await mount(page);
  const composer = page.getByRole('textbox');
  const menu = page.getByRole('listbox', { name: 'Pull requests' });
  await composer.click();
  await composer.pressSequentially('Compare #');
  await expect(menu).toBeVisible();
  const options = menu.getByRole('option');
  await expect(options).toHaveCount(3);
  await expect(options.nth(0)).toContainText('#7 Fix login');
  await expect(options.nth(0)).toContainText('Linked to this chat');
  await expect(options.nth(1)).toContainText('#12 Composer polish');
  await expect(options.nth(2)).toContainText('#9 Docs refresh');
  await expect(composer).toHaveAttribute('aria-controls', /.+/);
  await page.screenshot({
    path: testInfo.outputPath('pull-request-menu-390.png'),
    fullPage: true,
  });

  // An unlisted number is looked up once typing pauses.
  await composer.pressSequentially('4242');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText('#4242 Old merged change');
  await expect(options.first()).toContainText('Merged');
  const lookups = requests
    .map((request) => new URL(request.url()))
    .filter((url) => url.pathname === '/api/pull-requests/references')
    .map((url) => url.searchParams.get('ref'))
    .filter(Boolean);
  expect(lookups).toEqual(['4242']);

  await composer.press('Enter');
  await expect(composer).toHaveValue('Compare #4242 ');
  await expect(composer).toBeFocused();
  await expect(menu).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Remove pull request reference #4242' }),
  ).toContainText('4242 Old merged change');

  const offer = page.getByTestId('pull-request-link-offer');
  await expect(offer).toContainText('Link #4242 to this chat?');
  const linkRequest = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url().endsWith('/api/conversation-pull-requests/conversation-1'),
  );
  await offer.getByRole('button', { name: 'Link' }).click();
  expect((await linkRequest).postDataJSON()).toEqual({
    provider: 'github',
    host: 'github.com',
    repository,
    ref: '4242',
  });
  await expect(offer).toHaveCount(0);

  await composer.pressSequentially('then #');
  // The link is read back: #4242 now sits with the chat's links.
  await expect(options.nth(1)).toContainText('Linked to this chat');
  await composer.press('Escape');
  await expect(menu).toHaveCount(0);

  await composer.press('Enter');
  const sent = page.getByRole('article', { name: 'Sent message' });
  await expect(sent.getByRole('link', { name: '#4242' })).toHaveAttribute(
    'href',
    'https://github.com/kontourai/station/pull/4242',
  );
  await page.screenshot({
    path: testInfo.outputPath('pull-request-sent-link-390.png'),
    fullPage: true,
  });
});

test('with the preview off, # is plain text and nothing is read', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Past the menu's 180 ms lookup debounce, on a controlled clock.
  await page.clock.install();
  const requests = await mount(page, 'off');
  const composer = page.getByRole('textbox');
  await composer.click();
  await composer.pressSequentially('See #12');
  await page.clock.runFor(400);
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(composer).toHaveValue('See #12');
  expect(
    requests.filter((request) => request.url().includes('pull-request')),
  ).toEqual([]);
});
