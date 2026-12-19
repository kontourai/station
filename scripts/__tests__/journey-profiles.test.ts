import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import { echoTimes, keyFrames } from '../../tests/helpers/composer-echo';
import { summarizeLayoutShifts } from '../../tests/helpers/layout-shift-summary';
import {
  main,
  summarizeJourneyProfiles,
  validateJourneyProfile,
} from '../run-journey-profiles.mjs';

const profile = {
  id: 'home-history',
  sourceRevision: 'sha',
  outcome: 'passed',
  traceMode: 'retain-on-failure',
  playwrightVersion: '1.58.2',
  cpuSamples: 10,
  elapsedMs: 20,
  counters: { commits: 2, storageReads: 1, storageWrites: 0 },
  metricsMs: {
    ScriptDuration: 5,
    LayoutDuration: 1,
    TaskDuration: 8,
    RecalcStyleDuration: 1,
  },
  sampledAllocationBytes: 100,
};
test('refuses empty or unregistered spec selections before running a capture', async () => {
  for (const args of [
    ['--spec='],
    ['--spec=tests/missing.spec.ts'],
    ['--group='],
    ['--group=missing'],
    ['--group=home-history', '--spec=tests/mobile-chat-composer.spec.ts'],
    ['--trace=off'],
    ['--ui-only', '--trace='],
    ['--ui-only', '--trace=missing'],
    ['--ui-only', '--trace=on', '--trace=off'],
    ['--ui-only', '--trace=off', '--trace=off'],
  ])
    await expect(main(args)).rejects.toThrow('Usage:');
});
test('rejects missing work, invalid counters and mismatched identity', () => {
  expect(validateJourneyProfile(profile, 'home-history', 'sha')).toEqual([]);
  for (const changed of [
    { outcome: 'failed' },
    { cpuSamples: 0 },
    { counters: { commits: 0 } },
    { sourceRevision: 'other' },
    { sampledAllocationBytes: NaN },
    { traceMode: undefined },
    { traceMode: 'off' },
    { traceMode: 'missing' },
    { playwrightVersion: undefined },
    { playwrightVersion: '' },
  ])
    expect(
      validateJourneyProfile({ ...profile, ...changed }, 'home-history', 'sha')
        .length,
    ).toBeGreaterThan(0);
});
test('reports per-journey medians without converting timing into a verdict', () => {
  expect(
    summarizeJourneyProfiles([
      profile,
      { ...profile, elapsedMs: 100 },
      { ...profile, elapsedMs: 30 },
    ])['home-history'],
  ).toMatchObject({ samples: 3, elapsedMedianMs: 30, commitsMedian: 2 });
  expect(() =>
    summarizeJourneyProfiles([profile, { ...profile, traceMode: 'off' }]),
  ).toThrow('mixed tracing modes');
  expect(
    validateJourneyProfile(
      { ...profile, traceMode: 'off' },
      'home-history',
      'sha',
      undefined,
      { traceMode: 'off' },
    ),
  ).toEqual([]);
});

test('a clean profile run rejects a dirty per-journey receipt', () => {
  expect(
    validateJourneyProfile(
      { ...profile, dirty: true },
      'home-history',
      'sha',
      false,
    ),
  ).toContain('workspace changed during profiling');
});

