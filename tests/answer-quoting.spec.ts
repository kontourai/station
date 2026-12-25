/** Production citation selection, composer chips, sent cards and source inspection with exact HTTP fixtures. */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { contrastRatio } from './helpers/color-contrast';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const text = 'Alpha **selected words** omega.';
let script = '';
let stylesheet = '';
test.beforeAll(async () => {
  const bundle = await build({
    stdin: {
      resolveDir: ROOT,
      loader: 'tsx',
      contents: `
      import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
      import { createRoot } from 'react-dom/client';
      import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
      import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
      import { CitationSelectionToolbar } from './src-ui/src/components/chat/CitationSelectionToolbar';
      import { CitationEditor } from './src-ui/src/components/chat/CitationEditor';
      import { CitationPill } from './src-ui/src/components/chat/CitationPill';
      import { ComposerMentionChips } from './src-ui/src/components/chat/ComposerMentionChips';
      import { SentCitations } from './src-ui/src/components/chat/SentCitations';
      import { useCitationReveal } from './src-ui/src/components/chat/citation-navigation';
      import { composerDisplayValue, parseComposerTokens, reconcileComposerDisplay, insertComposerCitationAnchor } from './src-ui/src/components/chat/composer-mentions';
      import { MarkdownRenderer } from './src-ui/src/components/chat/MarkdownRenderer';
      import { splitSentCitations } from './src-ui/src/utils/citations';
      import { ToastProvider } from './src-ui/src/contexts/ToastContext';
      import { chatDraftsStore } from './src-ui/src/contexts/chat-drafts-store';
      import { KeyboardShortcutsProvider } from './src-ui/src/contexts/KeyboardShortcutsContext';
      import { NavigationProvider } from './src-ui/src/contexts/NavigationContext';
      import { RegionModelProvider, useRegionModel } from './src-ui/src/contexts/RegionModelContext';
      import { DOCK_REGION_IDS } from './src-ui/src/regions/region-model';
      import { isCitation, quoteHref } from './src-ui/src/utils/answer-quotes';
      import { composeQuotedReply } from './src-ui/src/utils/quote-composition';
      import { ProjectKnowledgeViewerModal } from './src-ui/src/views/project-page/ProjectKnowledgeViewerModal';
      window.quoteAuthority = true;
      setClientCredentialResolver(() => ({ origin: "http://station.test", requestAuthority: { apiBase: "http://station.test", authorityKey: "fixture", isCurrent: () => window.quoteAuthority } }));
      const messages = [{ id: 'answer-a', sessionId: 'session-a', turnId: 'turn-a', role: 'assistant', answerEligible: true, content: ${JSON.stringify(text)} }];
      // A quote saved in a knowledge document, read in the Project page's own
      // viewer, owned as ProjectKnowledgeSection owns it.
      const documentQuote = { version: 1, origin: 'http://station.test', sessionId: 'session-a', turnId: 'turn-a', messageId: 'answer-a', revision: 'a'.repeat(64), excerpt: 'selected words' };
      const knowledgeDocument = { id: 'doc-decisions', filename: 'decisions.md', chunkCount: 1, createdAt: '2026-10-19T00:00:00.000Z' };
      // App's region shells register a host while a region surface can render,
      // which is what makes a reveal a write of the real model rather than a
      // deep link. Chat is drawn where the model put it, and only there.
      function ChatRegion() {
        const model = useRegionModel(); const register = model.registerRegionSurfaceHost;
        useEffect(() => register(), [register]);
        const [used, setUsed] = useState(false);
        const id = DOCK_REGION_IDS.find((region) => model.regions[region].visible && model.regions[region].occupant === 'chat');
        return id ? <section aria-label="Chat" data-region={id} data-maximized={String(model.regions[id].maximized)}>
          <button onClick={() => setUsed(true)}>{used ? 'Chat is in use' : 'Reply in Chat'}</button>
        </section> : null;
      }
      function Harness() {
        const root = useRef(null); const [input, setInput] = useState('Keep existing draft');
        const [sent, setSent] = useState(''); const [epoch, setEpoch] = useState(0); const [viewing, setViewing] = useState(false);
        const [editing, setEditing] = useState(null);
        const quotes = useSyncExternalStore(chatDraftsStore.subscribe, () => chatDraftsStore.getQuotes('reply-a'));
        const citations = new Map(quotes.filter(isCitation).map((c) => [c.id, c]));
        const tokens = parseComposerTokens(input);
        useCitationReveal({ container: root, hasMessage: () => true });
        const { body, citations: sentCitations } = splitSentCitations(sent);
        const cite = (citation) => {
          chatDraftsStore.addQuote('reply-a', citation);
          setInput((value) => insertComposerCitationAnchor(value, composerDisplayValue(value).length, citation.id));
        };
        return <main data-epoch={epoch} style={{padding:24,position:'relative',zIndex:'var(--layer-dock)'}}>
          <div ref={root} style={{maxHeight:300,overflow:'auto'}}><div className="message" data-citation-scope="answer-a" data-citation-scope-session="session-a" data-citation-scope-turn="turn-a"><div data-citation-source="answer" data-citation-message="answer-a" data-citation-session="session-a" data-citation-turn="turn-a" tabIndex={-1}><MarkdownRenderer>{messages[0].content}</MarkdownRenderer></div></div></div>
          <CitationSelectionToolbar container={root} phoneOffers sources={['answer','message','tool']} onCite={cite} />
          <CitationPill />
          <label>Reply<textarea value={composerDisplayValue(input, tokens)} onChange={(e) => setInput(reconcileComposerDisplay(input, e.target.value))} /></label>
          {tokens.length > 0 && <ComposerMentionChips value={input} onChange={setInput} onFocusInput={() => {}} tokens={tokens} citations={citations} onOpenCitation={setEditing} />}
          {editing && citations.get(editing) && <CitationEditor citation={citations.get(editing)} commentsEnabled onSave={(c) => chatDraftsStore.updateCitation('reply-a', c)} onClose={() => setEditing(null)} />}
          <button onClick={() => { setSent(composeQuotedReply(input,quotes)); setInput(''); chatDraftsStore.clear('reply-a'); }}>Send reply</button>
          <button onClick={() => { window.quoteAuthority=false; setEpoch(epoch+1); }}>Revoke access</button>
          <section aria-label="Sent reply" className="message"><MarkdownRenderer>{body}</MarkdownRenderer>{sentCitations.length > 0 && <SentCitations citations={sentCitations} />}</section>
          <button onClick={() => setViewing(true)}>View decisions.md</button>
          {viewing && <ProjectKnowledgeViewerModal doc={knowledgeDocument} content={'See [the reviewed answer](' + quoteHref(documentQuote) + ') for why.'} loading={false} onClose={() => setViewing(false)} />}
          <ChatRegion />
        </main>;
      }
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><ToastProvider><KeyboardShortcutsProvider><NavigationProvider><RegionModelProvider><Harness /></RegionModelProvider></NavigationProvider></KeyboardShortcutsProvider></ToastProvider></QueryClientProvider>);
    `,
    },
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    write: false,
    platform: 'browser',
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': JSON.stringify({
        DEV: false,
        PROD: true,
        MODE: 'production',
      }),
    },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'captured-authority-fixture',
        setup(builder) {
          builder.onResolve({ filter: /ApiBaseContext$/ }, () => ({
            path: 'authority',
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            loader: 'js',
            contents:
              'const scope={apiBase:"http://station.test",authorityKey:"fixture",isCurrent:()=>window.quoteAuthority}; export const useHostRequestAuthorityScope=()=>scope; export const useApiBase=()=>({apiBase:scope.apiBase});',
          }));
        },
      },
    ],
  });
  script = bundle.outputFiles[0].text;
  const styles = await build({
    stdin: {
      contents:
        '@import "./src-ui/src/index.css"; @import "./src-ui/src/components/chat/chat.css"; @import "./src-ui/src/views/ProjectPage.css";',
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
  });
  stylesheet = styles.outputFiles[0].text;
});

