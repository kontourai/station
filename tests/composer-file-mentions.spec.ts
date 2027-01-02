import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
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
import{PreviewProvider}from'./src-ui/src/contexts/PreviewContext';
const scope={apiBase:'http://station.test',authorityKey:'owner-a',isCurrent:()=>true};
setClientCredentialResolver(()=>({origin:scope.apiBase,requestAuthority:scope}));
const base={attachments:[],disabled:false,turnInFlight:false,modelSupportsAttachments:true,fontSize:14,dockHeight:500,canModelSelect:false,availableModels:[],modelQuery:null,commandQuery:null,slashCommands:[],onCancel:()=>{},onClearInput:()=>{},onRemoveAttachment:()=>{},onClearAttachments:()=>{},onModelSelect:()=>{},onModelReset:()=>{},onModelClose:()=>{},onModelOpen:()=>{},onModelRuntimeOptionChange:()=>{},onApprovalModeChange:()=>{},onCommandSelect:async()=>{},onCommandClose:()=>{},onHistoryUp:()=>{},onHistoryDown:()=>{},updateFromInput:()=>{},closeAll:()=>{}};
function App(){const[drafts,setDrafts]=useState({one:'',two:'second draft'});const[session,setSession]=useState('one');const input=drafts[session];const ref=createRef();const change=value=>setDrafts(old=>({...old,[session]:value}));return <main><nav><button onClick={()=>setSession('one')}>First chat</button><button onClick={()=>setSession('two')}>Second chat</button></nav><ChatInputArea {...base} sessionId={session} activeConversationId={'conversation-'+session} input={input} textareaRef={ref} {...(location.hash==='#no-project'?{}:{workingDirectory:'/repo/project',mentionProjectSlug:'project'})} mentionRequestScope={scope} mentionAuthority="station-stable" onInputChange={change} onSend={async()=>{}} /></main>}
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
          '@import "./src-ui/src/index.css";@import "./src-ui/src/components/chat/chat.css";@import "./src-ui/src/components/control-surfaces.css";@import "./src-ui/src/components/chat/MentionAutocomplete.css";@import "./src-ui/src/components/chat/ComposerMentionChips.css";main{margin-top:280px}',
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

const eligible = { eligible: true, visibility: 'personal-private' };
const hostedRefusal = {
  eligible: false,
  reason: 'destination-visibility-unavailable',
};

async function mount(
  page: Page,
  {
    chats = [],
    hash = '',
  }: {
    /** The conversation inventory the `@` menu's Chats group reads. */
    chats?: Array<Record<string, unknown>>;
    hash?: string;
  } = {},
) {
  await page.route(
    'http://station.test/api/**',
    rejectUnexpectedFixtureRequest,
  );
  await page.route(/^http:\/\/station\.test\/api\/conversations\?/, (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { items: chats, hasMore: false },
      }),
    }),
  );
  await page.route('http://station.test/api/conversations/search**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [], instances: [] }),
    }),
  );
  const alpha = { name: 'alpha.ts', path: 'src/alpha.ts', type: 'file' };
  const folder = {
    name: 'folder (odd)',
    path: 'src/folder (odd)',
    type: 'directory',
  };
  const zeta = { name: 'zeta.ts', path: 'src/zeta.ts', type: 'file' };
  await page.route('http://station.test/api/coding/files/search**', (route) => {
    // The host answers best match first (#6603) and the picker keeps that
    // order: an empty query lists folders first, a path prefix such as
    // `src` ranks the shorter path higher.
    const query = new URL(route.request().url()).searchParams.get('query');
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: query ? [zeta, alpha, folder] : [folder, alpha, zeta],
        scanTruncated: false,
      }),
    });
  });
  await page.route('http://station.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto(`http://station.test/${hash}`);
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: script });
}

test('keyboard-selects a scoped mention and preserves it across mounted chat switches', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  const composer = page.getByRole('textbox');
  await composer.click();
  await composer.pressSequentially('Review @src');
  const menu = page.getByRole('listbox', { name: 'Mention a file or chat' });
  // The empty query lists the folder first. Wait for the ranked prefix results.
  await expect(
    menu.getByRole('option', { selected: true }),
  ).toHaveAccessibleName('src/zeta.ts');
  await composer.press('ArrowDown');
  await composer.press('ArrowDown');
  await expect(
    menu.getByRole('option', { name: 'src/folder (odd)', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await composer.press('Enter');
  await expect(composer).toHaveValue('Review @folder (odd) ');
  await expect(composer).toBeFocused();
  await page.getByRole('button', { name: 'Second chat' }).click();
  await expect(composer).toHaveValue('second draft');
  await page.getByRole('button', { name: 'First chat' }).click();
  await expect(composer).toHaveValue('Review @folder (odd) ');
  await page.screenshot({
    path: testInfo.outputPath('composer-file-mention-390.png'),
    fullPage: true,
  });
});

test('the mention picker opens above a phone composer without being clipped', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  const composer = page.getByRole('textbox');
  await composer.click();
  await composer.pressSequentially('@');
  const options = page.getByRole('option');
  await expect(options).toHaveCount(3);
  // It opens above the composer capsule, not inside it pushing the input down.
  const listBox = await page
    .getByRole('listbox', { name: 'Mention a file or chat' })
    .boundingBox();
  const capsuleBox = await page.locator('.chat-input__capsule').boundingBox();
  expect(listBox && capsuleBox).toBeTruthy();
  expect(listBox!.y + listBox!.height).toBeLessThanOrEqual(capsuleBox!.y);
  // A clipped option still has a box but is not what the pointer reaches:
  // each option must be the topmost element at its own centre.
  for (const option of await options.all()) {
    const reachable = await option.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return Boolean(hit && element.contains(hit));
    });
    expect(reachable).toBe(true);
  }
});

