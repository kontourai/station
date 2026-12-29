import { describe, expect, test } from 'vitest';
import {
  TOOL_CALL_OUTCOME_WORDS,
  toolCallOutcomes,
  toolCallOutcomeText,
} from '../components/chat/tool-call-labels';

/**
 * One tool outcome is one phrase and one tone, whichever row, batch or
 * footer reads it. These pin the single derivation (CO-H, CO-K).
 */
describe('toolCallOutcomes', () => {
  const words = (part: Parameters<typeof toolCallOutcomes>[0]) =>
    toolCallOutcomes(part).map((outcome) => outcome.word);

  test('an error is Failed in the negative tone, and says nothing else', () => {
    expect(toolCallOutcomes({ error: 'boom' })).toEqual([
      { word: 'Failed', tone: 'negative' },
    ]);
    expect(words({ state: 'error' })).toEqual(['Failed']);
  });

  test('a call the session ended with open and a call that never ended read the same phrase, once', () => {
    // The engine said the session ended with the call open.
    expect(words({ state: 'unresolved' })).toEqual([
      TOOL_CALL_OUTCOME_WORDS.noResult,
    ]);
    // Station only noticed a start with no end.
    expect(words({ state: 'call' })).toEqual([
      TOOL_CALL_OUTCOME_WORDS.noResult,
    ]);
    expect(TOOL_CALL_OUTCOME_WORDS.noResult).toBe('No result recorded');
    // …and it is neutral: it is not known to have gone wrong.
    expect(toolCallOutcomes({ state: 'unresolved' })[0]?.tone).toBe('neutral');
  });

  test('denials keep their own phrase and tone, and replace Failed', () => {
    expect(
      toolCallOutcomes({ approvalStatus: 'user-denied', error: 'denied' }),
    ).toEqual([{ word: 'User denied', tone: 'negative' }]);
    expect(
      toolCallOutcomes({ approvalStatus: 'policy-denied', error: 'blocked' }),
    ).toEqual([{ word: 'Blocked by Station', tone: 'caution' }]);
  });

  test('a cancelled call is Canceled and neutral unless it also failed', () => {
    expect(toolCallOutcomes({ cancelled: true })).toEqual([
      { word: 'Canceled', tone: 'neutral' },
    ]);
    expect(words({ cancelled: true, error: 'x' })).toEqual(['Failed']);
  });

  test('a finished, running or proposed call has no flag, and truncation is its own caution', () => {
    expect(toolCallOutcomes({ state: 'completed', result: 'ok' })).toEqual([]);
    expect(toolCallOutcomes({ state: 'running' })).toEqual([]);
    expect(toolCallOutcomes({ needsApproval: true })).toEqual([]);
    expect(
      toolCallOutcomes({
        state: 'completed',
        result: 'ok',
        outputTruncated: true,
      }),
    ).toEqual([{ word: 'Output truncated', tone: 'caution' }]);
  });

  test('says what became of a request, and by whom where that is known', () => {
    const read = (part: Parameters<typeof toolCallOutcomes>[0]) =>
      toolCallOutcomes(part).map(toolCallOutcomeText);
    const ran = { state: 'completed', result: 'ok' };
    expect(read({ ...ran, approvalStatus: 'user-approved' })).toEqual([
      'Allowed',
    ]);
    expect(
      read({
        ...ran,
        approvalStatus: 'user-approved',
        approvalDecidedBy: 'Ada',
      }),
    ).toEqual(['Allowed by Ada']);
    expect(
      read({ approvalStatus: 'user-denied', approvalDecidedBy: 'Ada' }),
    ).toEqual(['Denied by Ada']);
    // Allowed, and the call then failed: both are true.
    expect(read({ error: 'boom', approvalStatus: 'user-approved' })).toEqual([
      'Failed',
      'Allowed',
    ]);
    // Nobody stopped it: it ran out.
    expect(read({ cancelled: true, approvalStatus: 'expired' })).toEqual([
      'Expired',
    ]);
    // What was allowed by a standing rule was nobody's decision here.
    expect(read({ ...ran, approvalStatus: 'auto-approved' })).toEqual([]);
  });

  test('no outcome is worded two ways', () => {
    const all = Object.values(TOOL_CALL_OUTCOME_WORDS);
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((word) => /^No result/.test(word))).toHaveLength(1);
  });
});
