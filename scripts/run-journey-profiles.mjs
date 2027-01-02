#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { isolatedRunnerEnv } from './lib/e2e-host-engines.mjs';
import { holdHeavyCheckSlotForProcess } from './lib/heavy-check-slots.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { startFixtureUi } from './lib/ui-profile-server.mjs';

export const JOURNEYS = [
  {
    spec: 'tests/mobile-chat-composer.spec.ts',
    grep: 'profiles reply typing during five simultaneous streams',
    ids: ['five-stream-typing'],
  },
  {
    spec: 'tests/chat-dock-inbox-open.spec.ts',
    grep: 'profiles Inbox refresh while retaining the reader draft and list position',
    ids: ['inbox-refresh', 'inbox-refresh-mobile'],
  },
  {
    spec: 'tests/chat-dock-inbox-open.spec.ts',
    grep: 'profiles background session projection updates with the Inbox open',
    ids: ['session-projection-churn'],
  },
  {
    spec: 'tests/mobile-chat-composer.spec.ts',
    grep: 'virtualizes a long real transcript|profiles switching between authoritative conversations',
    ids: ['long-transcript-stream', 'conversation-switch'],
  },
  {
    spec: 'tests/task-first-home.spec.ts',
    grep: 'profiles Home with substantial session history',
    ids: [
      'home-history',
      'home-history-mobile',
      'home-composer-typing',
      'home-composer-typing-mobile',
      'home-refresh',
      'home-refresh-mobile',
    ],
  },
  {
    spec: 'tests/task-first-home.spec.ts',
    grep: 'profiles Home with mixed-age session history',
    ids: [
      'home-history-mixed-age',
      'home-history-mobile-mixed-age',
      'home-composer-typing-mixed-age',
      'home-composer-typing-mobile-mixed-age',
      'home-refresh-mixed-age',
      'home-refresh-mobile-mixed-age',
    ],
  },
  {
    spec: 'tests/transcript-load-stability.spec.ts',
    grep: 'the composer measuring itself never opens a gap under the newest message',
    ids: ['reply-composer'],
  },
  {
    spec: 'tests/task-first-home.spec.ts',
    grep: 'desktop active work reveals real files and task context beside usable chat',
    ids: ['desktop-workspace'],
  },
  {
    spec: 'tests/task-first-home.spec.ts',
    grep: 'profiles navigation between primary destinations',
    ids: ['route-navigation', 'settings-search', 'palette-typing'],
  },
];
export function validateJourneyProfile(
  profile,
  id,
  revision,
  expectedDirty,
  {
    uiOnly = false,
    buildProvenanceSha256 = '',
    traceMode = 'retain-on-failure',
  } = {},
) {
  const errors = [];
  if (
    profile.traceMode !== traceMode ||
    !['off', 'on', 'retain-on-failure'].includes(profile.traceMode)
  )
    errors.push('missing/mismatched trace mode');
  if (
    typeof profile.playwrightVersion !== 'string' ||
    !profile.playwrightVersion.trim()
  )
    errors.push('missing Playwright version');
  if (expectedDirty !== undefined && profile.dirty !== expectedDirty)
    errors.push('workspace changed during profiling');
  if (
    profile.id !== id ||
    profile.sourceRevision !== revision ||
    profile.outcome !== 'passed'
  )
    errors.push('identity/revision/outcome mismatch');
  if (
    !(profile.cpuSamples > 0) ||
    !(profile.counters?.commits > 0) ||
    !(profile.elapsedMs > 0)
  )
    errors.push('missing measured work');
  for (const name of [
    'TaskDuration',
    'ScriptDuration',
    'LayoutDuration',
    'RecalcStyleDuration',
  ]) {
    if (
      !Number.isFinite(profile.metricsMs?.[name]) ||
      profile.metricsMs[name] < 0
    )
      errors.push(`missing/invalid timing metric: ${name}`);
  }
  if (
    !Number.isFinite(profile.sampledAllocationBytes) ||
    profile.sampledAllocationBytes < 0
  )
    errors.push('invalid allocation sample');
  if (id === 'five-stream-typing') {
    const { workload, composerEchoMs } = profile;
    if (
      workload?.streams !== 5 ||
      workload.probes !== 60 ||
      workload.rounds !== 240 ||
      !Array.isArray(composerEchoMs) ||
      composerEchoMs.length !== 60 ||
      composerEchoMs.some((ms) => !Number.isFinite(ms) || ms < 0 || ms >= 2000)
    )
      errors.push('incomplete five-stream typing observation');
  }
  if (uiOnly) {
    if (profile.buildMode !== 'production')
      errors.push('UI-only profile requires a production build');
    if (
      !buildProvenanceSha256 ||
      profile.buildProvenanceSha256 !== buildProvenanceSha256
    )
      errors.push('missing/mismatched production build provenance');
    if (
      !(profile.viewport?.width > 0) ||
      !(profile.viewport?.height > 0) ||
      !(profile.device?.devicePixelRatio > 0) ||
      !profile.device?.userAgent
    )
      errors.push('missing browser device provenance');
    const responsiveness = profile.responsiveness;
    const host = profile.hostObservation;
    if (
      host?.scope !== 'runner-host' ||
      host.sampleIntervalMs !== 1000 ||
      (host.logicalCpus !== null &&
        (!Number.isInteger(host.logicalCpus) || host.logicalCpus <= 0)) ||
      !Number.isFinite(host.totalMemoryBytes) ||
      host.totalMemoryBytes <= 0 ||
      !Array.isArray(host.samples) ||
      host.samples.length < 2 ||
      host.samples[0]?.offsetMs !== 0 ||
      host.samples[0]?.cpuBusyPercent !== null ||
      !(host.samples.at(-1)?.offsetMs > 0) ||
      host.samples.some(
        (entry, index) =>
          !entry ||
          !Number.isFinite(entry.offsetMs) ||
          entry.offsetMs < (host.samples[index - 1]?.offsetMs ?? 0) ||
          (entry.cpuBusyPercent !== null &&
            (!Number.isFinite(entry.cpuBusyPercent) ||
              entry.cpuBusyPercent < 0 ||
              entry.cpuBusyPercent > 100)) ||
          !Number.isFinite(entry.freeMemoryBytes) ||
          entry.freeMemoryBytes < 0 ||
          entry.freeMemoryBytes > host.totalMemoryBytes ||
          (entry.loadAverage !== null &&
            (!Array.isArray(entry.loadAverage) ||
              entry.loadAverage.length !== 3 ||
              entry.loadAverage.some(
                (value) => !Number.isFinite(value) || value < 0,
              ))),
      )
    )
      errors.push('missing/invalid runner host observation');
    if (
      !responsiveness ||
      responsiveness.scope !== 'final-document' ||
      !Number.isFinite(responsiveness.phaseStartMs) ||
      !Number.isFinite(responsiveness.phaseEndMs) ||
      responsiveness.phaseStartMs < 0 ||
      responsiveness.phaseEndMs < responsiveness.phaseStartMs ||
      !Array.isArray(responsiveness.longTasks) ||
      responsiveness.longTasks.some(
        (entry) =>
          !Number.isInteger(entry?.duration) ||
          entry.duration < 49 ||
          !Number.isFinite(entry.startTime) ||
          entry.startTime < responsiveness.phaseStartMs ||
          entry.startTime + entry.duration > responsiveness.phaseEndMs,
      ) ||
      responsiveness.longTaskCount !== responsiveness.longTasks.length ||
      responsiveness.longestTaskMs !==
        Math.max(
          0,
          ...responsiveness.longTasks.map((entry) => entry.duration),
        ) ||
      responsiveness.blockingOver50Ms !==
        responsiveness.longTasks.reduce(
          (sum, entry) => sum + Math.max(0, entry.duration - 50),
          0,
        )
    )
      errors.push('missing/invalid responsiveness observation');
    const input = profile.inputTiming;
    if (
      !input ||
      typeof input.supported !== 'boolean' ||
      input.scope !== 'final-document' ||
      input.durationThresholdMs !== 16 ||
      !Array.isArray(input.events) ||
      (!input.supported && input.events.length > 0) ||
      input.events.some(
        (entry) =>
          typeof entry.name !== 'string' ||
          !entry.name ||
          !Number.isInteger(entry.interactionId) ||
          entry.interactionId <= 0 ||
          !Number.isFinite(entry.startTime) ||
          entry.startTime < responsiveness?.phaseStartMs ||
          !Number.isFinite(entry.duration) ||
          entry.duration < input.durationThresholdMs ||
          entry.startTime + entry.duration > responsiveness?.phaseEndMs ||
          !Number.isFinite(entry.processingStart) ||
          entry.processingStart < entry.startTime ||
          !Number.isFinite(entry.processingEnd) ||
          entry.processingEnd < entry.processingStart ||
          entry.processingEnd > responsiveness?.phaseEndMs,
      ) ||
      input.observedEventCount !== input.events.length ||
      input.observedInteractionCount !==
        new Set(input.events.map((entry) => entry.interactionId)).size ||
      input.worstObservedInteractionMs !==
        (input.events.length > 0
          ? Math.max(...input.events.map((entry) => entry.duration))
          : null)
    )
      errors.push('missing/invalid input timing observation');
    const stability = profile.layoutStability;
    const sumShifts = (entries) =>
      entries.reduce((total, entry) => total + entry.value, 0);
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    if (
      !stability ||
      typeof stability.supported !== 'boolean' ||
      stability.scope !== 'final-document' ||
      !Array.isArray(stability.shifts) ||
      !Array.isArray(stability.topSources) ||
      (!stability.supported && stability.shifts.length > 0) ||
      stability.shifts.some(
        (entry) =>
          !Number.isFinite(entry?.value) ||
          entry.value < 0 ||
          typeof entry.hadRecentInput !== 'boolean' ||
          !Number.isFinite(entry.startTime) ||
          entry.startTime < responsiveness?.phaseStartMs ||
          entry.startTime > responsiveness?.phaseEndMs ||
          !Array.isArray(entry.sources),
      ) ||
      stability.shiftCount < stability.shifts.length ||
      (stability.shiftCount === stability.shifts.length &&
        (!near(stability.cumulativeShift, sumShifts(stability.shifts)) ||
          stability.unexpectedShiftCount !==
            stability.shifts.filter((entry) => !entry.hadRecentInput).length ||
          !near(
            stability.unexpectedCumulativeShift,
            sumShifts(
              stability.shifts.filter((entry) => !entry.hadRecentInput),
            ),
          ))) ||
      !(stability.largestUnexpectedSessionWindow >= 0) ||
      stability.largestUnexpectedSessionWindow >
        stability.unexpectedCumulativeShift + 1e-9
    )
      errors.push('missing/invalid layout stability observation');
  }
  if (id === 'route-navigation') {
    const navigation = profile.observations;
    if (
      navigation?.hopCount !== 9 ||
      !Array.isArray(navigation.hops) ||
      navigation.hops.length !== 9 ||
      navigation.hops.some(
        (hop) =>
          !Number.isFinite(hop?.pressToArrivalMs) ||
          hop.pressToArrivalMs < 0 ||
          !Number.isInteger(hop.placeholderFrames) ||
          !Number.isFinite(hop.layoutShift),
      )
    )
      errors.push('incomplete route navigation observation');
  }
  return errors;
}
function echoPercentile(profile, fraction) {
  const sorted = [...profile.composerEchoMs].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

export function summarizeJourneyProfiles(profiles) {
  const median = (values) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return Object.fromEntries(
    [...new Set(profiles.map((profile) => profile.id))].map((id) => {
      const group = profiles.filter((profile) => profile.id === id);
      const traceModes = [
        ...new Set(group.map((profile) => profile.traceMode ?? 'unknown')),
      ];
      if (traceModes.length !== 1)
        throw new Error(`${id}: cannot aggregate mixed tracing modes`);
      return [
        id,
        {
          samples: group.length,
          traceMode: traceModes[0],
          ...(id === 'five-stream-typing'
            ? {
                echoP50MedianMs: median(
                  group.map((p) => echoPercentile(p, 0.5)),
                ),
                echoP95MedianMs: median(
                  group.map((p) => echoPercentile(p, 0.95)),
                ),
                worstEchoMs: Math.max(
                  ...group.map((p) => Math.max(...p.composerEchoMs)),
                ),
              }
            : {}),
          elapsedMedianMs: median(group.map((p) => p.elapsedMs)),
          scriptMedianMs: median(group.map((p) => p.metricsMs.ScriptDuration)),
          layoutMedianMs: median(group.map((p) => p.metricsMs.LayoutDuration)),
          ...(group.every((profile) => profile.responsiveness)
            ? {
                longTaskCountMedian: median(
                  group.map((p) => p.responsiveness.longTaskCount),
                ),
                longestTaskMedianMs: median(
                  group.map((p) => p.responsiveness.longestTaskMs),
                ),
                blockingOver50MedianMs: median(
                  group.map((p) => p.responsiveness.blockingOver50Ms),
                ),
              }
            : {}),
          ...(group.every((profile) => profile.inputTiming)
            ? {
                worstInteractionMedianMs: median(
                  group.map(
                    (p) => p.inputTiming.worstObservedInteractionMs ?? 0,
                  ),
                ),
              }
            : {}),
          ...(group.every((profile) => profile.layoutStability)
            ? {
                layoutShiftMedian: median(
                  group.map((p) => p.layoutStability.cumulativeShift),
                ),
                unexpectedLayoutShiftMedian: median(
                  group.map((p) => p.layoutStability.unexpectedCumulativeShift),
                ),
              }
            : {}),
          ...(id === 'route-navigation' &&
          group.every((profile) => profile.observations?.hops)
            ? {
                navigationPlaceholderFramesMedian: median(
                  group.map((p) => p.observations.placeholderFrames),
                ),
                navigationArrivalTotalMedianMs: median(
                  group.map((p) => p.observations.pressToArrivalMs),
                ),
                navigationHopArrivalMedianMs: Object.fromEntries(
                  group[0].observations.hops.map((hop, index) => [
                    `${hop.pass}:${hop.name}`,
                    median(
                      group.map(
                        (p) => p.observations.hops[index].pressToArrivalMs,
                      ),
                    ),
                  ]),
                ),
              }
            : {}),
          commitsMedian: median(group.map((p) => p.counters.commits)),
          storageReadsMedian: median(group.map((p) => p.counters.storageReads)),
          storageWritesMedian: median(
            group.map((p) => p.counters.storageWrites),
          ),
          sampledAllocationMedianBytes: median(
            group.map((p) => p.sampledAllocationBytes),
          ),
        },
      ];
    }),
  );
}
export async function main(argv = process.argv.slice(2)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const raw =
    argv.find((arg) => arg.startsWith('--samples='))?.slice(10) ?? '3';
  const samples = Number(raw);
  const uiOnly = argv.includes('--ui-only');
  const traceArgs = argv.filter((arg) => arg.startsWith('--trace='));
  const traceMode = traceArgs[0]?.slice(8) ?? 'retain-on-failure';
  const selectedSpec = argv.find((arg) => arg.startsWith('--spec='))?.slice(7);
  const selectedGroup = argv
    .find((arg) => arg.startsWith('--group='))
    ?.slice(8);
  const journeys = JOURNEYS.filter(
    (journey) =>
      (!selectedSpec || journey.spec === selectedSpec) &&
      (!selectedGroup || journey.ids[0] === selectedGroup),
  );
  if (
    !Number.isInteger(samples) ||
    samples < 1 ||
    samples > 10 ||
    journeys.length === 0 ||
    selectedSpec === '' ||
    selectedGroup === '' ||
    traceArgs.length > 1 ||
    (traceArgs.length > 0 && !uiOnly) ||
    !['off', 'on', 'retain-on-failure'].includes(traceMode) ||
    argv.some(
      (arg) =>
        !arg.startsWith('--samples=') &&
        !arg.startsWith('--spec=') &&
        !arg.startsWith('--group=') &&
        !arg.startsWith('--trace=') &&
        arg !== '--allow-dirty' &&
        arg !== '--ui-only',
    )
  )
    throw new Error(
      'Usage: test:journeys:profile [--samples=1..10] [--spec=<registered spec>] [--group=<registered primary journey>] [--allow-dirty] [--ui-only [--trace=off|on|retain-on-failure]]',
    );
  const realRoot = realpathSync(root);
  const safeArgs = [
    '-c',
    `safe.directory=${root}`,
    ...(realRoot !== root ? ['-c', `safe.directory=${realRoot}`] : []),
  ];
  const git = (args) =>
    execFileSyncBounded('git', [...safeArgs, ...args], {
      cwd: root,
      env: isolatedRunnerEnv(),
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  const revision = git(['rev-parse', 'HEAD']);
  const dirty = Boolean(git(['status', '--porcelain']));
  const diffDigest = () => {
    const hash = createHash('sha256').update(git(['diff', '--binary', 'HEAD']));
    for (const path of git(['ls-files', '--others', '--exclude-standard', '-z'])
      .split('\0')
      .filter(Boolean))
      hash.update(
        JSON.stringify([
          path,
          createHash('sha256')
            .update(readFileSync(join(root, path)))
            .digest('hex'),
        ]),
      );
    return hash.digest('hex');
  };
  const sourceDiffSha256 = diffDigest();
  if (dirty && !argv.includes('--allow-dirty'))
    throw new Error(
      'Commit first so profiles bind to a clean revision; --allow-dirty is diagnostic only.',
    );
  const output = join(
    root,
    '.kontourai',
    'journey-profiles',
    `${Date.now()}-${revision.slice(0, 9)}`,
  );
  mkdirSync(output, { recursive: true });
  if (uiOnly && !(await holdHeavyCheckSlotForProcess('test:journeys:profile')))
    throw new Error('UI profiling could not acquire a heavy-check slot');
  const lane = uiOnly
    ? await startFixtureUi(root, output, {
        sourceRevision: revision,
        sourceDiffSha256,
      })
    : null;
  const profiles = [];
  try {
    for (let sample = 0; sample < samples; sample++) {
      const directory = join(output, String(sample + 1));
      mkdirSync(directory);
      for (const journey of journeys) {
        if (lane) await lane.run(journey, directory, { traceMode });
        else {
          const result = spawnSync(
            process.execPath,
            [
              'scripts/run-e2e-suite.mjs',
              '--suite=product',
              `--spec=${journey.spec}`,
              `--grep=${journey.grep}`,
            ],
            {
              cwd: root,
              env: {
                ...isolatedRunnerEnv([
                  'PLAYWRIGHT_BROWSERS_PATH',
                  'STATION_E2E_STARTUP_DEADLINE_MS',
                ]),
                STATION_JOURNEY_PROFILE_DIR: directory,
              },
              encoding: 'utf8',
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            },
          );
          writeFileSync(
            join(directory, `${journey.ids[0]}.log`),
            `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
          );
          if (result.error || result.status !== 0)
            throw new Error(`Journey failed; inspect ${directory}`);
        }
        for (const id of journey.ids) {
          const profile = JSON.parse(
            readFileSync(join(directory, `${id}.json`), 'utf8'),
          );
          const errors = validateJourneyProfile(profile, id, revision, dirty, {
            uiOnly,
            buildProvenanceSha256: lane?.buildProvenanceSha256,
            traceMode,
          });
          if (errors.length) throw new Error(`${id}: ${errors.join('; ')}`);
          const rawCpu = JSON.parse(
            readFileSync(join(directory, `${id}.cpuprofile`), 'utf8'),
          );
          const rawHeap = JSON.parse(
            readFileSync(join(directory, `${id}.heapprofile`), 'utf8'),
          );
          if (
            !rawCpu.nodes?.length ||
            !rawCpu.samples?.length ||
            !rawHeap.head ||
            !Array.isArray(rawHeap.samples)
          )
            throw new Error(`${id}: raw profile artifacts are incomplete`);
          profiles.push(profile);
        }
      }
    }
  } finally {
    await lane?.stop();
  }
  if (!dirty && git(['status', '--porcelain']))
    throw new Error('Workspace changed during profiling');
  if (git(['rev-parse', 'HEAD']) !== revision)
    throw new Error('Revision changed during profiling');
  if (diffDigest() !== sourceDiffSha256)
    throw new Error('Source diff changed during profiling');
  const report = {
    version: 1,
    sourceRevision: revision,
    dirty,
    diagnostic: true,
    traceMode,
    playwrightVersions: [
      ...new Set(profiles.map((profile) => profile.playwrightVersion)),
    ],
    lane: uiOnly ? 'fixture-backed-ui-only' : 'isolated-station-e2e',
    sourceDiffSha256,
    buildProvenanceSha256: lane?.buildProvenanceSha256,
    selectedSpecs: [...new Set(journeys.map((journey) => journey.spec))],
    selectedGroups: journeys.map((journey) => journey.ids[0]),
    buildModes: [...new Set(profiles.map((profile) => profile.buildMode))],
    summary: summarizeJourneyProfiles(profiles),
  };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, ...report }, null, 2));
}
if (invokedDirectly(import.meta.url)) await main();
