/**
 * Every way in which Station starts something nobody pressed for now, and what
 * it does while the owner is still asked whether whoever it is for has access.
 *
 * The rule itself stands where every engine starts (`engineRunRefusal`), so a
 * new way can't start anything. But it could lose the work instead of keeping
 * it until the answer. A place that sends as Station and isn't counted in this
 * table fails here: say what happens to its work, and test it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const SERVER = join(import.meta.dirname, '../../..');

/** What happens to the work meanwhile, and the test that shows it. */
const WAITS = {
  'stays in the queue': [
    'services/orchestration/__tests__/thread-inbox.test.ts',
    'Station’s own continuation waits as long as nobody can say who it is for, and goes out once',
  ],
  'stays a report to hand over': [
    'services/orchestration/__tests__/delegation-result-delivery.test.ts',
    'a helper’s report waits as long as nobody can say who it is for, and is handed over once',
  ],
  'stays paused at the limit': [
    'services/orchestration/__tests__/session-recovery-usage-limit.test.ts',
    'while the owner is still asked it stays stopped, also for “Resume now”, and goes on once by itself after the answer',
  ],
  'stays cut off by the restart': [
    'services/orchestration/__tests__/interrupted-turn-recovery.test.ts',
    'while the owner is still asked whose device it is, a cut-off turn stays untouched; once the device %s, that answer decides',
  ],
  'is refused, nothing is kept': [
    'services/orchestration/__tests__/coding-engine-for-others.service.test.ts',
    'while nobody can say yet whether %s has access, nothing starts by itself, in no way',
  ],
  'is only the owner’s': undefined,
  'is asked for now': undefined,
} as const satisfies Record<string, readonly [string, string] | undefined>;

/** How many places a file has, so that one more in a known file is seen too. */
const WAYS: Record<string, readonly [number, keyof typeof WAITS]> = {
  // Messages Station writes into a chat.
  'runtime/routes/github-watch-composition.ts': [2, 'stays in the queue'],
  'services/orchestration/coordinator-session.ts': [2, 'stays in the queue'],
  'services/orchestration/memory-exhaustion-continuation.ts': [
    2,
    'stays in the queue',
  ],
  'services/orchestration/project-supervision.ts': [1, 'stays in the queue'],
  'services/orchestration/restart-continuation.ts': [2, 'stays in the queue'],
  'services/orchestration/station-turn-handoff.ts': [2, 'stays in the queue'],
  'services/orchestration/task-question-wake.ts': [1, 'stays in the queue'],
  'services/orchestration/task-review-send.ts': [1, 'stays in the queue'],
  'services/orchestration/thread-inbox.ts': [1, 'stays in the queue'],
  'services/work-item-providers/task-follow-up-wake.ts': [
    3,
    'stays in the queue',
  ],
  'services/orchestration/delegation-result-delivery.ts': [
    2,
    'stays a report to hand over',
  ],
  // Work that goes on after something stopped it.
  'services/orchestration/session-recovery-coordinator.ts': [
    1,
    'stays paused at the limit',
  ],
  'services/orchestration/credential-profile-recovery.ts': [
    1,
    'stays paused at the limit',
  ],
  'services/orchestration/interrupted-turn-recovery.ts': [
    1,
    'stays cut off by the restart',
  ],
  // An agent's own tool, a schedule's run, a standing agent's first message.
  'tools/station-control-operations-tools.ts': [
    2,
    'is refused, nothing is kept',
  ],
  'runtime/routes/conversation-start-ports.ts': [
    1,
    'is refused, nothing is kept',
  ],
  'runtime/routes/runtime-routes.ts': [10, 'is refused, nothing is kept'],
  // Where engines are started and sent to for all of them.
  'services/execution-target/execution-target-execution.ts': [
    3,
    'is refused, nothing is kept',
  ],
  'services/orchestration/orchestration-service.ts': [
    8,
    'is refused, nothing is kept',
  ],
  'services/orchestration/orchestration-session-state.ts': [
    2,
    'is refused, nothing is kept',
  ],
  // `job-owner-hold.ts`: an automation somebody else made never runs.
  'runtime/automation-actions-runtime.ts': [6, 'is only the owner’s'],
  'services/orchestration/open-factory-session.ts': [2, 'is only the owner’s'],
  'services/benchmarks/task-benchmark-replay-runner.ts': [
    3,
    'is only the owner’s',
  ],
  'routes/webhooks/webhook-turn-starter.ts': [1, 'is only the owner’s'],
  // Somebody's own message or button: the rule for people decides.
  'routes/orchestration/orchestration.ts': [1, 'is asked for now'],
  'routes/orchestration/session-agent-control.ts': [2, 'is asked for now'],
  'runtime/bootstrap/station-runtime.ts': [2, 'is asked for now'],
  'runtime/routes/project-room-agent-runtime.ts': [1, 'is asked for now'],
  'runtime/routes/workspace-pane-host-actions.ts': [1, 'is asked for now'],
  'services/evidence/orchestration-review-executor.ts': [3, 'is asked for now'],
  'services/starter-work/starter-session-owner.ts': [1, 'is asked for now'],
  'tools/station-control-delegation.ts': [13, 'is asked for now'],
};

