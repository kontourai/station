import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const CONNECTION_SMOKE = relative(
  ROOT,
  fileURLToPath(new URL('../connection-smoke.ts', import.meta.url)),
)
  .split(sep)
  .join('/');

/**
 * Every place in Station that starts or continues an agent, with whom it is
 * for. A run is always for somebody: the person who asks, or whoever is on
 * record for the chat, the schedule or the rule that sets it off. When nobody
 * is, the rule in `coding-engine-for-others.ts` refuses it.
 *
 * If this fails, you added such a place or moved one. Say here whom it is for
 * and where Station reads that. Never write the owner in because nobody else is
 * at hand: a guest may have set the thing up.
 */
const FOR_WHOM: Record<string, readonly [places: number, forWhom: string]> = {
  // Somebody asks, right now.
  'capabilities/station-intent-bindings.ts': [2, 'who pressed it on the board'],
  'routes/orchestration/orchestration.ts': [3, 'who sends the request'],
  'routes/orchestration/session-agent-control.ts': [1, 'who steers'],
  'routes/orchestration/tasks.ts': [1, 'who dispatches the Task'],
  'runtime/routes/workspace-pane-host-actions.ts': [1, 'who pressed it'],
  'services/orchestration/task-review-send.ts': [1, 'who wrote the review'],
  'services/projects/task-graph-service.ts': [
    1,
    'the owner its dispatch names (`ownerUserId`, required)',
  ],
  'services/starter-work/starter-registry.ts': [1, 'who starts it'],
  'services/starter-work/starter-session-owner.ts': [1, 'who starts it'],
  'services/benchmarks/task-benchmark-replay-runner.ts': [2, 'who runs it'],
  'services/evidence/orchestration-review-executor.ts': [
    2,
    'who asked for the review; with nobody, refused',
  ],
  'tools/station-control-delegation.ts': [4, 'whom the calling chat acts for'],
  'tools/station-control-operations-tools.ts': [1, 'as the calling chat'],
  // On record for what sets it off.
  'runtime/automation-actions-runtime.ts': [
    4,
    'the Station’s owner, and into a chat only when it is their own (`ruleChatRefusal`): nobody else can set up a rule (`automationOperatorProof`: this computer, their credential, or a device with full owner standing)',
  ],
  'runtime/routes/github-watch-composition.ts': [
    1,
    'the Station’s owner, whose own chat began to wait; asked again at each delivery',
  ],
  'routes/webhooks/webhook-turn-starter.ts': [
    1,
    'the Station’s owner: a webhook exists only as a file in their own Station home',
  ],
  'runtime/routes/runtime-route-support.ts': [2, 'the job’s creator'],
  'runtime/routes/project-lifecycle-composition.ts': [1, 'the job’s creator'],
  'services/scheduling/scheduled-conversation-runs.ts': [
    1,
    'the job’s creator',
  ],
  'services/orchestration/agent-schedule.ts': [
    1,
    'who the chat acted for when it asked to be woken',
  ],
  'runtime/routes/agent-schedule-composition.ts': [1, 'passes that on'],
  'runtime/context-efficiency-runtime.ts': [
    1,
    'who put the coordinator in charge',
  ],
  'runtime/routes/project-room-agent-runtime.ts': [1, 'who asked in the room'],
  'runtime/routes/project-room-coordinator-runtime.ts': [
    2,
    'who pressed Start',
  ],
  'services/pull-requests/pull-request-feedback-delivery.ts': [
    1,
    'who turned the feedback on',
  ],
  'runtime/routes/runtime-pull-request-feedback.ts': [1, 'passes that on'],
  'runtime/routes/runtime-routes.ts': [
    6,
    'a standing agent’s maker, a job’s creator, a queued message’s sender, the request’s person; the rest passes one on',
  ],
  // Goes on with a chat: the owner on record for that chat.
  'services/orchestration/delegation-result-delivery.ts': [
    1,
    'who delegated the work',
  ],
  'services/orchestration/memory-exhaustion-continuation.ts': [
    1,
    'the chat’s owner',
  ],
  'services/orchestration/credential-profile-recovery.ts': [
    1,
    'the chat’s owner; its restart asks first',
  ],
  'services/orchestration/orchestration-service.ts': [
    8,
    'the command’s caller, or the chat’s owner; every start asks the rule',
  ],
  'services/orchestration/orchestration-session-state.ts': [
    2,
    'the chat’s owner, through `runEngineSessionStart`',
  ],
  // Nobody's chat.
  [CONNECTION_SMOKE]: [
    2,
    'Station itself, for the owner: their connection, tried out',
  ],
  'services/orchestration/open-factory-session.ts': [
    2,
    'who asks; a local model without tools',
  ],
  'runtime/bootstrap/station-runtime.ts': [
    1,
    'the browser tests’ own switch, never on in use',
  ],
};

