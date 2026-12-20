import { expect, test } from 'vitest';
import { auditPageLayout } from '../../../../tests/helpers/gallery-ui-audit';
import { scrollBrowserFixture } from '../../__tests__/scroll-browser-fixture';

test.each(['valley', 'coast', 'dunes'])(
  '%s fills the workspace without cropping the foreground at the viewport edges',
  async (scene) => {
    const { browser, page, errors } = await scrollBrowserFixture(`
      import { createRoot } from 'react-dom/client';
      import WorkspaceLandscape from '@/components/WorkspaceLandscape';
      import { setActiveCustomAppearance } from '@/lib/custom-appearance/controller';
      setActiveCustomAppearance({
        version: 1, name: 'Landscape', palette: {}, css: '',
        visual: { landscape: 0.65, scene: ${scene === 'valley' ? 'undefined' : JSON.stringify(scene)} },
      });
      createRoot(document.getElementById('root')).render(<WorkspaceLandscape />);
    `);
    try {
      const foreground = page.locator(
        `[data-scene="${scene}"] .station-landscape`,
      );
      await foreground.waitFor();
      for (const width of [320, 390, 412, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        const layout = await auditPageLayout(page);
        expect.soft(layout.elements, `${width}px`).toEqual([]);
        expect
          .soft(await foreground.boundingBox())
          .toMatchObject({ x: 0, width });
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