test('UI-only captures require production assets and actual browser provenance', () => {
  const captured = {
    ...profile,
    buildMode: 'production',
    buildProvenanceSha256: 'build-digest',
    viewport: { width: 390, height: 844 },
    device: { userAgent: 'Chromium', devicePixelRatio: 1 },
    hostObservation: {
      scope: 'runner-host',
      sampleIntervalMs: 1000,
      logicalCpus: 4,
      totalMemoryBytes: 1024,
      samples: [
        {
          offsetMs: 0,
          cpuBusyPercent: null,
          freeMemoryBytes: 512,
          loadAverage: null,
        },
        {
          offsetMs: 200,
          cpuBusyPercent: 75,
          freeMemoryBytes: 500,
          loadAverage: null,
        },
      ],
    },
    inputTiming: {
      supported: true,
      scope: 'final-document',
      durationThresholdMs: 16,
      observedEventCount: 0,
      observedInteractionCount: 0,
      worstObservedInteractionMs: null,
      events: [],
    },
    responsiveness: {
      scope: 'final-document',
      phaseStartMs: 0,
      phaseEndMs: 200,
      longTaskCount: 2,
      longestTaskMs: 90,
      blockingOver50Ms: 60,
      longTasks: [
        { startTime: 10, duration: 70 },
        { startTime: 100, duration: 90 },
      ],
    },
    layoutStability: summarizeLayoutShifts(true, [
      { startTime: 150, value: 0.1, hadRecentInput: true, sources: [] },
      { startTime: 170, value: 0.05, hadRecentInput: false, sources: [] },
    ]),
  };
  expect(
    validateJourneyProfile(captured, 'home-history', 'sha', undefined, {
      uiOnly: true,
      buildProvenanceSha256: 'build-digest',
    }),
  ).toEqual([]);
  const validateResponsiveness = (responsiveness: object) =>
    validateJourneyProfile(
      { ...captured, responsiveness },
      'home-history',
      'sha',
      undefined,
      { uiOnly: true, buildProvenanceSha256: 'build-digest' },
    );
  const boundary = {
    ...captured.responsiveness,
    longTaskCount: 1,
    longestTaskMs: 49,
    blockingOver50Ms: 0,
    longTasks: [{ startTime: 146.20000000298023, duration: 49 }],
  };
  for (const { duration, blocking } of [
    { duration: 49, blocking: 0 },
    { duration: 50, blocking: 0 },
    { duration: 51, blocking: 1 },
  ])
    expect(
      validateResponsiveness({
        ...boundary,
        longestTaskMs: duration,
        blockingOver50Ms: blocking,
        longTasks: [{ startTime: 10, duration }],
      }),
    ).toEqual([]);
  expect(
    validateResponsiveness({
      ...boundary,
      phaseStartMs: 146.20000000298023,
      phaseEndMs: 195.20000000298023,
    }),
  ).toEqual([]);
  expect(
    validateResponsiveness({
      ...boundary,
      longTaskCount: 0,
      longestTaskMs: 0,
      longTasks: [],
    }),
  ).toEqual([]);
  expect(
    summarizeJourneyProfiles([
      { ...captured, responsiveness: boundary },
      captured,
      { ...captured, responsiveness: boundary },
    ])['home-history'],
  ).toMatchObject({
    longTaskCountMedian: 1,
    longestTaskMedianMs: 49,
    blockingOver50MedianMs: 0,
  });
  for (const duration of [48, 48.999, 49.5, 50.5, -1, NaN, Infinity, -Infinity])
    expect(
      validateResponsiveness({
        ...boundary,
        longestTaskMs: Math.max(0, duration),
        blockingOver50Ms: Math.max(0, duration - 50),
        longTasks: [{ startTime: 10, duration }],
      }),
    ).toContain('missing/invalid responsiveness observation');
  for (const changed of [
    { longTaskCount: 0 },
    { longestTaskMs: 50 },
    { blockingOver50Ms: 1 },
    { phaseStartMs: 147 },
    { phaseEndMs: 195 },
    { longTasks: [null] },
    { longTasks: [{ startTime: 10 }] },
    { longTasks: [{ startTime: 10, duration: '49' }] },
  ])
    expect(validateResponsiveness({ ...boundary, ...changed })).toContain(
      'missing/invalid responsiveness observation',
    );
  for (const changed of [
    { buildMode: 'development' },
    { buildProvenanceSha256: undefined },
    { buildProvenanceSha256: 'another-build' },
    { viewport: null },
    { device: null },
    { hostObservation: null },
    { hostObservation: { ...captured.hostObservation, logicalCpus: 0 } },
    { hostObservation: { ...captured.hostObservation, samples: [] } },
    { hostObservation: { ...captured.hostObservation, samples: [null, null] } },
    {
      hostObservation: {
        ...captured.hostObservation,
        samples: captured.hostObservation.samples.map((entry) => ({
          ...entry,
          offsetMs: 0,
        })),
      },
    },
    {
      hostObservation: {
        ...captured.hostObservation,
        totalMemoryBytes: Infinity,
      },
    },
    {
      hostObservation: {
        ...captured.hostObservation,
        samples: captured.hostObservation.samples.map((entry) => ({
          ...entry,
          cpuBusyPercent: 101,
        })),
      },
    },
    { inputTiming: null },
    {
      inputTiming: {
        ...captured.inputTiming,
        worstObservedInteractionMs: 0,
      },
    },
    { responsiveness: null },
    { responsiveness: { ...captured.responsiveness, phaseStartMs: 11 } },
    { responsiveness: { ...captured.responsiveness, phaseEndMs: 180 } },
    {
      responsiveness: {
        ...captured.responsiveness,
        longTasks: [],
        longTaskCount: 1,
        longestTaskMs: 0,
        blockingOver50Ms: 0,
      },
    },
  ])
    expect(
      validateJourneyProfile(
        { ...captured, ...changed },
        'home-history',
        'sha',
        undefined,
        { uiOnly: true, buildProvenanceSha256: 'build-digest' },
      ).length,
    ).toBeGreaterThan(0);
  expect(
    validateJourneyProfile(captured, 'home-history', 'sha', undefined, {
      uiOnly: true,
    }),
  ).toContain('missing/mismatched production build provenance');
  const event = {
    name: 'keydown',
    startTime: 10,
    duration: 16,
    processingStart: 11,
    processingEnd: 27,
    interactionId: 7,
  };
  const observed = {
    ...captured.inputTiming,
    observedEventCount: 1,
    observedInteractionCount: 1,
    worstObservedInteractionMs: 16,
    events: [event],
  };
  const validateInput = (inputTiming: object) =>
    validateJourneyProfile(
      { ...captured, inputTiming },
      'home-history',
      'sha',
      undefined,
      { uiOnly: true, buildProvenanceSha256: 'build-digest' },
    );
  expect(validateInput(observed)).toEqual([]);
  expect(validateInput({ ...captured.inputTiming, supported: false })).toEqual(
    [],
  );
  expect(
    validateInput({
      ...observed,
      observedEventCount: 2,
      worstObservedInteractionMs: 24,
      events: [event, { ...event, name: 'keyup', duration: 24 }],
    }),
  ).toEqual([]);
  for (const inputTiming of [
    { ...observed, supported: false },
    { ...observed, observedEventCount: 0 },
    { ...observed, observedInteractionCount: 2 },
    { ...observed, worstObservedInteractionMs: 32 },
    { ...observed, events: [{ ...event, interactionId: 0 }] },
    {
      ...observed,
      worstObservedInteractionMs: 8,
      events: [{ ...event, duration: 8 }],
    },
    { ...observed, events: [{ ...event, startTime: -1 }] },
    { ...observed, events: [{ ...event, processingStart: 9 }] },
    { ...observed, events: [{ ...event, processingEnd: 201 }] },
    { ...observed, events: [{ ...event, processingEnd: 9 }] },
    { ...observed, events: [{ ...event, processingEnd: NaN }] },
  ])
    expect(validateInput(inputTiming)).toContain(
      'missing/invalid input timing observation',
    );
});

