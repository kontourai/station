import { expect, test } from 'vitest';
import {
  act,
  DOCK,
  measureRoom,
  openRoomAt,
  PHONE,
  SIZES,
  settle,
} from './room-page-fixture';

// A route slides in (route-transition.css) while the room opens inside it, so
// each case holds that slide at a chosen moment, opens the room, then lets the
// slide end.

test.each(SIZES)(
  'a room opened during the route slide is as tall as one opened after it ($width px)',
  async (size) => {
    const heights: Record<string, number> = {};
    for (const progress of [1, 0, 0.05, 0.25, 0.6]) {
      const { browser, page, errors } = await openRoomAt(size, progress);
      try {
        const measured = await measureRoom(page);
        heights[progress] = measured.height;
        expect(
          measured.gapBelow,
          `only the dock is below a room opened ${progress} into the slide`,
        ).toBe(DOCK);
        expect(measured.pageScrolls).toBe(false);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    }
    expect(new Set(Object.values(heights)).size, JSON.stringify(heights)).toBe(
      1,
    );
  },
);

test('the phone keyboard opening and closing during the slide leaves the room full height', async () => {
  const { browser, page, errors } = await openRoomAt(
    PHONE,
    0,
    async (sliding) => {
      await act(sliding, 'keyboard', 300);
      // Frames without ending the slide.
      await sliding.waitForTimeout(100);
    },
  );
  try {
    // The keyboard covers the dock's band, so the room reserves nothing for it.
    expect((await measureRoom(page)).gapBelow).toBe(0);
    await act(page, 'keyboard', 0);
    await settle(page);
    expect((await measureRoom(page)).gapBelow).toBe(DOCK);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('turning the phone during the slide and back again leaves the room full height', async () => {
  const { browser, page, errors } = await openRoomAt(
    PHONE,
    0,
    async (sliding) => {
      await sliding.setViewportSize({ width: 844, height: 430 });
      await sliding.waitForTimeout(100);
    },
  );
  try {
    expect((await measureRoom(page)).gapBelow).toBe(DOCK);
    await page.setViewportSize(PHONE);
    await settle(page);
    expect((await measureRoom(page)).gapBelow).toBe(DOCK);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
