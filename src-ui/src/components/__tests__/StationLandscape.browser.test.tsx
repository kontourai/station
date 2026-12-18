import { expect, test } from 'vitest';
import { auditPageLayout } from '../../../../tests/helpers/gallery-ui-audit';
import { scrollBrowserFixture } from '../../__tests__/scroll-browser-fixture';
import { SCENE_SUBJECT } from '../StationScenes';

test.each(['valley', 'coast', 'dunes'] as const)(
  '%s spans a wide window as drawn, and on a narrow one is drawn larger, unstretched, with its subject in view',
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
      const [from, to] = SCENE_SUBJECT[scene];
      for (const [width, height] of [
        [320, 568],
        [360, 740],
        [390, 844],
        [412, 915],
        [768, 1024],
        [1440, 900],
      ]) {
        await page.setViewportSize({ width, height });
        const label = `${width}x${height}`;
        const layout = await auditPageLayout(page);
        const box = (await foreground.boundingBox())!;
        // Nothing scrolls sideways, and the only thing past the window's
        // edge is the drawing itself where it is cropped, clipped by its sky.
        expect.soft(layout.documentOverflow, label).toBe(0);
        const cropped = box.width > width + 1;
        expect
          .soft(
            layout.elements.map(({ left, right }) => ({ left, right })),
            label,
          )
          .toEqual(
            cropped
              ? [
                  {
                    left: Math.round(box.x),
                    right: Math.round(box.x + box.width),
                  },
                ]
              : [],
          );
        // Never stretched: the box keeps the drawing's 1440 by 400.
        expect
          .soft(Math.abs(box.width / box.height - 3.6), label)
          .toBeLessThan(0.01);
        // It stands on the bottom edge and covers the width.
        expect.soft(box.y + box.height, label).toBeCloseTo(height, 0);
        expect.soft(box.x, label).toBeLessThanOrEqual(0.5);
        expect
          .soft(box.x + box.width, label)
          .toBeGreaterThanOrEqual(width - 0.5);
        // The subject's whole span is inside the window.
        const scale = box.width / 1440;
        expect.soft(box.x + from * scale, label).toBeGreaterThanOrEqual(-0.5);
        expect.soft(box.x + to * scale, label).toBeLessThanOrEqual(width + 0.5);
        // Taller than the strip its width alone would give it, up to 28% of
        // the window, and exactly as drawn once the window is wide enough.
        const strip = (width * 400) / 1440;
        if (strip >= 0.28 * height) {
          expect.soft(cropped, label).toBe(false);
          expect.soft(box, label).toMatchObject({ x: 0, width });
        } else {
          expect.soft(box.height, label).toBeGreaterThan(strip + 20);
          expect
            .soft(box.height, label)
            .toBeLessThanOrEqual(0.28 * height + 0.5);
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
);