test('five-stream profiles require a complete replay and one pixel observation per key', () => {
  const id = 'five-stream-typing';
  const composerEchoMs = Array.from({ length: 60 }, (_, i) => 60 - i);
  const workload = { streams: 5, probes: 60, rounds: 240 };
  const capture = {
    ...profile,
    id,
    workload,
    composerEchoMs,
    elapsedMs: 16000,
  };
  expect(validateJourneyProfile(capture, id, 'sha')).toEqual([]);
  for (const change of [
    { workload: { ...workload, streams: 4 } },
    { workload: { ...workload, rounds: 239 } },
    { composerEchoMs: undefined },
    { composerEchoMs: composerEchoMs.slice(1) },
    ...[NaN, -1, 2000].map((ms) => ({
      composerEchoMs: [ms, ...composerEchoMs.slice(1)],
    })),
  ])
    expect(
      validateJourneyProfile({ ...capture, ...change }, id, 'sha'),
    ).toContain('incomplete five-stream typing observation');
  expect(
    summarizeJourneyProfiles([
      capture,
      { ...capture, composerEchoMs: composerEchoMs.map((ms) => ms * 2) },
      { ...capture, composerEchoMs: composerEchoMs.map((ms) => ms * 3) },
    ])[id],
  ).toMatchObject({
    samples: 3,
    echoP50MedianMs: 60,
    echoP95MedianMs: 114,
    worstEchoMs: 180,
  });
});

