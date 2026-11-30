import { describe, expect, test } from 'vitest';
import {
  isOlderHostSequence,
  sameTurnIdentity,
  summaryActiveIdentity,
  summaryTerminalIdentity,
} from '../orchestration.js';

/**
 * The summary's turn identity is additive and optional: an older host sends
 * none, and a client then orders by time. The helpers read exactly what a
 * summary carries and invent nothing.
 */
describe('summaryTerminalIdentity', () => {
  test('is the terminal fact’s turn, with its invocation only when it has one', () => {
    expect(
      summaryTerminalIdentity({
        lastTurnTerminalTurnId: 't2',
        lastTurnTerminalInvocationId: 'inv-2',
      }),
    ).toEqual({ turnId: 't2', invocationId: 'inv-2' });
    expect(summaryTerminalIdentity({ lastTurnTerminalTurnId: 't2' })).toEqual({
      turnId: 't2',
    });
  });

  test('is absent on a host that sends none, and an invocation alone names nothing', () => {
    expect(summaryTerminalIdentity({})).toBeUndefined();
    expect(
      summaryTerminalIdentity({ lastTurnTerminalInvocationId: 'inv-1' }),
    ).toBeUndefined();
  });
});

describe('summaryActiveIdentity', () => {
  test('is the running turn, and absent when the summary names none', () => {
    expect(
      summaryActiveIdentity({
        activeTurnId: 't3',
        activeInvocationId: 'inv-3',
      }),
    ).toEqual({ turnId: 't3', invocationId: 'inv-3' });
    expect(summaryActiveIdentity({})).toBeUndefined();
  });
});

describe('sameTurnIdentity', () => {
  test('differs by turn id, or by invocation when both state one', () => {
    expect(sameTurnIdentity({ turnId: 't1' }, { turnId: 't2' })).toBe(false);
    expect(
      sameTurnIdentity(
        { turnId: 't1', invocationId: 'a' },
        { turnId: 't1', invocationId: 'b' },
      ),
    ).toBe(false);
    expect(
      sameTurnIdentity(
        { turnId: 't1', invocationId: 'a' },
        { turnId: 't1', invocationId: 'a' },
      ),
    ).toBe(true);
  });

  test('a side with no invocation names the invocation it steers', () => {
    expect(
      sameTurnIdentity({ turnId: 't1' }, { turnId: 't1', invocationId: 'a' }),
    ).toBe(true);
  });
});

describe('isOlderHostSequence', () => {
  test('a lower host sequence is older, an equal or higher one is not', () => {
    expect(isOlderHostSequence(4, 9)).toBe(true);
    expect(isOlderHostSequence(9, 9)).toBe(false);
    expect(isOlderHostSequence(12, 9)).toBe(false);
  });

  test('with no sequence on either side nothing is older, so the client falls back', () => {
    expect(isOlderHostSequence(undefined, 9)).toBe(false);
    expect(isOlderHostSequence(4, undefined)).toBe(false);
    expect(isOlderHostSequence(undefined, undefined)).toBe(false);
  });
});
