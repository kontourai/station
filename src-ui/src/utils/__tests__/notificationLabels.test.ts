import { describe, expect, test } from 'vitest';
import { notificationCategoryLabel } from '../notificationLabels';

describe('notificationCategoryLabel', () => {
  test('automation settings and failures use their visible category labels', () => {
    expect(notificationCategoryLabel('scheduler-unhealthy')).toBe(
      'Automations',
    );
    expect(notificationCategoryLabel('job-failure')).toBe('Failed');
    expect(notificationCategoryLabel('job-interrupted')).toBe('Interrupted');
  });

  test('a kind with no entry reads as one sentence, never a slug or Title Case', () => {
    expect(notificationCategoryLabel('some-new-kind')).toBe('Some new kind');
    expect(notificationCategoryLabel('external_monitor')).toBe(
      'External monitor',
    );
    // Capitals inside the slug do not survive into the sentence.
    expect(notificationCategoryLabel('Some_NEW-Kind')).toBe('Some new kind');
  });

  test('an approval request uses the Needs approval label', () => {
    expect(notificationCategoryLabel('approval-request')).toBe(
      'Needs approval',
    );
  });
});
