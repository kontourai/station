import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { resolveCssImports } from '../../../tests/helpers/css-cascade-fixture';
import {
  scrollBrowserFixture,
  serveInterfaceFonts,
} from './scroll-browser-fixture';

test('section actions use the available pane width and wrap long labels without clipping', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(`
    import {createRoot} from 'react-dom/client';
    import {PageSection} from './src-ui/src/components/PageSection';
    import {Button} from './src-ui/src/components/Button';
    createRoot(document.getElementById('root')).render(<main style={{maxWidth:310}}>
      <PageSection title="Tools" description="Check the available tools before choosing which ones to allow." actions={<Button>Add tools</Button>}>First</PageSection>
      <PageSection title="Layout options" actions={<a href="#layout">Add layout</a>}>Second</PageSection>
      <PageSection title="A longer section heading" actions={<Button>Choose a different configuration for this Project</Button>}>Third</PageSection>
      <PageSection title="Other tasks" actions={<><Button>Start a Task</Button><Button>View recent activity</Button></>}>Fourth</PageSection>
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

test('the section aligns content and controls with the selected interface font and text size', async () => {
  const { page, browser, errors } = await scrollBrowserFixture(
    `
    import {createRoot} from 'react-dom/client';
    import {PageSection,PageSectionGroup} from './src-ui/src/components/PageSection';
    import {Button} from './src-ui/src/components/Button';
    import {applyInterfaceFont,applyTextSize} from './src-ui/src/lib/font-preferences';
    window.addEventListener('change-font', () => {
      applyInterfaceFont(document.documentElement,'serif');
      applyTextSize(document.documentElement,125);
      document.documentElement.dataset.density='compact';
    });
    createRoot(document.getElementById('root')).render(
      <PageSection title="People" actions={<Button>Invite</Button>}>
        <PageSectionGroup title="Members"><p>Project members</p></PageSectionGroup>
        <h3>Invitations</h3>
      </PageSection>
    );
  `,
    [],
    {},
    serveInterfaceFonts,
  );
  try {
    await page.addStyleTag({
      content: resolveCssImports(resolve('src-ui/src/index.css')),
    });
    await page.getByRole('button', { name: 'Invite' }).waitFor();
    expect(
      await page.evaluate(
        async () => (await document.fonts.load('400 16px "DM Sans"')).length,
      ),
    ).toBeGreaterThan(0);
    for (const compact of [false, true]) {
      if (compact)
        await page.evaluate(() =>
          window.dispatchEvent(new Event('change-font')),
        );
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const [title, button, group, copy, heading] = await page
          .locator('h2,button,h3,p')
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const style = getComputedStyle(node);
              return {
                family: style.fontFamily,
                size: Number.parseFloat(style.fontSize),
                weight: style.fontWeight,
                x: node.getBoundingClientRect().x,
              };
            }),
          );
        expect(title.family).toContain(compact ? 'Georgia' : 'DM Sans');
        expect(title.size).toBe(compact ? 17.5 : 15);
        expect(heading).toEqual(title);
        expect(group).toEqual(title);
        expect(button.family).toBe(title.family);
        expect(copy.family).toBe(title.family);
        expect(copy.size).toBe(compact ? 15.625 : 13);
        expect(button.size).toBe(copy.size);
        expect(copy.x).toBe(title.x);
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