async function mount(
  page: Page,
  response: () => { status?: number; revision?: string; text?: string },
  path = '/',
) {
  // Registered first, so it answers only what the routes below do not model.
  await page.route('http://station.test/**', rejectUnexpectedFixtureRequest);
  await page.route(
    (url) => url.origin === 'http://station.test' && url.pathname === '/',
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div></body></html>',
      }),
  );
  await page.route(
    'http://station.test/api/orchestration/sessions/session-a/turns/turn-a/quote-source',
    (route) => {
      const state = response();
      return route.fulfill({
        status: state.status ?? 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: !state.status,
          data: {
            version: 1,
            sessionId: 'session-a',
            turnId: 'turn-a',
            messageId: 'answer-a',
            text: state.text ?? text,
            revision: state.revision ?? 'a'.repeat(64),
          },
        }),
      });
    },
  );
  await page.goto(`http://station.test${path}`);
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => document.fonts.ready);
}
async function selectWords(page: Page) {
  const words = page
    .locator('strong')
    .filter({ hasText: 'selected words' })
    .first();
  // On a narrow page the words can wrap: drag from the start of their first
  // line to the end of their last one, not across the middle of both.
  const { from, to } = await words.evaluate((element) => {
    const lines = [...element.getClientRects()];
    const first = lines[0];
    const last = lines[lines.length - 1];
    return {
      from: { x: first.left + 1, y: first.top + first.height / 2 },
      to: { x: last.right - 1, y: last.top + last.height / 2 },
    };
  });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

async function selectAndCite(page: Page, keyboard = true) {
  await selectWords(page);
  const cite = page.getByRole('button', { name: 'Cite', exact: true });
  await expect(cite).toBeVisible();
  // Clear of the words being cited: above them, or below when the top of
  // the page leaves no room (as here).
  const words = page
    .locator('strong')
    .filter({ hasText: 'selected words' })
    .first();
  const [toolbar, selected] = [
    await cite.boundingBox(),
    await words.boundingBox(),
  ];
  expect(
    toolbar!.y + toolbar!.height <= selected!.y ||
      toolbar!.y >= selected!.y + selected!.height,
  ).toBe(true);
  if (keyboard) {
    await page.keyboard.press('Tab');
    await expect(cite).toBeFocused();
    await page.keyboard.press('Enter');
  } else {
    await cite.click();
  }
  await expect(
    page.getByRole('button', { name: /^Quote 1 “selected words”/u }),
  ).toBeVisible();
}

// The harness owns the reply text and composes the sent message itself, so
// draft retention and composition belong to useChatInput and the citation
// unit tests. What is real here is the selection toolbar, the draft store,
// the composer chips and editor, and how a sent citation renders and opens
// its source.
test('a cited passage becomes a chip with a comment and a sent card that opens its source', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, () => ({}));
  await selectAndCite(page);
  await expect(page.getByRole('textbox', { name: 'Reply' })).toHaveValue(
    'Keep existing draft “1 ',
  );
  await page
    .getByRole('button', { name: 'Remove quote 1 “selected words”' })
    .click();
  await expect(page.getByRole('textbox', { name: 'Reply' })).toHaveValue(
    'Keep existing draft ',
  );
  await selectAndCite(page, false);
  await page
    .getByRole('button', { name: /^Quote 1 “selected words”/u })
    .click();
  const editor = page.getByRole('dialog');
  await expect(editor.locator('mark')).toHaveText('selected words');
  await editor.getByLabel('Comment (optional)').fill('Say more about this');
  await editor.getByLabel('Comment (optional)').press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    page.getByRole('button', {
      name: 'Quote 1 “selected words”, with a comment. Open',
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Send reply' }).click();
  const sent = page.getByRole('region', { name: 'Sent reply' });
  await expect(sent).not.toContainText('station_citations');
  const card = sent.getByRole('button', { name: /^Quote 1: selected words/u });
  await expect(card.locator('mark')).toHaveText('selected words');
  await expect(sent).toContainText('Say more about this');
  await page.screenshot({ path: testInfo.outputPath('sent-citation.png') });
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  await card.click();
  await expect(page).toHaveURL(/#station-message=answer-a$/);
  // The source is on screen here, so it is highlighted in place.
  await expect
    .poll(() => page.evaluate(() => CSS.highlights.has('station-citation')))
    .toBe(true);
  await expect(chat).toHaveCount(0);
});

for (const width of [320, 1440]) {
  test(`at ${width}px the chip, editor and sent card fit and read in both themes`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await mount(page, () => ({}));
    await selectAndCite(page, false);
    const chip = page.getByRole('button', {
      name: /^Quote 1 “selected words”/u,
    });
    await chip.click();
    const editor = page.getByRole('dialog');
    await editor.getByLabel('Comment (optional)').fill('Say more about this');
    await editor.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Send reply' }).click();
    const card = page
      .getByRole('region', { name: 'Sent reply' })
      .getByRole('button', { name: /^Quote 1:/u });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      // No horizontal page scroll, and the card is a full touch target.
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      expect((await card.boundingBox())!.height).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      expect(await contrastRatio(card.locator('mark'))).toBeGreaterThanOrEqual(
        4.5,
      );
      await page.screenshot({
        path: testInfo.outputPath(`citation-sent-${width}-${theme}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    }
    await selectAndCite(page, false);
    await page
      .getByRole('button', { name: /^Quote 1 “selected words”/u })
      .click();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      );
      const dialog = page.getByRole('dialog');
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      // Phones get 44px targets; desktop buttons keep their compact size.
      if (width < 600)
        for (const control of [
          dialog.getByRole('button', { name: 'Go to source' }),
          dialog.getByRole('button', { name: 'Done' }),
        ])
          expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(
            MIN_TOUCH_TARGET_PX,
          );
      await page.screenshot({
        path: testInfo.outputPath(`citation-editor-${width}-${theme}.png`),
        animations: 'disabled',
      });
    }
  });
}

test('a phone browser offers Cite selection above the composer, not beside the OS menu', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  try {
    await mount(page, () => ({}));
    expect(
      await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
    ).toBe(true);
    // Long-press selection is the OS's; select the words as it would.
    await page.evaluate(() => {
      const words = [...document.querySelectorAll('strong')].find(
        (node) => node.textContent === 'selected words',
      )!;
      const range = document.createRange();
      range.selectNodeContents(words);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await expect(
      page.getByRole('button', { name: 'Cite', exact: true }),
    ).toHaveCount(0);
    const pill = page
      .locator('.citation-offer')
      .getByRole('button', { name: 'Cite selection' });
    await expect(pill).toBeVisible();
    await pill.tap();
    await expect(
      page.getByRole('button', { name: /^Quote 1 “selected words”/u }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a Chat already full screen stays full screen when a quote opens its source', async ({
  page,
}) => {
  await mount(page, () => ({}), '/?dock=open&maximize=true');
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  await expect(chat).toHaveAttribute('data-maximized', 'true');
  await page
    .getByRole('button', { name: 'View decisions.md', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'the reviewed answer', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Open original chat', exact: true })
    .click();
  await expect(page).toHaveURL(/chat=session-a/);
  await expect(page).toHaveURL(/maximize=true/);
  await expect(chat).toHaveAttribute('data-maximized', 'true');
});

// The Project page's knowledge viewer covers the whole page, Chat included,
// so the open closes it through its owner before Chat is shown.
for (const [device, viewport] of [
  ['a phone', { width: 390, height: 844 }],
  ['a desktop', { width: 1280, height: 900 }],
] as const) {
  test(`on ${device}, opening a knowledge document's quoted source leaves the document and shows Chat unobscured`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mount(page, () => ({}));
    await page
      .getByRole('button', { name: 'View decisions.md', exact: true })
      .click();
    const closeDocument = page.getByRole('button', {
      name: 'Close knowledge document',
      exact: true,
    });
    await expect(closeDocument).toBeVisible();
    await page
      .getByRole('button', { name: 'the reviewed answer', exact: true })
      .click();
    await expect(
      page.getByRole('dialog', { name: 'Quoted answer source' }),
    ).toContainText('Source unchanged since you quoted it.');
    const chat = page.getByRole('region', { name: 'Chat', exact: true });
    await expect(chat).toHaveCount(0);
    await page
      .getByRole('button', { name: 'Open original chat', exact: true })
      .click();
    await expect(closeDocument).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(chat).toBeVisible();
    await expect(page).toHaveURL(/chat=session-a/);
    await expect(page).toHaveURL(/#station-message=answer-a$/);
    // An ordinary click reaches Chat: nothing is left over it.
    await chat
      .getByRole('button', { name: 'Reply in Chat', exact: true })
      .click();
    await expect(
      chat.getByRole('button', { name: 'Chat is in use', exact: true }),
    ).toBeVisible();
  });
}

test('a saved quote link with a changed or denied source never shows cached current text', async ({
  page,
}) => {
  let changed = false;
  let denied = false;
  await mount(page, () =>
    denied
      ? { status: 404 }
      : changed
        ? { revision: 'b'.repeat(64), text: 'Changed current text' }
        : {},
  );
  await page
    .getByRole('button', { name: 'View decisions.md', exact: true })
    .click();
  changed = true;
  const link = page.getByRole('button', {
    name: 'the reviewed answer',
    exact: true,
  });
  await link.click();
  await expect(
    page.getByRole('dialog', { name: 'Quoted answer source' }),
  ).toContainText('The source has changed since you quoted it.');
  await page.getByRole('button', { name: 'Close quote source' }).click();
  denied = true;
  await link.click();
  await expect(
    page.getByRole('dialog', { name: 'Quoted answer source' }),
  ).toContainText('Source unavailable');
  await expect(
    page.getByRole('dialog', { name: 'Quoted answer source' }),
  ).not.toContainText('Changed current text');
});
