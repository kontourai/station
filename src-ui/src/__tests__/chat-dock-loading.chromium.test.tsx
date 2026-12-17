/** @vitest-environment jsdom */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { ChatPaneLoading } from '../app-shell/RegionShells';

const css = ['index.css', 'components/Skeleton.css']
  .map((path) => resolveCssImports(resolve(import.meta.dirname, '..', path)))
  .join('\n');

const loading = renderToStaticMarkup(<ChatPaneLoading />);

function shell(dockBody: string, collapsed: boolean) {
  return `<!doctype html><html><style>${css}</style>
    <div id="root"><div class="app">
      <div class="app__main">
        <main class="main-content"><div class="content-view">
          <div style="flex:none;height:300vh"></div>
        </div></main>
        <div data-region="bottom" class="chat-dock${collapsed ? ' is-collapsed' : ''}" style="height:320px">
          <div class="chat-workspace-header"><div class="chat-workspace-header__title-zone">
            <button class="chat-workspace-header__title">Chat</button>
          </div></div>
          ${dockBody}
        </div>
      </div>
    </div></div>`;
}

// #5771: the placeholder was taller than the settled collapsed dock, so the
// page's scroll viewport grew when Chat arrived and a page scrolled to its
// end jumped by the difference.
test('a collapsed dock keeps its settled height while Chat loads, so a scrolled page does not move', async () => {
  assertNoImportsSurvive(css);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 700 },
    });
    const measure = async (dockBody: string, collapsed: boolean) => {
      await page.setContent(shell(dockBody, collapsed));
      return page.evaluate(() => {
        const view = document.querySelector('.content-view') as HTMLElement;
        view.scrollTop = view.scrollHeight;
        return {
          dock: (
            document.querySelector('[data-region="bottom"]') as HTMLElement
          ).getBoundingClientRect().height,
          viewport: view.clientHeight,
          scrollTop: view.scrollTop,
        };
      });
    };
    // The settled collapsed dock: its bar, with the chat body hidden.
    const settled = await measure('', true);
    const pending = await measure(loading, true);
    expect(settled.dock).toBeGreaterThan(0);
    expect(pending.dock).toBe(settled.dock);
    expect(pending.viewport).toBe(settled.viewport);
    expect(pending.scrollTop).toBe(settled.scrollTop);

    // An open dock still shows the placeholder inside its body.
    await page.setContent(shell(loading, false));
    expect(
      await page
        .getByRole('status', { name: 'Loading Chat' })
        .evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThan(0);
  } finally {
    await browser.close();
  }
});