test('composer echo ignores the caret and other panes and never credits a later key', () => {
  const box = { x: 4, y: 2, width: 12, height: 5 };
  const frame = (time: number, columns: number[]) => {
    const image = new PNG({ width: 20, height: 10 });
    image.data.fill(255);
    for (const x of columns) image.data[(3 * image.width + x) * 4] = 0;
    return { time, data: PNG.sync.write(image).toString('base64') };
  };
  const frames = [
    frame(0, []),
    frame(15, [0, 1, 2, 4, 5]),
    frame(25, [5, 6, 7]),
    frame(65, [5, 6, 7, 8, 9, 10]),
  ];
  const windows = [frames.slice(0, 3), frames.slice(2)];
  expect(echoTimes([10, 50], windows, box)).toEqual([15, 15]);
  expect(() => echoTimes([10, 50], [frames], box)).toThrow('Missing capture');
  expect(() => echoTimes([10, 20], windows, box)).toThrow(
    'No distinct composer echo for key 1',
  );
  expect(() => echoTimes([10], [frames.slice(1)], box)).toThrow(
    'Missing frame',
  );
  expect(() => echoTimes([10], [frames], { ...box, x: 15 })).toThrow(
    'outside frame',
  );
  expect(() => echoTimes([10], [frames.reverse()], box)).toThrow('frame order');
});

test('queued pre-key frames do not consume the six post-key frames', () => {
  const frames = Array.from({ length: 20 }, (_, time) => ({ time, data: '' }));
  expect(keyFrames(frames, 10)).toEqual(frames.slice(9, 16));
  expect(() => keyFrames(frames, 0)).toThrow('Missing frame');
  expect(() => keyFrames(frames, 20)).toThrow('Missing frame');
});

test('UI-only captures require a layout stability record consistent with its shifts', () => {
  const stability = summarizeLayoutShifts(true, [
    { startTime: 20, value: 0.1, hadRecentInput: true, sources: [] },
    { startTime: 150, value: 0.05, hadRecentInput: false, sources: [] },
  ]);
  const captured = {
    ...profile,
    buildMode: 'production',
    buildProvenanceSha256: 'build-digest',
    viewport: { width: 1440, height: 900 },
    device: { userAgent: 'Chromium', devicePixelRatio: 1 },
    hostObservation: {
      scope: 'runner-host',
      sampleIntervalMs: 1000,
      logicalCpus: 4,
      totalMemoryBytes: 1024,
      samples: [
        {
          offsetMs: 0,
          cpuBusyPercent: null,
          freeMemoryBytes: 512,
          loadAverage: null,
        },
        {
          offsetMs: 200,
          cpuBusyPercent: 10,
          freeMemoryBytes: 500,
          loadAverage: null,
        },
      ],
    },
    inputTiming: {
      supported: true,
      scope: 'final-document',
      durationThresholdMs: 16,
      observedEventCount: 0,
      observedInteractionCount: 0,
      worstObservedInteractionMs: null,
      events: [],
    },
    responsiveness: {
      scope: 'final-document',
      phaseStartMs: 0,
      phaseEndMs: 200,
      longTaskCount: 0,
      longestTaskMs: 0,
      blockingOver50Ms: 0,
      longTasks: [],
    },
    layoutStability: stability,
  };
  const validate = (layoutStability: object | null) =>
    validateJourneyProfile(
      { ...captured, layoutStability },
      'home-history',
      'sha',
      undefined,
      { uiOnly: true, buildProvenanceSha256: 'build-digest' },
    );
  expect(validate(stability)).toEqual([]);
  for (const changed of [
    null,
    { ...stability, scope: 'page' },
    { ...stability, cumulativeShift: 0.05 },
    { ...stability, unexpectedCumulativeShift: 0.15 },
    { ...stability, unexpectedShiftCount: 2 },
    { ...stability, largestUnexpectedSessionWindow: 0.2 },
    { ...stability, supported: false },
    {
      ...stability,
      shifts: [{ ...stability.shifts[0], startTime: 250 }, stability.shifts[1]],
    },
  ])
    expect(validate(changed)).toContain(
      'missing/invalid layout stability observation',
    );
});

