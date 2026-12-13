import { beforeEach, describe, expect, test } from 'vitest';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { firstRunStore } from '../first-run-store';
import { FIRST_RUN_TOUR_STEPS } from '../tour-steps';

describe('firstRunStore persistence', () => {
  beforeEach(() => {
    firstRunStore.reset();
  });

  test('defaults to the Connect chapter with no step recorded', () => {
    expect(firstRunStore.getSnapshot()).toEqual({ chapter: 'connect' });
  });

  test('records the tour step so leaving mid-tour resumes there', () => {
    const second = FIRST_RUN_TOUR_STEPS[1];
    firstRunStore.enterChapter('tour');
    firstRunStore.recordTourStep(second.id);
    expect(firstRunStore.getSnapshot()).toEqual({
      chapter: 'tour',
      tourStepId: second.id,
    });
    // The persisted value is what a fresh read sees, not component state
    // that dies with the page.
    expect(deviceSettingsStore.get('firstRunProgress')).toEqual({
      chapter: 'tour',
      tourStepId: second.id,
    });
  });

  test('skipping out of the tour persists exactly like finishing it', () => {
    firstRunStore.enterChapter('tour');
    firstRunStore.recordTourStep(FIRST_RUN_TOUR_STEPS[1].id);
    firstRunStore.finish();
    expect(firstRunStore.getSnapshot().chapter).toBe('done');
  });

  test('notifies subscribers when progress moves', () => {
    let notifications = 0;
    const unsubscribe = firstRunStore.subscribe(() => {
      notifications += 1;
    });
    firstRunStore.enterChapter('about-you');
    expect(notifications).toBeGreaterThan(0);
    unsubscribe();
  });
});
