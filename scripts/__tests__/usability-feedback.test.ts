import { describe, expect, test, vi } from 'vitest';
import { museReviewResponse } from '../lib/muse-image-review.mjs';
import {
  capturedControls,
  interfaceTestsCheck,
  reviewScreens,
  summarizeGallery,
  summarizeJourneys,
  validateVisualReview,
} from '../usability-feedback.mjs';

const goodWalk = {
  routes: ['/'],
  failures: [],
  blockingFindings: [],
  expectedFailures: [],
};
describe("the interface tests' line names main's last full test run", () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  const run = (conclusion: string | null, updated_at: string) => ({
    conclusion,
    updated_at,
    head_sha: 'abcdef0123'.padEnd(40, '0'),
    html_url: 'https://example.test/run',
  });
  test('the newest run with a verdict counts, with its commit and age', () => {
    expect(
      interfaceTestsCheck(
        [
          run('failure', '2026-12-25T01:00:00Z'),
          run('success', '2026-12-25T09:30:00Z'),
          run('cancelled', '2026-12-25T11:00:00Z'),
        ],
        now,
      ),
    ).toMatchObject({
      status: 'PASS',
      detail:
        "Main's last finished full test run passed on abcdef0123, 2 hours ago: https://example.test/run",
    });
    expect(
      interfaceTestsCheck([run('failure', '2026-12-25T11:30:00Z')], now),
    ).toMatchObject({
      status: 'FAIL',
      detail: expect.stringContaining(
        'failed on abcdef0123, less than an hour',
      ),
    });
  });
  test.each([
    ['timed_out', 'failed (timed out)'],
    ['startup_failure', 'failed (could not start)'],
  ])('a newer %s run is a failure, not passed over', (conclusion, word) => {
    expect(
      interfaceTestsCheck(
        [
          run('success', '2026-12-25T09:30:00Z'),
          run(conclusion, '2026-12-25T11:00:00Z'),
        ],
        now,
      ),
    ).toMatchObject({
      status: 'FAIL',
      detail: expect.stringContaining(`${word} on abcdef0123, 1 hour ago`),
    });
  });
  test('an old run, no finished run and an unreadable list are never green', () => {
    const old = interfaceTestsCheck(
      [run('success', '2026-12-22T11:00:00Z')],
      now,
    );
    expect(old.status).toBe('NOT_VERIFIED');
    expect(old.detail).toContain('3 days ago');
    expect(old.detail).toContain('Older than a day, so it does not count.');
    expect(
      interfaceTestsCheck([run('cancelled', '2026-12-25T11:00:00Z')], now),
    ).toMatchObject({
      status: 'NOT_VERIFIED',
      detail: "None of main's latest full test runs finished.",
    });
    expect(interfaceTestsCheck(undefined, now)).toMatchObject({
      status: 'NOT_VERIFIED',
      detail: "Main's full test runs could not be read.",
    });
  });
});

