import { describe, expect, test } from 'vitest';
import {
  DEFAULT_SNOOZE_SHORTCUTS,
  INTERRUPTION_DEFAULTS,
  interruptionKindForCategory,
} from '../interruptions.js';

describe('interruption contracts', () => {
  test.each([
    ['approval-request', 'approval'],
    ['pairing-request', 'access-request'],
    ['room-mention', 'mention'],
    ['agent-attention', 'agent-message'],
    ['turn-completed', 'chat-finished'],
    ['turn-stopped', 'chat-failed'],
    ['scheduler-unhealthy', 'automation-failed'],
    ['external-monitor', 'monitor-result'],
    ['review-threads', 'pull-request'],
    ['new-plugin-event', 'other'],
    ['constructor', 'other'],
  ])('classifies the delivered category %s as %s', (category, kind) => {
    expect(interruptionKindForCategory(category)).toBe(kind);
  });

  test('background results default to the bell and actionable requests pop up', () => {
    expect(
      Object.entries(INTERRUPTION_DEFAULTS).filter(
        ([, choice]) => choice !== 'popup',
      ),
    ).toEqual([
      ['chat-finished', 'bell'],
      ['monitor-result', 'bell'],
      ['pull-request', 'bell'],
    ]);
    expect(DEFAULT_SNOOZE_SHORTCUTS).toEqual([
      'in-1-hour',
      'this-evening',
      'tomorrow-morning',
      'next-week',
    ]);
  });
});
