/** @vitest-environment jsdom */
import { expect, test, vi } from 'vitest';
import { applyMotion } from '../lib/display-preferences';

/**
 * Expressive motion's component styles are fetched only for someone who
 * chooses Expressive: the applier is what every page runs on start and on each
 * settings change, so this drives it rather than the loader directly.
 */
const sheet = vi.hoisted(() => ({ loads: 0 }));
vi.mock('../styles/component-motion.css', () => {
  sheet.loads += 1;
  return {};
});

const settle = () => new Promise((done) => setTimeout(done, 0));

test('the component motion sheet loads once the person chooses Expressive, and not before', async () => {
  const root = document.documentElement;
  applyMotion(root, 'system');
  applyMotion(root, 'reduce');
  applyMotion(root, undefined);
  await settle();
  expect(sheet.loads).toBe(0);
  expect(root.hasAttribute('data-motion')).toBe(false);

  applyMotion(root, 'expressive');
  applyMotion(root, 'expressive');
  await settle();
  expect(sheet.loads).toBe(1);
  expect(root.getAttribute('data-motion')).toBe('expressive');

  // Leaving Expressive leaves nothing gated on: the sheet's rules all require
  // `data-motion="expressive"`.
  applyMotion(root, 'system');
  expect(root.hasAttribute('data-motion')).toBe(false);
});
