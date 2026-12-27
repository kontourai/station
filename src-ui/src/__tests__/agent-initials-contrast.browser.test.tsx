import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { contrastRatio } from '../../../tests/helpers/color-contrast';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// An agent without a picture, in a list and in a phone's message box, which
// draws the marks it holds without a tile.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { AgentIcon } from './src-ui/src/components/icons/AgentIcon';
  import './src-ui/src/components/control-surfaces.css';
  import './src-ui/src/components/agent-model/AgentModelPicker.css';

  const agent = { slug: 'harbour-helper', name: 'Harbour Helper' };
  const Mark = () => <AgentIcon agent={agent} size={20} />;
  createRoot(document.getElementById('root')).render(
    <>
      <p data-place="a list"><Mark /></p>
      <div data-place="a phone's message box" className="chat-input" data-phone-compact>
        <button type="button" className="agent-model-trigger">
          <span className="agent-model-trigger__marks"><Mark /></span>
        </button>
      </div>
    </>,
  );
`;

test('the initials of an agent without a picture are readable in the message box too', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 390, height: 844 },
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const places = page.locator('[data-place]');
    await expect.poll(() => places.count()).toBe(2);
    const unreadable: string[] = [];
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      for (const place of await places.all()) {
        const initials = place.locator('.brand-icon__initials');
        expect(await initials.textContent()).toBe('HH');
        const ratio = await contrastRatio(initials);
        if (ratio < 4.5)
          unreadable.push(
            `${await place.getAttribute('data-place')}, ${theme}: ${ratio.toFixed(2)}`,
          );
      }
    }
    expect(unreadable).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
