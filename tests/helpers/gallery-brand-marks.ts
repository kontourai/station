import { expect, type Page } from '@playwright/test';

/** Lazy marks may still be loading after the data skeleton disappears. */
export async function assertGalleryBrandMarks(page: Page) {
  const marks = page.locator('.brand-icon[data-brand-key]');
  await expect(
    marks.filter({
      hasNot: page.locator('svg, img, .brand-icon__glyph, .brand-icon__mask'),
    }),
  ).toHaveCount(0, { timeout: 15_000 });

  // A mask element alone can still be blank. Verify the actual CSS resource
  // and decode each distinct mark once, including those below the fold.
  await marks.locator('.brand-icon__mask').evaluateAll(async (masks) => {
    const sources = new Set<string>();
    for (const mask of masks) {
      const key =
        mask.closest<HTMLElement>('[data-brand-key]')?.dataset.brandKey;
      const source = new URL(`/provider-icons/${key}.svg`, location.origin)
        .href;
      if (!key || getComputedStyle(mask).maskImage !== `url("${source}")`) {
        throw new Error(`Missing or mismatched brand mask for ${key}`);
      }
      sources.add(source);
    }
    await Promise.all(
      Array.from(sources, async (source) => {
        const image = new Image();
        image.src = source;
        await image.decode();
      }),
    );
  });
}