/** Sends as Station, starts an engine, or takes stopped work up again. */
// Count both plain and boundStart-wrapped execution target entry points.
const STARTS =
  /actor: (?:Object\.freeze\()?\{\s*kind: '(?:internal|unknown)'|clientOrigin: \{?\s*(?:\.\.\.)?[A-Z_]+_CLIENT_ORIGIN|origin: [A-Z_]+_CLIENT_ORIGIN|(?:adapter|deps)\.(?:startSession|sendTurn)\(|\.recoverDurableTurn\(|\b(?:dispatchWithReceipt|startSessionInternal|(?:execute|continue)ExecutionTargetMessage(?:\s*=\s*boundStart)?)\(|recoveryDispatch\w*\.dispatch\(/g;

const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

test('every way in which Station starts something by itself says what its work does while it waits', () => {
  const found: Record<string, number> = {};
  for (const path of readdirSync(SERVER, {
    recursive: true,
    encoding: 'utf8',
  })) {
    const file = path.replaceAll('\\', '/');
    if (
      !file.endsWith('.ts') ||
      file.endsWith('.test.ts') ||
      // The engines themselves stand behind the start they are asked through.
      /(?:^|\/)(?:__tests__|__test-utils__|test-support|node_modules)\/|^providers\/adapters\//.test(
        file,
      )
    )
      continue;
    const places = withoutComments(
      readFileSync(join(SERVER, file), 'utf8'),
    ).match(STARTS)?.length;
    if (places) found[file] = places;
  }
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(WAYS).map(([file, [places]]) => [file, places]),
    ),
  );
});

test('each of those answers has its test', () => {
  for (const [answer, shown] of Object.entries(WAITS)) {
    expect(
      Object.values(WAYS).map(([, kept]) => kept),
      answer,
    ).toContain(answer);
    if (shown)
      expect(readFileSync(join(SERVER, shown[0]), 'utf8'), answer).toContain(
        shown[1],
      );
  }
});

/**
 * Every place that hands a turn to an engine, and where access is asked right
 * before it: starting an engine takes a while, and access can end meanwhile.
 *
 * These get no turn through here:
 * - Station's own engine, a turn cut off by a restart: `recoverDurableTurn`
 *   asks right before it.
 * - An automation that runs an Agent itself: `job-owner-hold.ts`, before it
 *   starts; only the owner's run.
 * - Words into a turn that runs (`steerTurn`): what runs may finish.
 */
const TURNS: Record<string, readonly [number, string]> = {
  'services/orchestration/orchestration-service.ts': [
    2,
    'sendTurnToAdapter: see the next test',
  ],
  'services/orchestration/credential-profile-recovery.ts': [
    1,
    'itself, on another account: see the next test',
  ],
  'services/execution-target/execution-target-execution.ts': [
    1,
    'sends through the service',
  ],
  'services/orchestration/open-factory-session.ts': [
    1,
    'only the owner’s: the Factory’s own model run',
  ],
};
const ASKED_LAST = [
  [
    'services/orchestration/orchestration-service.ts',
    'assertAccessStillStands();',
    'this.sendTurnToAdapter(',
  ],
  [
    'services/orchestration/credential-profile-recovery.ts',
    'this.deps.assertAccessStillStands(',
    'adapter.sendTurn(',
  ],
] as const;

const serverSources = () =>
  readdirSync(SERVER, { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter(
      (file) =>
        file.endsWith('.ts') &&
        !file.endsWith('.test.ts') &&
        !/(?:^|\/)(?:__tests__|__test-utils__|test-support|node_modules)\/|^providers\/adapters\//.test(
          file,
        ),
    )
    .map(
      (file) =>
        [
          file,
          withoutComments(readFileSync(join(SERVER, file), 'utf8')),
        ] as const,
    );

test('no engine gets a turn on a way that isn’t in this list', () => {
  const found = serverSources().flatMap(([file, source]) => {
    const places = source.match(/\.sendTurn\(/g)?.length;
    return places ? [[file, places] as const] : [];
  });
  expect(Object.fromEntries(found)).toEqual(
    Object.fromEntries(
      Object.entries(TURNS).map(([file, [places]]) => [file, places]),
    ),
  );
});

test.each(ASKED_LAST)(
  '%s asks about access last, with no wait before the engine gets the turn',
  (file, question, send) => {
    const source = withoutComments(readFileSync(join(SERVER, file), 'utf8'));
    expect(source.split(question)).toHaveLength(2);
    const [, after] = source.split(question);
    const between = after!.slice(0, after!.indexOf(send));
    expect(after).toContain(send);
    // The send itself may be awaited, nothing before it.
    expect(
      between.replace(/await runEngineOutsideStationServerScope\(/, ''),
    ).not.toMatch(/\bawait\b/);
  },
);

test('a turn kept from before a restart is sent by nobody: whoever does so first asks about access there', () => {
  const callers = serverSources().filter(([, source]) =>
    /\.resumePreparedTurnIntent\(/.test(source),
  );
  expect(callers.map(([file]) => file)).toEqual([]);
  const service = withoutComments(
    readFileSync(
      join(SERVER, 'services/orchestration/orchestration-service.ts'),
      'utf8',
    ),
  );
  // The ordinary turn and that one.
  expect(service.match(/this\.sendTurnToAdapter\(/g)).toHaveLength(2);
});
