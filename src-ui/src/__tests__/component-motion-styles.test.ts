/** @vitest-environment jsdom */
import { expect, test, vi } from 'vitest';
import { applyMotionTransitions } from '../lib/display-preferences';

/**
 * The opt-in's component styles are fetched only for someone who opts in:
 * the applier is what every page runs on start and on each settings change,
 * so this drives it rather than the loader directly.
 */
const sheet = vi.hoisted(() => ({ loads: 0 }));
vi.mock('../styles/component-motion.css', () => {
  sheet.loads += 1;
  return {};
});

const settle = () => new Promise((done) => setTimeout(done, 0));

test('the component motion sheet loads once the person opts in, and not before', async () => {
  const root = document.documentElement;
  applyMotionTransitions(root, false);
  applyMotionTransitions(root, undefined);
  await settle();
  expect(sheet.loads).toBe(0);
  expect(root.hasAttribute('data-motion-transitions')).toBe(false);

  applyMotionTransitions(root, true);
  applyMotionTransitions(root, true);
  await settle();
  expect(sheet.loads).toBe(1);
  expect(root.getAttribute('data-motion-transitions')).toBe('on');

  // Turning it off leaves nothing gated on: the sheet's rules all require
  // the attribute.
  applyMotionTransitions(root, false);
  expect(root.hasAttribute('data-motion-transitions')).toBe(false);
});
