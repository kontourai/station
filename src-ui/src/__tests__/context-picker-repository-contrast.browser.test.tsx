import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The start composer's Project picker: the real option list in the composer
// popover panel it opens in, with a detected repository and a plain folder.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { ContextPickerOptions } from './src-ui/src/components/chat-start/ContextPickerOptions';
  import './src-ui/src/components/control-surfaces.css';
  import './src-ui/src/components/chat-start/StartComposer.css';
  import './src-ui/src/components/chat-start/StartMenus.css';

  const options = [
    { value: '__global__', label: 'No project', glyph: 'globe' },
    {
      value: 'demo-project', label: 'Demo Project', workingDirectory: '/work/station',
      repository: 'kontourai/station', repositoryRemote: 'github.com/kontourai/station',
    },
    { value: 'docs', label: 'Docs Site', workingDirectory: '/work/docs/site' },
  ];
  createRoot(document.getElementById('root')).render(
    <div className="composer-popover-panel start-menu__panel" role="dialog" aria-label="Choose project">
      <div className="start-menu__list">
        <ContextPickerOptions
          contextSearch=""
          onContextSearchChange={() => {}}
          autoFocusFilter={false}
          onEscape={() => {}}
          filteredContextOptions={options}
          selectedContext="docs"
          onSelectContext={() => {}}
          folderlessHint={{ kind: 'home' }}
        />
      </div>
    </div>
  );
`;

test('the Project picker keeps a repository and folder legible beside the name in both themes', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 1440, height: 900 },
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const dir = page.locator('.new-chat-modal__dropdown-item-dir');
    await expect(dir.count()).resolves.toBe(2);
    await page.getByText('kontourai/station').waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      // The Gallery's axe run, over the open picker (the selected row too).
      const violations = await getBlockingAccessibilityViolations(
        page,
        'context-picker-repository',
        '[aria-label="Choose project"]',
      );
      expect(
        violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map((node) => node.target.join(' ')),
        })),
      ).toEqual([]);
      // The quiet tone comes from a text colour, not from fading the text.
      const opacity = await dir
        .first()
        .evaluate((element) => getComputedStyle(element).opacity);
      expect(opacity).toBe('1');
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
