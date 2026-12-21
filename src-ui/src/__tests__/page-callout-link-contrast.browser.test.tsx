import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { getBlockingAccessibilityViolations } from '../../../tests/helpers/accessibility';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

// Customize's "Nothing can start a chat yet." banner: the real PageCallout
// with the real link-style action (Open Engines), in each tone a callout
// takes, on the page.
const fixture = `
  import { createRoot } from 'react-dom/client';
  import { Button } from './src-ui/src/components/Button';
  import { PageCallout } from './src-ui/src/components/PageCallout';

  const tones = ['info', 'warning', 'error', 'blocked', 'positive'];
  createRoot(document.getElementById('root')).render(
    <main style={{ padding: '24px', background: 'var(--k-bg)', minHeight: '100vh' }}>
      {tones.map((tone) => (
        <PageCallout
          key={tone}
          calloutId={'fixture-' + tone}
          tone={tone}
          titleAs="h2"
          title="Nothing can start a chat yet."
          ariaLabel={'Callout ' + tone}
          action={
            <Button variant="ghost" tone="link" size="sm" onClick={() => {}}>
              Open Engines
            </Button>
          }
        >
          Sign in to an engine, or add a provider so Station's own engine can run.
        </PageCallout>
      ))}
    </main>
  );
`;

test('a callout keeps its link-style action legible on every tone in both themes', async () => {
  for (const width of [1440, 390]) {
    const { browser, page, errors } = await scrollBrowserFixture(fixture, [], {
      viewport: { width, height: 900 },
    });
    try {
      const base = await page.addStyleTag({
        content: resolveCssImports(resolve('src-ui/src/index.css')),
      });
      await base.evaluate((style) => document.head.prepend(style));
      const actions = page.getByRole('button', { name: 'Open Engines' });
      await actions.first().waitFor();
      await expect(actions.count()).resolves.toBe(5);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          document.documentElement.dataset.theme = value;
        }, theme);
        // The Gallery's axe run over the callouts.
        const violations = await getBlockingAccessibilityViolations(
          page,
          'page-callout-link',
          'main',
        );
        expect(
          violations.map(({ id, nodes }) => ({
            id,
            targets: nodes.map((node) => node.target.join(' ')),
          })),
        ).toEqual([]);
        // It still reads as a link.
        const decoration = await actions
          .first()
          .evaluate((element) => getComputedStyle(element).textDecorationLine);
        expect(decoration).toBe('underline');
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }
}, 90_000);