const STARTS = [
  /type: '(?:startSession|sendTurn|steerTurn|adoptSession)'/,
  /\bexecuteExecutionTargetMessage\(/,
  /[dD]ispatcher!?\.dispatch\(/,
  /adapter\.(?:startSession|sendTurn|steerTurn)!?\(/,
  /\bsubmitStationFramedTurn\(/,
  /\binbox(?:\(\))?\??\.submit\(/,
];
/** A comment, a declaration, or a line that only tells commands apart. */
const NOT_A_START =
  /^(?:\*|\/\/|\/\*|import\b|readonly\b|command_type\b|export (?:async )?function)/;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name.startsWith('__') || entry.name === 'node_modules'
        ? []
        : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:test|d)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

function found(pattern: (line: string) => boolean): Record<string, number> {
  const places: Record<string, number> = {};
  for (const path of sources(ROOT)) {
    const name = relative(ROOT, path).split(sep).join('/');
    // Engines themselves; what reaches them is what is listed.
    if (name.startsWith('providers/')) continue;
    for (const line of readFileSync(path, 'utf8').split('\n'))
      if (line.length < 400 && !NOT_A_START.test(line.trim()) && pattern(line))
        places[name] = (places[name] ?? 0) + 1;
  }
  return places;
}

describe('whom every start of an agent is for', () => {
  test('every place that starts or continues one is listed with whom it is for', () => {
    expect(found((line) => STARTS.some((start) => start.test(line)))).toEqual(
      Object.fromEntries(
        Object.entries(FOR_WHOM).map(([name, [places]]) => [name, places]),
      ),
    );
  });

  // It has a name, for whose it is, and acts for nobody all the same: an
  // outsider's text drives it. That mark, not a missing name, is what keeps it
  // from running with full access.
  test('work set off from outside says so, whoever it is for', () => {
    expect(
      found((line) =>
        /ownerAttribution: UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION,/.test(line),
      ),
    ).toEqual({
      // A rule's Task or message, its next step, a change to it on the way,
      // and the note that what it watched is over.
      'runtime/automation-actions-runtime.ts': 4,
      // What a chat waited for on GitHub.
      'runtime/routes/github-watch-composition.ts': 1,
      // A monitor that found something.
      'runtime/routes/runtime-route-support.ts': 1,
      'routes/webhooks/webhook-turn-starter.ts': 1,
      // An agent's own dispatch, when Station can't tell whose agent it is.
      'routes/orchestration/orchestration.ts': 1,
      'services/orchestration/session-owner-attribution.ts': 1,
      // A Task's follow-up wake carries an outsider's text from the provider.
      'services/work-item-providers/task-follow-up-wake.ts': 1,
    });
  });

  test('only the connection test is Station’s own work', () => {
    expect(found((line) => /\bStationItself\.forOwner\(/.test(line))).toEqual({
      [CONNECTION_SMOKE]: 1,
    });
  });
});
