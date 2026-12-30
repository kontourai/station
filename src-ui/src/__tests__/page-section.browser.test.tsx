import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import { scrollBrowserFixture } from './scroll-browser-fixture';

test('section actions use the available pane width and wrap long labels without clipping', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {PageSection} from './src-ui/src/components/PageSection';
    import {Button} from './src-ui/src/components/Button';
    import {Count} from './src-ui/src/components/Count';
    createRoot(document.getElementById('root')).render(<main style={{maxWidth:310}}>
      <PageSection title="Tools" description="Check the available tools before choosing which ones to allow." actions={<Button>Add tools</Button>}>First</PageSection>
      <PageSection title="Layout options" actions={<a href="#layout">Add layout</a>}>Second</PageSection>
      <PageSection title="A longer section heading" actions={<Button>Choose a different configuration for this Project</Button>}>Third</PageSection>
      <PageSection title="Other tasks" actions={<><Button>Start a Task</Button><Button>View recent activity</Button></>}>Fourth</PageSection>
      <PageSection title="Waiting on you" actions={<Count value={12} />}>Fifth</PageSection>
    </main>);
  `);
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [label, action] of [
        ['Tools', 'Add tools'],
        ['Layout options', 'Add layout'],
        ['Waiting on you', '12'],
      ]) {
        const heading = (await page
          .getByRole('heading', { name: label, exact: true })
          .boundingBox())!;
        const button = (await page
          .getByText(action, { exact: true })
          .boundingBox())!;
        expect(button.x).toBeGreaterThan(heading.x + heading.width);
        expect(heading.y + heading.height / 2).toBeGreaterThanOrEqual(button.y);
        expect(heading.y + heading.height / 2).toBeLessThanOrEqual(
          button.y + button.height,
        );
      }
      const controls = page.locator('main button, main a');
      expect(await controls.count()).toBe(5);
      for (const control of await controls.all()) {
        await control.focus();
        expect(
          await control.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const parent = element.closest('section')!.getBoundingClientRect();
            return (
              document.activeElement === element &&
              rect.left >= parent.left &&
              rect.right <= parent.right &&
              element.scrollWidth <= element.clientWidth &&
              element.scrollHeight <= element.clientHeight
            );
          }),
        ).toBe(true);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