test('pressing inside the mention list keeps it open, and refocusing reopens it after blur', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  const composer = page.getByRole('textbox');
  const list = page.getByRole('listbox', { name: 'Mention a file or chat' });
  await composer.click();
  await composer.pressSequentially('Review @src');
  await expect(list).toBeVisible();
  // The list's own padding, not an option: focus must stay in the composer.
  const box = await list.boundingBox();
  await page.mouse.click(box!.x + 3, box!.y + 3);
  await expect(composer).toBeFocused();
  await expect(list).toBeVisible();
  await page.getByRole('button', { name: 'First chat' }).focus();
  await expect(list).toHaveCount(0);
  await composer.focus();
  await expect(list).toBeVisible();
});

test('a click refocus reopens the mention list only when the caret lands in the query', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  const composer = page.getByRole('textbox');
  const list = page.getByRole('listbox', { name: 'Mention a file or chat' });
  const away = page.getByRole('button', { name: 'First chat' });
  await composer.click();
  await composer.pressSequentially('@src');
  await expect(list).toBeVisible();
  const box = await composer.boundingBox();

  // Caret left at the start, then a click at the end of the query: reopens.
  await composer.press('Home');
  await away.focus();
  await expect(list).toHaveCount(0);
  await page.mouse.click(box!.x + box!.width - 12, box!.y + 12);
  await expect
    .poll(() => composer.evaluate((t: HTMLTextAreaElement) => t.selectionStart))
    .toBe(4);
  await expect(list).toBeVisible();

  // Caret left in the query, then a click at the start: stays closed.
  await away.focus();
  await expect(list).toHaveCount(0);
  await page.mouse.click(box!.x + 4, box!.y + 12);
  await expect
    .poll(() => composer.evaluate((t: HTMLTextAreaElement) => t.selectionStart))
    .toBe(0);
  // The refocus sync runs one frame after focus; let two frames pass.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(list).toHaveCount(0);
});

const earlierWork = {
  id: 'earlier-conversation',
  title: 'Earlier work on the release checklist',
  projectSlug: 'other-project',
  updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  referenceEligibility: eligible,
};

for (const width of [390, 1440])
  for (const theme of ['light', 'dark'] as const)
    test(`#6606: @ lists Files and Chats, keyboard-selects a chat, and its chip opens or removes it at ${width}px ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await mount(page, { chats: [earlierWork] });
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      const composer = page.getByRole('textbox');
      await composer.click();
      await composer.pressSequentially('See @');
      const menu = page.getByRole('listbox', {
        name: 'Mention a file or chat',
      });
      const files = menu.getByRole('group', { name: 'Files' });
      const chats = menu.getByRole('group', { name: 'Chats' });
      await expect(files.getByRole('option')).toHaveCount(3);
      const chat = chats.getByRole('option', { name: /Earlier work/ });
      await expect(chat).toBeVisible();
      await expect(chat).toContainText('other-project · 3h ago');
      const box = (await chat.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      await page.screenshot({
        path: testInfo.outputPath(`mention-menu-${width}-${theme}.png`),
        fullPage: true,
      });
      for (let step = 0; step < 3; step += 1) await composer.press('ArrowDown');
      await expect(chat).toHaveAttribute('aria-selected', 'true');
      await composer.press('Enter');
      await expect(composer).toHaveValue(
        'See ↗Earlier work on the release checklist ',
      );
      await expect(composer).toBeFocused();
      const chips = page.getByRole('list', { name: 'Composer references' });
      const open = chips.getByRole('link', {
        name: 'Open chat Earlier work on the release checklist',
      });
      await expect(open).toHaveAttribute(
        'href',
        '/?surface=chat&session=earlier-conversation',
      );
      const remove = chips.getByRole('button', {
        name: 'Remove chat Earlier work on the release checklist',
      });
      for (const control of [open, remove]) {
        const controlBox = (await control.boundingBox())!;
        expect(controlBox.height).toBeGreaterThanOrEqual(44);
        expect(controlBox.width).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({
        path: testInfo.outputPath(`mention-chip-${width}-${theme}.png`),
        fullPage: true,
      });
      await remove.click();
      await expect(composer).toHaveValue('See  ');
      await expect(chips).toHaveCount(0);
    });

test('#6606: a chat with no project folder gets the Chats group alone', async ({
  page,
}) => {
  // Desktop width: the phone composer's placeholder stays one line and does
  // not name `@`.
  await page.setViewportSize({ width: 1024, height: 768 });
  await mount(page, { chats: [earlierWork], hash: '#no-project' });
  const composer = page.getByRole('textbox');
  await expect(composer).toHaveAttribute(
    'placeholder',
    'Write a message — @ to mention, / for commands…',
  );
  await composer.click();
  await composer.pressSequentially('@release');
  const menu = page.getByRole('listbox', { name: 'Chats' });
  await expect(
    menu.getByRole('option', { name: /Earlier work/ }),
  ).toBeVisible();
  await expect(menu.getByRole('group', { name: 'Files' })).toHaveCount(0);
  await composer.press('Enter');
  await expect(composer).toHaveValue('↗Earlier work on the release checklist ');
});

test('#6606: a Station that marks every chat ineligible (hosted) offers files only', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, {
    chats: [{ ...earlierWork, referenceEligibility: hostedRefusal }],
  });
  const composer = page.getByRole('textbox');
  await composer.click();
  await composer.pressSequentially('@');
  const menu = page.getByRole('listbox', { name: 'Files and folders' });
  await expect(menu.getByRole('option')).toHaveCount(3);
  await expect(page.getByRole('group', { name: 'Chats' })).toHaveCount(0);
  await expect(page.getByText(/Earlier work/)).toHaveCount(0);
});
