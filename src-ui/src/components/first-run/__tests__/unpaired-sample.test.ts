import { createSampleWorkspaceSeed } from '@kontourai/station-shared/sample-workspace';
import { describe, expect, test, vi } from 'vitest';
import { FIRST_RUN_TOUR_STEPS } from '../tour-steps';
import {
  sampleSurfaceForAnchor,
  UNPAIRED_SAMPLE_PROJECT,
} from '../unpaired-sample';

vi.mock(
  import('@kontourai/station-shared/sample-workspace'),
  async (importOriginal) => {
    const { createSampleWorkspaceSeed } = await importOriginal();
    return {
      createSampleWorkspaceSeed: (now?: Date) => {
        const seed = createSampleWorkspaceSeed(now);
        seed.firstRun.project.name = 'Mossglass rehearsal';
        for (const surface of Object.values(seed.firstRun.surfaces)) {
          surface.title += ' (rehearsal)';
          surface.eyebrow += ' (rehearsal)';
          surface.body += ' (rehearsal)';
        }
        return seed;
      },
    };
  },
);

describe('unpaired sample surfaces', () => {
  test('every shipped tour step has a labeled sample card', () => {
    for (const step of FIRST_RUN_TOUR_STEPS) {
      expect(
        sampleSurfaceForAnchor(step.anchor),
        `tour step ${step.id} has no sample surface for ${step.anchor}`,
      ).not.toBeNull();
    }
  });

  test('sample copy does not wear a derived verdict', () => {
    for (const step of FIRST_RUN_TOUR_STEPS) {
      const surface = sampleSurfaceForAnchor(step.anchor);
      const text = `${surface?.eyebrow ?? ''} ${surface?.title ?? ''} ${surface?.body ?? ''}`;
      expect(text).not.toMatch(/\b(verified|ready|pass|passed)\b/i);
    }
  });
});

test('the tour follows changed seed copy for every anchor', () => {
  const { firstRun } = createSampleWorkspaceSeed();
  expect(UNPAIRED_SAMPLE_PROJECT).toBe(firstRun.project.name);
  for (const [anchor, surface] of Object.entries(firstRun.surfaces)) {
    expect(sampleSurfaceForAnchor(anchor)).toEqual(surface);
  }
  expect(sampleSurfaceForAnchor('toString')).toBeNull();
});
