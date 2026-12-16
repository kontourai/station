import { describe, expect, test } from 'vitest';
import { stationDisplayName } from '../hooks/useActiveStationName';

describe('stationDisplayName (#4402)', () => {
  test('the seeded "Default" connection reads as the machine it runs on', () => {
    expect(stationDisplayName('Default', 'desktop-win')).toBe('desktop-win');
  });

  test('a name the person chose is kept, even one equal to a machine name', () => {
    expect(stationDisplayName('Home server', 'desktop-win')).toBe(
      'Home server',
    );
    expect(stationDisplayName('default', 'desktop-win')).toBe('default');
  });

  test('without a known machine name the stored name stays', () => {
    expect(stationDisplayName('Default', undefined)).toBe('Default');
    // `resolveHostName`'s fallback is not a machine name.
    expect(stationDisplayName('Default', 'the host')).toBe('Default');
    expect(stationDisplayName(undefined, 'desktop-win')).toBeUndefined();
    expect(stationDisplayName('  ', 'desktop-win')).toBeUndefined();
  });

  test('the Station’s own name, when its operator saved one, is the one name every surface shows', () => {
    // The chip, the Station page and the Stations list all read this: the
    // seeded entry shows the saved name, not the computer's and not "Default".
    expect(stationDisplayName('Default', 'desktop-win', 'Studio Mac')).toBe(
      'Studio Mac',
    );
    // With no saved name the server reports the computer's name as the
    // Station's, so the answer is the same one.
    expect(stationDisplayName('Default', 'desktop-win', 'desktop-win')).toBe(
      'desktop-win',
    );
    // A name this device gave a saved Station is still shown as given.
    expect(stationDisplayName('Build Box', 'desktop-win', 'Studio Mac')).toBe(
      'Build Box',
    );
    // A blank saved name is not a name.
    expect(stationDisplayName('Default', 'desktop-win', '  ')).toBe(
      'desktop-win',
    );
  });
});
