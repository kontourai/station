import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { GOES, WITH_THE_PROJECT } from './helpers/project-deletion-places.js';

/**
 * Every source file that writes to disk and names a Project or a Task, with the
 * decision what happens to it when the Project is deleted. A new one fails this
 * test until somebody has decided. What belongs to a Task stays with it, and
 * goes when the Task is deleted.
 *
 * It must go? Give the store a way to forget a Project, add a step to
 * `projectStoreSteps` and fill it in `helpers/fill-project-stores.ts`. Then add
 * it to `GOES` with its step and its place, where the leftovers tests look.
 */
const src = fileURLToPath(new URL('../../../', import.meta.url));

const WRITES =
  /JsonFileStore|DatabaseSync\(|CREATE TABLE|writeJson[A-Z]\w*\(|mutateJsonFile|appendFile(Sync)?\(|writeFile(Sync)?\(|createWriteStream\(|publishThroughOwnedFile|publishJsonFile|openPrivateSqlite|renameSync\(|INSERT (OR \w+ )?INTO/;
const NAMES =
  /projectId|projectSlug|projectFileProjects|project_id|project_slug|localProjectId|local_project|taskId|task_id/i;

const TASKS = 'Tasks stay, and so does what belongs to one';
const CHATS = 'chats stay, and so does what belongs to one';
/** Kept, and why. The guide says so too. */
const STAYS: Record<string, string> = {
  'services/projects/task-graph-service.ts': TASKS,
  'services/projects/task-output-module.ts': TASKS,
  'services/projects/task-room-request-store.ts': TASKS,
  'services/projects/task-room-work-module.ts': TASKS,
  'services/evidence/answer-narrative-binding-module.ts': TASKS,
  'services/orchestration/project-task-room-activation.ts': TASKS,
  'services/orchestration/project-task-room-history-worker.ts': TASKS,
  'services/orchestration/project-task-room-replica-files.ts': TASKS,
  'services/orchestration/project-task-room-replica.ts': TASKS,
  'services/orchestration/project-task-room-source-seal.ts': TASKS,
  'services/orchestration/project-task-room-working-state-worker.ts': TASKS,
  'services/orchestration/shared-task-room-turn.ts': TASKS,
  'services/orchestration/task-memory-store.ts': TASKS,
  'services/orchestration/flow-assignment-store.ts': TASKS,
  'services/orchestration/work-claims.ts': TASKS,
  'services/orchestration/task-review-store.ts': TASKS,
  'services/orchestration/task-write-back-store.ts': TASKS,
  'services/orchestration/sqlite-revision-evidence-persistence.ts': TASKS,
  'services/walkthroughs/task-walkthrough-store.ts': TASKS,
  'services/evidence/task-answer-support-module.ts': TASKS,
  'services/benchmarks/task-benchmark-replay-store.ts': TASKS,
  'services/orchestration/home-transfer-room-binding.ts': TASKS,
  'services/projects/task-worktree-store.ts': TASKS,
  'services/work-item-providers/task-follow-up-store.ts': TASKS,
  'services/projects/work-follow-up.ts':
    "a person's own reminders, about Tasks and chats, which stay",
  'services/orchestration/conversation-work-state-store.ts':
    "a person's own marks on chats and Tasks, which stay: done, pinned, snoozed",
  'services/orchestration/event-store.ts': CHATS,
  'services/orchestration/delegation-attempt-claim-store.ts': CHATS,
  'services/evidence/answer-assessment-module.ts': CHATS,
  'services/orchestration/agent-schedule.ts': CHATS,
  'services/orchestration/context-compaction.ts': CHATS,
  'services/orchestration/delegation-result-delivery.ts': CHATS,
  'services/orchestration/project-supervision.ts': CHATS,
  'services/search/transcript-search-worker.ts': CHATS,
  'services/identity/linked-conversation-history.ts': CHATS,
  'services/orchestration/cli-session-group.ts': CHATS,
  'services/orchestration/create-request-claims.ts': CHATS,
  'services/orchestration/ownership-tree.ts': CHATS,
  'services/orchestration/peer-delegation-recovery.ts': CHATS,
  'services/remote-task-engines/stores.ts': CHATS,
  'services/session-summary/session-summary-store.ts': CHATS,
  'domain/config-loader-agents.ts':
    'agents stay, and say which Project they come from',
  'services/automation/automation-ledger.ts':
    'automations stay, and can no longer start work in the Project',
  'services/automation/automation-proposals.ts': 'as the automations',
  'services/automation/automation-store.ts': 'as the automations',
  'services/automation/repair-controller.ts': 'as the automations',
  'services/automation/repair-store.ts': 'as the automations',
  'services/orchestration/automation-rule-session-starts.ts':
    'as the automations',
  'services/webhooks/inbound-webhook-store.ts': 'as the automations',
  'knowledge-store/memory-review-store.ts':
    "a person's own memories stay, with the ID of the Project they are about",
  'services/board/board-store.ts':
    "a person's own boards stay, with an entry that opens nothing",
  'security/confinement/delegation-grants.ts':
    "the operator's own rules for delegated work",
  'services/projects/diff-comment-service.ts':
    'lies in the checkout, which stays',
  'services/evidence/review-receipt-store.ts':
    'lies in the checkout, which stays',
  // Git's own record of a copy, for the moment the copy is removed on Windows.
  'services/projects/worktree-provisioning-service.ts':
    'lies in the checkout, which stays',
  'services/projects/project-room-mirror-journal.ts':
    'the ID and a fingerprint, no text: proves where the channels went',
  'services/chat-apps/chat-app-core.ts':
    'the chat app stays; its channel then leads nowhere',
};

/** Matches the search, and stores nothing of a Project by itself. */
const STORES_NOTHING: Record<string, string> = {
  'adapters/file-terminal-history-store.ts':
    'only read, to take over the terminals of an earlier Station',
  'domain/migration.ts': 'moves files of an earlier Station once',
  'runtime/routes/runtime-route-support.ts': 'passes stores on',
  'providers/adapters/muse-adapter.ts':
    "hands a picture to the engine; the Task IDs are the engine's own",
  'services/browser/browser-human-recording.ts': 'writes into the Task',
  'services/browser/browser-human-task-clip.ts': 'writes into the Task',
  'services/computer/computer-access-service.ts':
    'saves one switch; who has access is only in memory',
  'services/engines/installations.ts':
    "the record of one program's installation; the Project ID only finds its terminal",
  'services/evidence/git-review-workspace-source.ts':
    'closed reviews, by checkout',
  'services/projects/attention-projection.ts': 'only in memory',
  'services/secrets/secret-binding-administration.ts':
    "holds the Station's own; one for a Project can't be made yet",
  'services/starter-work/starter-work-module.ts': 'only passes it on',
  'tools/station-docs-content.ts': 'documentation',
  'utils/forget-project-entry.ts': 'only removes',
};

const sources = readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => ({ path, name: relative(src, path).replaceAll('\\', '/') }))
  .filter(
    ({ name }) =>
      !/(^|\/)__|\.test\.ts$|\.d\.ts$/.test(name) &&
      // Each table there belongs to a store above.
      !name.startsWith('domain/migrations/'),
  );
const found = sources
  .filter(({ path }) => {
    const text = readFileSync(path, 'utf8');
    return WRITES.test(text) && NAMES.test(text);
  })
  .map(({ name }) => name)
  .sort();
const decided = [
  ...Object.keys(GOES),
  ...Object.keys(STAYS),
  ...Object.keys(STORES_NOTHING),
].sort();

test('every place that can store something of a Project has a decision for its deletion', () => {
  // The search itself works: it sees stores of every kind.
  expect(found.length).toBeGreaterThan(50);
  expect(found.filter((name) => !decided.includes(name))).toEqual([]);
});

test('no decision is left for a place that is gone, and none is there twice', () => {
  expect(decided.filter((name) => !found.includes(name))).toEqual([]);
  expect(new Set(decided).size).toBe(decided.length);
});

test('whatever goes is removed by a step that exists, and something proves it', () => {
  const steps = new Set([WITH_THE_PROJECT]);
  for (const path of [
    'runtime/routes/project-deletion-runtime.ts',
    'services/projects/project-deletion-stores.ts',
  ])
    for (const [, name] of readFileSync(join(src, path), 'utf8').matchAll(
      /\bname: '([^']+)'/g,
    ))
      steps.add(name!);
  const used = new Set(Object.values(GOES).map(({ step }) => step));
  expect([...used].filter((step) => !steps.has(step))).toEqual([]);
  // These remove what others store, so no file here is theirs.
  expect([...steps].filter((step) => !used.has(step)).sort()).toEqual([
    'folder',
    'search index',
    'sign-ins for it alone',
  ]);
  for (const [store, entry] of Object.entries(GOES)) {
    if (!('test' in entry)) continue;
    const text = readFileSync(join(src, entry.test), 'utf8');
    expect(text, `${entry.test} doesn't use ${store}`).toContain(
      entry.calls ?? store.replace(/^.*\/|\.ts$/g, ''),
    );
  }
});
