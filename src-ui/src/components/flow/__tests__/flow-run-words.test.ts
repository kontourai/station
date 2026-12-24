import { describe, expect, test } from 'vitest';
import {
  flowNames,
  gateStandingWords,
  runStatusWords,
  runSubject,
} from '../flow-run-words';

const gate = (overrides: object) =>
  ({ status: 'block', ...overrides }) as Parameters<
    typeof gateStandingWords
  >[0];

describe('the words of a Flow run', () => {
  test('says how often a stopped check failed, never "3 of 2"', () => {
    const words = gateStandingWords(
      gate({ limit_exceeded: true, attempt: 3, max_attempts: 2 }),
    );
    expect(words).toBe('Failed 3 times');
    expect(gateStandingWords(gate({ status: 'pass' }))).toBe('Passed');
    expect(gateStandingWords(gate({ status: 'wait' }))).toBe('Not checked yet');
  });

  test('reads a status it does not know as words, not as a code', () => {
    expect(runStatusWords('accepted_by_exception')).toBe('Exception accepted');
    expect(runStatusWords('waiting_on_host')).toBe('Waiting on host');
    expect(runStatusWords('constructor')).toBe('Constructor');
    expect(runStatusWords(null)).toBe('Unknown');
  });

  test('prefers the definition’s own names and reads its ids otherwise', () => {
    const own = flowNames('release-checks', [
      {
        id: 'release-checks',
        path: '',
        valid: true,
        title: 'Before we publish',
        steps: [{ id: 'implement', label: 'Change and tests' }],
      },
    ]);
    expect([own.title, own.step('implement'), own.step('last-look')]).toEqual([
      'Before we publish',
      'Change and tests',
      'Last look',
    ]);
    expect(flowNames('release-checks', undefined).title).toBe('Release checks');
  });

  test('shows a chosen name, and never an id that Flow made up', () => {
    const run = { run_id: 'run.1', definition_id: 'small-change' };
    expect(runSubject({ ...run, subject: 'run.1' })).toBeUndefined();
    expect(runSubject({ ...run, subject: 'invoice-export' })).toBe(
      'invoice-export',
    );
    // Started under a name of its own: Flow writes it as the subject too.
    expect(
      runSubject({
        ...run,
        run_id: 'invoice-export',
        subject: 'invoice-export',
      }),
    ).toBe('invoice-export');
    expect(
      runSubject({
        run_id: 'x',
        definition_id: 'station-delivery',
        subject: 'secret',
      }),
    ).toBeUndefined();
  });
});
