import { describe, expect, test } from 'vitest';
import { notificationCategoryLabel } from '../notificationLabels';

describe('notificationCategoryLabel', () => {
  test('the scheduler notices speak of automations, not the scheduler', () => {
    expect(notificationCategoryLabel('scheduler-unhealthy')).toBe(
      'Automations',
    );
    expect(notificationCategoryLabel('job-failure')).toBe('Automation failed');
  });

  test('a kind with no entry reads as one sentence, never a slug or Title Case', () => {
    expect(notificationCategoryLabel('some-new-kind')).toBe('Some new kind');
    expect(notificationCategoryLabel('external_monitor')).toBe(
      'External monitor',
    );
    // Capitals inside the slug do not survive into the sentence.
    expect(notificationCategoryLabel('Some_NEW-Kind')).toBe('Some new kind');
  });

  test('the existing entries are unchanged', () => {
    expect(notificationCategoryLabel('approval-request')).toBe(
      'Approval request',
    );
  });
});
