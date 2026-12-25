import { describe, expect, test } from 'vitest';
import { getProductE2EExecutionPhases } from '../../tests/e2e-manifest.mjs';
import {
  evaluateJourney,
  journeyContract,
  publicReport,
} from '../ui-journeys.mjs';

const contract = journeyContract('product');
const passed = contract.requiredObservations.map(
  ({ path, title }: { path: string; title: string }) => ({
    file: path,
    title,
    browser: 'webkit',
    expectedStatus: 'passed',
    results: ['passed'],
  }),
);
const source = {
  head: 'a'.repeat(40),
  clean: true,
  trackedDiffSha256: 'digest',
};
const identity = {
  before: source,
  after: source,
  expected: source.head,
  requireClean: true,
};
const evaluate = (observations: typeof passed, status = 'passed') =>
  evaluateJourney('product', 'webkit', { observations, status }, identity)
    .status;

describe('weekly UI journeys', () => {
  test('all preview writers run together with exclusive use of Station', () => {
    expect(
      getProductE2EExecutionPhases(
        contract.journeys.map(({ path }: { path: string }) => path),
      ),
    ).toEqual([
      {
        name: 'shared-instance-exclusive',
        workers: 1,
        specs: expect.arrayContaining([
          'tests/mobile-surface-sweep.spec.ts',
          'tests/settings.spec.ts',
          'tests/device-pairing-mobile.spec.ts',
        ]),
      },
    ]);
  });

  test('requires both settings configurations and each browser outcome exactly once', () => {
    expect(passed.map((test) => test.title)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('desktop sign-in'),
        expect.stringContaining('phone text size choices'),
        expect.stringContaining('combined previews'),
      ]),
    );
    expect(evaluate(passed)).toBe('PASS');
    expect(evaluate(passed.slice(1))).toBe('NOT_VERIFIED');
    expect(evaluate([...passed, passed[0]])).toBe('NOT_VERIFIED');
    expect(
      evaluate(passed.map((test) => ({ ...test, browser: 'chromium' }))),
    ).toBe('NOT_VERIFIED');
    expect(
      evaluate([{ ...passed[0], results: ['skipped'] }, ...passed.slice(1)]),
    ).toBe('FAIL');
    expect(evaluate(passed, 'failed')).toBe('FAIL');
  });

  test.each(['smoke-live', 'extended'])(
    'requires streamed chat and dictation evidence from %s',
    (suite) => {
      expect(
        evaluateJourney(
          suite,
          'webkit',
          { status: 'passed', observations: [] },
          identity,
        ).missingFiles.length,
      ).toBeGreaterThan(0);
    },
  );
});

it('keeps a report that does not say which private test is red', () => {
  const test = (file: string, title: string, status: string) => ({
    file: `tests/${file}.spec.ts`,
    title,
    results: [status],
  });
  const red = test('paired-device-chat', 'a stranger reads along', 'failed');
  const report = publicReport({
    status: 'FAIL',
    incomplete: [red],
    wrongBrowser: [],
    observations: [
      red,
      test('paired-device-chat', 'a device sends', 'passed'),
      test('settings', 'text size stays', 'failed'),
    ],
  });
  expect(JSON.stringify(report)).not.toContain('stranger');
  expect(
    report.observations.map(({ title }: { title: string }) => title),
  ).toEqual(['details with the owner', 'a device sends', 'text size stays']);
  expect(report.status).toBe('FAIL');
});
