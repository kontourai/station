import { describe, expect, test, vi } from 'vitest';
import {
  exceptionOutcome,
  exceptionOutcomeWords,
  flowNames,
  gateStandingWords,
  runStatusWords,
  runSubject,
  runTime,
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
    expect(
      gateStandingWords(gate({ limit_exceeded: true, attempt: 3 }), true),
    ).toBe('Exception accepted · failed 3 times before');
    // Checked again, Flow calls it a pass. It was let past, not passed.
    expect(gateStandingWords(gate({ status: 'pass' }), true)).toBe(
      'Exception accepted',
    );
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

  test('leaves out the year of this year, and the date of today', () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 12, 18, 0) });
    try {
      const at = (...date: [number, number, number]) =>
        runTime(new Date(...date, 9, 5).toISOString());
      expect(at(2026, 5, 12)).not.toMatch(/Jun|2026/);
      expect(at(2026, 5, 11)).toMatch(/Jun 11/);
      expect(at(2026, 5, 11)).not.toMatch(/2026/);
      expect(at(2025, 5, 11)).toMatch(/2025/);
      expect(runTime(null)).toBe('unknown');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('what came of an accepted exception', () => {
  const names = flowNames('release-checks', undefined);
  const said = (
    status: string,
    step: string | null,
    {
      moved = ['tests-gate'],
      missing = [] as string[],
      by = 'the owner',
      daysAgo = 0,
    } = {},
  ) => {
    const outcome = exceptionOutcome({
      run: { status },
      current_step: step,
      exceptions: [
        {
          gate_id: 'tests-gate',
          authority: by,
          accepted_at: new Date(
            Date.now() - daysAgo * 86_400_000,
          ).toISOString(),
        },
      ],
      transitions: moved.map((gate_id) => ({ gate_id })),
      gates: [{ id: 'next-gate', step_id: 'publish', missing }],
    } as never);
    return outcome && exceptionOutcomeWords(outcome, names);
  };

  test('says that the run goes on, and with what', () => {
    expect(said('active', 'publish')).toBe(
      'An exception was accepted. The run goes on with “Publish”.',
    );
  });

  test('says when something else is missing', () => {
    expect(said('active', 'publish', { missing: ['approval'] })).toBe(
      'An exception was accepted. The run goes on with “Publish”, which still needs what is listed below.',
    );
  });

  test('says when it is finished, or still being checked', () => {
    expect(said('completed', null)).toBe(
      'An exception was accepted, and the run is finished.',
    );
    expect(said('accepted_by_exception', 'tests')).toBe(
      'An exception was accepted. Station is checking the run.',
    );
  });

  test('promises no check for an old exception, or another tool’s', () => {
    expect(said('accepted_by_exception', 'tests', { daysAgo: 2 })).toBe(
      'An exception was accepted. The run goes on the next time it is checked.',
    );
    expect(said('accepted_by_exception', 'tests', { by: 'release-bot' })).toBe(
      'An exception was accepted. The run goes on the next time it is checked.',
    );
  });

  test('says nothing once the run has moved on, or stopped again', () => {
    expect(said('active', 'publish', { moved: ['tests-gate', 'other'] })).toBe(
      null,
    );
    expect(said('blocked', 'publish')).toBe(null);
    expect(said('active', 'publish', { moved: [] })).toBe(null);
  });
});