test('layout shift summaries keep input-adjacent shifts and window the rest like CLS', () => {
  const shift = (startTime: number, value: number, hadRecentInput = false) => ({
    startTime,
    value,
    hadRecentInput,
    sources: [
      { node: 'div.row', previous: [0, 0, 1, 1], current: [0, 4, 1, 1] },
    ],
  });
  const summary = summarizeLayoutShifts(true, [
    shift(0, 0.3, true),
    shift(100, 0.1),
    shift(900, 0.1),
    // A gap over 1 s starts a new window.
    shift(2500, 0.15),
  ]);
  expect(summary).toMatchObject({
    shiftCount: 4,
    unexpectedShiftCount: 3,
    largestUnexpectedSessionWindow: 0.2,
    topSources: [{ node: 'div.row' }],
  });
  expect(summary.cumulativeShift).toBeCloseTo(0.65);
  expect(summary.unexpectedCumulativeShift).toBeCloseTo(0.35);
  // Windows are capped at 5 s even without a 1 s gap.
  const long = summarizeLayoutShifts(
    true,
    Array.from({ length: 12 }, (_, index) => shift(index * 900, 0.1)),
  );
  expect(long.largestUnexpectedSessionWindow).toBeCloseTo(0.6);
});

test('route navigation profiles require every hop and summarize per-hop arrival', () => {
  const hop = (name: string, pass: number, pressToArrivalMs: number) => ({
    name,
    pass,
    pressToArrivalMs,
    placeholderFrames: pass === 1 ? 3 : 0,
    layoutShift: 0,
  });
  const hops = [1, 2].flatMap((pass) =>
    ['Automations', 'Customize', 'Settings', 'Home'].map((name) =>
      hop(name, pass, pass === 1 ? 300 : 12),
    ),
  );
  hops.push(hop('Back to Settings', 2, 20));
  const capture = {
    ...profile,
    id: 'route-navigation',
    observations: {
      hopCount: 9,
      placeholderFrames: 12,
      pressToArrivalMs: 1300,
      hops,
    },
  };
  expect(validateJourneyProfile(capture, 'route-navigation', 'sha')).toEqual(
    [],
  );
  for (const observations of [
    undefined,
    { ...capture.observations, hopCount: 8, hops: hops.slice(1) },
    {
      ...capture.observations,
      hops: [{ ...hops[0], pressToArrivalMs: null }, ...hops.slice(1)],
    },
  ])
    expect(
      validateJourneyProfile(
        { ...capture, observations },
        'route-navigation',
        'sha',
      ),
    ).toContain('incomplete route navigation observation');
  const summary = summarizeJourneyProfiles([
    capture,
    {
      ...capture,
      observations: { ...capture.observations, placeholderFrames: 0 },
    },
    capture,
  ])['route-navigation'];
  expect(summary).toMatchObject({
    navigationPlaceholderFramesMedian: 12,
    navigationArrivalTotalMedianMs: 1300,
    navigationHopArrivalMedianMs: {
      '1:Automations': 300,
      '2:Home': 12,
      '2:Back to Settings': 20,
    },
  });
});