describe('usability feedback coverage and reviewer failures', () => {
  test('control observations require the exact successful image and bounded data', () => {
    const controls = [{ label: 'Add Job', disabled: true }];
    const capture = {
      screens: [
        { file: 'schedule.png', ok: true, sha256: 'image-digest', controls },
      ],
    };
    expect(capturedControls(capture, 'schedule.png', 'image-digest')).toEqual(
      controls,
    );
    expect(
      capturedControls(capture, 'schedule.png', 'replacement-image'),
    ).toBeNull();
    expect(capturedControls(capture, 'other.png', 'image-digest')).toBeNull();
    expect(
      capturedControls(
        { screens: [{ ...capture.screens[0], ok: false }] },
        'schedule.png',
        'image-digest',
      ),
    ).toBeNull();
    expect(
      capturedControls(
        {
          screens: [
            {
              ...capture.screens[0],
              controls: [{ label: 'Add', disabled: 'false' }],
            },
          ],
        },
        'schedule.png',
        'image-digest',
      ),
    ).toBeNull();
  });

  test('the reviewer receives observed disabled states alongside the image', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({ reviewed: ['a'], findings: [] }),
              },
            ],
          },
        ],
      }),
    });
    const result = await reviewScreens(
      [
        {
          id: 'a',
          bytes: Buffer.from('png'),
          controls: [{ label: 'Add Job', disabled: true }],
        },
      ],
      { apiKey: 'test', model: 'test', fetchImpl },
    );
    expect(result.status).toBe('PASS');
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(JSON.stringify(body)).toContain('Captured control states:');
    expect(JSON.stringify(body)).toContain('disabled');
  });
  test('a green job with unexercised real chat stays NOT_VERIFIED', () => {
    const checks = summarizeJourneys(goodWalk, {
      results: [
        { id: 'chat', status: 'not-exercised', notes: ['Claude absent'] },
        { id: 'pair', status: 'passed', notes: [] },
      ],
    });
    expect(checks.map((c) => c.status)).toEqual([
      'PASS',
      'NOT_VERIFIED',
      'PASS',
    ]);
  });
  test('missing and empty receipts never pass', () => {
    expect(
      summarizeJourneys(null, { results: [] }).every(
        (c) => c.status === 'NOT_VERIFIED',
      ),
    ).toBe(true);
    expect(summarizeJourneys({ ...goodWalk, routes: [] }, null)[0].status).toBe(
      'NOT_VERIFIED',
    );
  });
  test('real failures and expected failures are not swallowed', () => {
    expect(
      summarizeJourneys({ ...goodWalk, failures: ['menu offscreen'] }, null)[0]
        .status,
    ).toBe('FAIL');
    expect(
      summarizeJourneys({ ...goodWalk, expectedFailures: ['plugin'] }, null)[0]
        .status,
    ).toBe('NOT_VERIFIED');
  });
  test('missing image, duplicate acknowledgement, and invented source are refused', () => {
    expect(() =>
      validateVisualReview({ reviewed: ['a'], findings: [] }, ['a', 'b']),
    ).toThrow();
    expect(() =>
      validateVisualReview({ reviewed: ['a', 'a'], findings: [] }, ['a', 'b']),
    ).toThrow();
    expect(() =>
      validateVisualReview(
        {
          reviewed: ['a'],
          findings: [
            {
              screen: 'invented',
              kind: 'defect',
              severity: 'high',
              confidence: 'visible',
              title: 'bad',
              evidence: 'bad',
            },
          ],
        },
        ['a'],
      ),
    ).toThrow();
  });
  test('gallery-only coverage rejects missing, duplicate, and failed captures', () => {
    const capture = {
      schemaVersion: 1,
      expected: 2,
      selection: ['one'],
      screens: [{ name: 'one', file: 'one.png', ok: true }],
    };
    expect(summarizeGallery(capture, ['one.png']).status).toBe('PASS');
    expect(summarizeGallery(capture, []).status).toBe('FAIL');
    expect(
      summarizeGallery(
        {
          ...capture,
          selection: null,
          screens: [
            { name: 'one', file: 'one.png', ok: true },
            { name: 'two', file: 'one.png', ok: true },
          ],
        },
        ['one.png', 'two.png'],
      ).status,
    ).toBe('FAIL');
    expect(
      summarizeGallery({ ...capture, selection: null }, ['one.png']).status,
    ).toBe('FAIL');
    expect(
      summarizeGallery(
        { ...capture, screens: [{ name: 'one', file: 'one.png', ok: false }] },
        ['one.png'],
      ).status,
    ).toBe('FAIL');
    expect(summarizeGallery(null, []).status).toBe('NOT_VERIFIED');
  });
  test('gallery coverage failure names unlisted and missing images (#3508)', () => {
    const result = summarizeGallery(
      {
        schemaVersion: 1,
        expected: 2,
        selection: null,
        screens: [
          { name: 'home', file: 'home.png', ok: true },
          { name: 'settings', file: 'settings.png', ok: true },
        ],
      },
      ['home.png', 'home.retired-effects-diagnostic.png'],
    );
    expect(result.status).toBe('FAIL');
    expect(result.detail).toContain(
      'unlisted images: home.retired-effects-diagnostic.png',
    );
    expect(result.detail).toContain('missing images: settings.png');
  });
  test('missing credentials never call a provider or imply review', async () => {
    const fetchImpl = vi.fn();
    expect((await reviewScreens([], { fetchImpl, model: 'test' })).status).toBe(
      'NOT_VERIFIED',
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  test('provider failure retains a coverage gap', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: { code: 'insufficient_quota' } }),
    });
    const result = await reviewScreens(
      [{ id: 'a', bytes: Buffer.from('png') }],
      { apiKey: 'test', model: 'test', fetchImpl },
    );
    expect(result.status).toBe('NOT_VERIFIED');
    expect(result.detail).toContain('429');
  });
  test('a later provider failure cannot erase an already observed defect', async () => {
    const finding = {
      screen: 'a',
      kind: 'defect',
      severity: 'high',
      confidence: 'visible',
      title: 'Clipped approval control',
      evidence: 'The approval action is outside the modal.',
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({
                    reviewed: ['a', 'b', 'c', 'd'],
                    findings: [finding],
                  }),
                },
              ],
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({}),
      });
    const result = await reviewScreens(
      ['a', 'b', 'c', 'd', 'e'].map((id) => ({
        id,
        bytes: Buffer.from('png'),
      })),
      { apiKey: 'test', model: 'test', fetchImpl },
    );
    expect(result.status).toBe('FAIL');
    expect(result.findings).toEqual([finding]);
    expect(result.reviewed).toEqual(['a', 'b', 'c', 'd']);
    expect(result.detail).toContain('batch 2 incomplete');
  });
  test('visible issue is actionable while valid empty review passes', async () => {
    for (const findings of [
      [],
      [
        {
          screen: 'a',
          kind: 'defect',
          severity: 'high',
          confidence: 'visible',
          title: 'Clipped menu',
          evidence: 'Close control is above the viewport',
        },
      ],
    ]) {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({ reviewed: ['a'], findings }),
                },
              ],
            },
          ],
        }),
      });
      const result = await reviewScreens(
        [{ id: 'a', bytes: Buffer.from('png') }],
        { apiKey: 'test', model: 'test', fetchImpl },
      );
      expect(result.status).toBe(findings.length ? 'FAIL' : 'PASS');
      expect(result.reviewed).toEqual(['a']);
    }
  });
});

test('local Muse requires a completed terminal receipt and does not accept partial text', () => {
  expect(() =>
    museReviewResponse(
      JSON.stringify({
        payload_type: 'run.output.delta',
        payload: { text: '{}' },
      }),
    ),
  ).toThrow('did not complete');
  expect(() =>
    museReviewResponse(
      JSON.stringify({
        payload_type: 'run.terminal.failed',
        payload: { text: '{}' },
      }),
    ),
  ).toThrow('did not complete');
  const result = museReviewResponse(
    JSON.stringify({
      id: 'receipt',
      payload_type: 'run.terminal.completed',
      payload: { text: '{"reviewed":[],"findings":[]}' },
    }),
  );
  expect(result.status).toBe('completed');
  expect(result.output[0].content[0].text).toContain('reviewed');
});
