/**
 * #5869: the dispatch brief's late binding to the held automation chat
 * fails closed. Unbound (the routes have not composed the hold yet) or
 * throwing, every other Session's last turn is withheld; bound, the hold
 * decides.
 */
import { describe, expect, test } from 'vitest';
import {
  type AutomationChatHoldForBrief,
  briefWithholds,
} from '../automation-chat-hold-for-brief.js';

describe('briefWithholds', () => {
  test('an absent binding withholds', () => {
    expect(briefWithholds({}, 'held-session', 'viewer-session')).toBe(true);
  });

  test('a bound hold decides, and a read that throws withholds', () => {
    const binding: AutomationChatHoldForBrief = {
      current: (target) => {
        if (target === 'broken') throw new Error('store unavailable');
        return target === 'held-session';
      },
    };
    expect(briefWithholds(binding, 'held-session', 'viewer')).toBe(true);
    expect(briefWithholds(binding, 'plain-session', 'viewer')).toBe(false);
    expect(briefWithholds(binding, 'broken', 'viewer')).toBe(true);
  });
});
