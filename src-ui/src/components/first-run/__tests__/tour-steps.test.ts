import { describe, expect, test } from 'vitest';
import { APP_DESTINATION_REGISTRY } from '../../../app-shell/destination-registry';
import { FIRST_RUN_TOUR_STEPS } from '../tour-steps';
import { sampleSurfaceForAnchor } from '../unpaired-sample';

describe('the sample walkthrough steps', () => {
  test('every step is distinct and each anchor names a sample surface', () => {
    const ids = FIRST_RUN_TOUR_STEPS.map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const step of FIRST_RUN_TOUR_STEPS)
      expect(sampleSurfaceForAnchor(step.anchor), step.id).toBeTruthy();
  });
});

describe('the Customize step', () => {
  // The step speaks for the Customize page, so every kind it names must be
  // one of that page's items; a kind the page dropped would send a new
  // person looking for something Customize does not list. The unpaired
  // sample's Customize card names the same kinds and is held to the same rule.
  const customizeItems = () =>
    new Set(
      APP_DESTINATION_REGISTRY.getCustomizeNav().map((item) =>
        item.label.toLowerCase(),
      ),
    );
  const expectOnlyCustomizeKinds = (list: string) => {
    const named = list.toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/);
    const items = customizeItems();
    expect(named.length).toBeGreaterThan(1);
    for (const kind of named) expect(items).toContain(kind);
  };

  test('names only kinds the Customize page lists', () => {
    const step = FIRST_RUN_TOUR_STEPS.find(
      (candidate) => candidate.anchor === 'customize',
    );
    const list = step?.body.match(/^Choose the (.+) that power your work\.$/);
    expect(list, 'the step lists what Customize holds').toBeTruthy();
    expectOnlyCustomizeKinds(list![1]);

    const sample = sampleSurfaceForAnchor('customize');
    expect(sample, 'the unpaired sample has a Customize card').toBeTruthy();
    expectOnlyCustomizeKinds(sample!.eyebrow);
  });
});
