/**
 * Real-browser evidence that text selected inside a visual reply can be
 * cited (#6725), through the production proxy chain: the outer frame on its
 * own origin with the frame server's headers, the proxy bootstrap, and the
 * nested sandboxed page. A page that reports a selection before anyone has
 * interacted with it is not offered.
 */

import { resolve } from 'node:path';
import { buildHtmlReplyProxyDocument } from '@kontourai/station-shared/html-reply-document';
import { chromium, type Frame, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { expect, test } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');

/** The page posts a forged selection as soon as it loads, before any gesture. */
const REPLY_HTML = `<h1 id="title">Quarterly activity</h1>
<p id="body">Revenue rose sharply in the third quarter.</p>
<style>p{font:16px/1.4 sans-serif}</style>
<script>parent.postMessage({type:'html-reply-selection',text:'forged',before:'',after:'',rect:{top:0,left:0,bottom:10,right:10}},'*');</script>`;

async function bundle(): Promise<string> {
  const result = await build({
    stdin: {
      contents: `
        import {createRoot} from 'react-dom/client';
        import {HtmlReply} from './src-ui/src/components/chat/HtmlReply';
        import {CitationSelectionToolbar} from './src-ui/src/components/chat/CitationSelectionToolbar';
        import {ToastProvider} from './src-ui/src/contexts/ToastContext';
        const container = {current: null};
        window.__cited = [];
        createRoot(document.getElementById('root')).render(
          <ToastProvider>
            <div ref={(node) => { container.current = node; }} style={{padding: 16}}>
              <div data-citation-scope="reply-1" data-citation-scope-session="chat-1" data-citation-scope-turn="turn-1">
                <HtmlReply page={{version: 1, html: ${JSON.stringify(REPLY_HTML)}, height: 240}} frameOrigin="http://frame.test" theme="dark" />
              </div>
            </div>
            <CitationSelectionToolbar container={container} sources={['answer', 'message', 'tool', 'html']} onCite={(citation) => window.__cited.push(citation)} />
          </ToastProvider>
        );
      `,
      loader: 'tsx',
      resolveDir: ROOT,
    },
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    write: false,
    outdir: '/virtual',
    define: {
      'process.env.NODE_ENV': '"development"',
      'import.meta.env': JSON.stringify({ DEV: false, PROD: true }),
    },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'request-scope-fixture',
        setup(builder) {
          builder.onResolve({ filter: /ApiBaseContext$/ }, () => ({
            path: 'scope',
            namespace: 'fixture',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            loader: 'js',
            contents:
              'const scope={apiBase:"http://station.test",authorityKey:"fixture",isCurrent:()=>true}; export const useHostRequestAuthorityScope=()=>scope; export const useApiBase=()=>({apiBase:scope.apiBase});',
          }));
        },
      },
    ],
  });
  return result.outputFiles.find((file) => file.path.endsWith('.js'))!.text;
}

async function open(page: Page, javascript: string) {
  await page.route('http://station.test/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
      });
    if (path === '/fixture.js')
      return route.fulfill({
        contentType: 'text/javascript',
        body: javascript,
      });
    return route.abort();
  });
  await page.route('http://frame.test/**', (route) =>
    new URL(route.request().url()).pathname === '/html-reply/frame'
      ? route.fulfill({
          contentType: 'text/html',
          headers: {
            'content-security-policy':
              "frame-ancestors http://station.test; frame-src 'none'",
            'x-frame-options': 'SAMEORIGIN',
            'referrer-policy': 'no-referrer',
          },
          body: buildHtmlReplyProxyDocument(['http://station.test']),
        })
      : route.abort(),
  );
  await page.goto('http://station.test/');
}

async function replyFrame(page: Page): Promise<Frame> {
  let found: Frame | null = null;
  await expect
    .poll(
      async () => {
        for (const frame of page.frames()) {
          const title = await frame
            .locator('#title')
            .textContent({ timeout: 500 })
            .catch(() => null);
          if (title === 'Quarterly activity') found = frame;
        }
        return found !== null;
      },
      { timeout: 15_000, interval: 500 },
    )
    .toBe(true);
  return found as unknown as Frame;
}

test('text dragged across inside a visual reply is offered and cited as that reply', async () => {
  const javascript = await bundle();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await open(page, javascript);
    const frame = await replyFrame(page);
    // The page's forged report arrived before any gesture: nothing is offered.
    await page.waitForTimeout(400);
    expect(await page.getByRole('button', { name: 'Cite' }).count()).toBe(0);

    // A real drag across "Revenue rose" inside the nested frame.
    const word = frame.locator('#body');
    const box = (await word.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    const selected = await frame.evaluate(() => getSelection()?.toString());
    expect(selected?.startsWith('Revenue')).toBe(true);

    const cite = page.getByRole('button', { name: 'Cite' });
    await cite.waitFor({ state: 'visible', timeout: 10_000 });
    // Placed next to the selection, which sits inside the frame.
    const citeBox = (await cite.boundingBox())!;
    expect(Math.abs(citeBox.y - box.y)).toBeLessThan(80);
    await cite.click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __cited: unknown[] }).__cited.length,
        ),
      )
      .toBe(1);
    const [citation] = await page.evaluate(
      () =>
        (window as unknown as { __cited: Record<string, unknown>[] }).__cited,
    );
    expect(citation).toMatchObject({
      source: 'html',
      messageId: 'reply-1',
      sessionId: 'chat-1',
      turnId: 'turn-1',
      text: selected,
    });
    expect(String(citation.prefix)).toContain('Quarterly activity');
    expect(citation).not.toHaveProperty('revision');
  } finally {
    await browser.close();
  }
}, 60_000);
