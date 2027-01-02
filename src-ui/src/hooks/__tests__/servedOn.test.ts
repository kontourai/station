import { describe, expect, test } from 'vitest';
import { servedOn } from '../useSurfaceVisibilityFlags';

/**
 * A feature only some hosts serve reads its catalog entry as "served" only
 * when the entry is listed and on. A hosted Station leaves the personal-host
 * entries out, so a missing entry must never read as on.
 */
describe('servedOn', () => {
  const personal = [
    { id: 'device-lab', enabled: true },
    { id: 'browser-experience', enabled: true },
  ];

  test('a personal-shaped catalog that lists the entry on serves it', () => {
    expect(servedOn(personal, 'device-lab')).toBe(true);
  });

  test('a hosted-shaped catalog without the entry does not', () => {
    expect(servedOn([], 'device-lab')).toBe(false);
    expect(
      servedOn([{ id: 'walkthroughs', enabled: true }], 'device-lab'),
    ).toBe(false);
  });

  test('an older host that lists the entry off does not', () => {
    expect(servedOn([{ id: 'device-lab', enabled: false }], 'device-lab')).toBe(
      false,
    );
  });

  test('a catalog that has not answered does not', () => {
    expect(servedOn(undefined, 'device-lab')).toBe(false);
  });
});
