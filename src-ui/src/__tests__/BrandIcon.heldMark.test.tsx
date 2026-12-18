/**
 * @vitest-environment jsdom
 */

import { act, render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

// The first-run engine cards paint beside Home's start composer. Their marks
// wait for that composer's first paint, so the marks chunk is not one of the
// requests Home's first view waits on.
const chunk = vi.hoisted(() => ({ loads: 0 }));

vi.mock('../components/icons/BrandMarks', async (importOriginal) => {
  chunk.loads += 1;
  return importOriginal();
});

import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { BrandIcon } from '../components/icons/BrandIcon';

const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

test('a mark held for Home draws only after Home paints, in the box it already had', async () => {
  const held = render(
    <BrandIcon name="Codex" engineId="codex" size={24} markAfterHomePaint />,
  );
  const tile = held.container.querySelector<HTMLElement>(
    '[data-brand-key="codex"]',
  );
  await settle();
  expect(chunk.loads).toBe(0);
  expect(tile?.querySelector('svg')).toBeNull();
  expect(tile?.style.width).toBe('24px');
  expect(tile?.style.height).toBe('24px');

  act(() => markHomeStartPainted());
  await waitFor(() =>
    expect(tile?.querySelector('svg')?.getAttribute('viewBox')).toBe(
      '4 4 15.5 15.5',
    ),
  );
  expect(chunk.loads).toBe(1);
  expect(tile?.style.width).toBe('24px');

  // Once released, a held mark mounting later draws in its first commit.
  const later = render(
    <BrandIcon name="Codex" engineId="codex" markAfterHomePaint />,
  );
  expect(later.container.querySelector('svg')).not.toBeNull();
});
