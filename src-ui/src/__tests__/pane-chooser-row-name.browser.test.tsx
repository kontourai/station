import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// The pane chooser's rows in each shape the chooser draws: a placement state
// (Add, Showing, In rail) or, for a row that cannot open yet, its reason.
// The real row and the chooser's sheet, as a menu and as a list.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { PaneChooserRow } from './src-ui/src/components/NavRow';
  import './src-ui/src/workspace-panes/RegionEmptyChooser.css';

  const glyph = <svg width="16" height="16" aria-hidden="true"><rect width="16" height="16" /></svg>;
  createRoot(document.getElementById('root')).render(
    <div className="region-chooser">
      <div role="menu" aria-label="Add to Right region" className="region-chooser__list">
        <PaneChooserRow menuitem name="Agents" icon={glyph} state="Add" />
        <PaneChooserRow menuitem name="Chat" icon={glyph} state="Showing" />
        <PaneChooserRow
          menuitem
          disabled
          name="Changes"
          icon={glyph}
          detail="Choose a project for this dock before opening that pane."
        />
      </div>
      <ul aria-label="Add to Left region" className="region-chooser__list">
        <li><PaneChooserRow name="Files" icon={glyph} state="Add" /></li>
        <li><PaneChooserRow name="Terminal" icon={glyph} state="In rail" /></li>
      </ul>
    </div>
  );
`;

test('each pane chooser row is named by the words it shows, in the order it shows them', async () => {
  const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
    viewport: { width: 1440, height: 900 },
  });
  try {
    const base = await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await base.evaluate((style) => document.head.prepend(style));
    const menu = page.getByRole('menu', { name: 'Add to Right region' });
    const list = page.getByRole('list', { name: 'Add to Left region' });
    // The names callers and tests look rows up by still resolve in Chromium.
    await menu
      .getByRole('menuitem', { name: 'Agents Add', exact: true })
      .waitFor();
    await menu
      .getByRole('menuitem', { name: 'Chat Showing', exact: true })
      .waitFor();
    await menu
      .getByRole('menuitem', {
        name: 'Changes Choose a project for this dock before opening that pane.',
        exact: true,
      })
      .waitFor();
    await list
      .getByRole('button', { name: 'Files Add', exact: true })
      .waitFor();
    await list
      .getByRole('button', { name: 'Terminal In rail', exact: true })
      .waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      // The Gallery's axe run: visible text must be part of the name.
      const violations = await getBlockingAccessibilityViolations(
        page,
        'pane-chooser-row',
        '.region-chooser',
      );
      expect(
        violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map((node) => node.target.join(' ')),
        })),
      ).toEqual([]);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
