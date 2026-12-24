import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

/**
 * Every source file that writes to disk and names a Project, with the decision
 * what happens to it when the Project is deleted. A new one fails this test
 * until somebody has decided.
 *
 * It must go? Give the store a way to forget a Project, add it to
 * `projectStoreSteps` and fill it in `helpers/fill-project-stores.ts`, so that
 * the leftovers test really looks for it. Then add it to `GOES`.
 */
const src = fileURLToPath(new URL('../../../', import.meta.url));

const WRITES =
  /JsonFileStore|DatabaseSync\(|CREATE TABLE|writeJson[A-Z]\w*\(|mutateJsonFile|appendFile(Sync)?\(|writeFile(Sync)?\(|createWriteStream\(/;
const NAMES =
  /projectId|projectSlug|project_id|project_slug|localProjectId|local_project/i;

/** Removed with the Project. */
const GOES = [
  // Its folder, with everything in it.
  'domain/file-storage-adapter.ts',
  'domain/file-storage-records.ts',
  'domain/project-file-transactions.ts',
  'services/projects/project-memory-store.ts',
  'services/walkthroughs/task-walkthrough-store.ts',
  'services/walkthroughs/walkthrough-service.ts',
  'services/agents/skill-service.ts',
  'services/agents/skill-service-install.ts',
  // The rest by a step of its own.
  'services/agents/agent-stewardship-store.ts',
  'services/browser/browser-local-targets.ts',
  'services/browser/browser-project-settings.ts',
  'services/browser/browser-session-registry.ts',
  'services/devices/device-shares.ts',
  'services/knowledge/knowledge-document-import-service.ts',
  'services/notifications/notification-service.ts',
  'services/open-factory/open-factory-run-service.ts',
  'services/plugins/tool-library-service.ts',
  'services/projects/operator-setup-service.ts',
  'services/projects/project-binding-store.ts',
  'services/projects/project-chat-defaults.ts',
  'services/projects/project-creation-service.ts',
  'services/projects/project-library-uploads.ts',
  'services/projects/project-membership-store.ts',
  'services/projects/project-room-agent-module.ts',
  'services/projects/project-room-coordinator-store.ts',
  'services/projects/project-room-mirror-journal.ts',
  'services/projects/project-room-replica.ts',
  'services/projects/project-room-store.ts',
  'services/projects/project-s3-sources.ts',
  'services/projects/project-shared-task-store.ts',
  'services/projects/project-working-configuration.ts',
  'services/projects/proposed-change-service.ts',
  'services/pull-requests/pull-request-feedback-store.ts',
  'services/scheduling/scheduler-ledger.ts',
  'services/terminal/terminal-sessions.ts',
];

const TASKS = 'Tasks stay, and so does what belongs to one';
const CHATS = 'chats stay, and so does what belongs to one';
/** Kept, and why. The guide says so too. */
const STAYS: Record<string, string> = {
  'services/projects/task-graph-service.ts': TASKS,
  'services/projects/task-output-module.ts': TASKS,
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
  'services/orchestration/event-store.ts': CHATS,
  'services/orchestration/agent-schedule.ts': CHATS,
  'services/orchestration/context-compaction.ts': CHATS,
  'services/orchestration/delegation-result-delivery.ts': CHATS,
  'services/orchestration/project-supervision.ts': CHATS,
  'services/search/transcript-search-worker.ts': CHATS,
  'services/identity/linked-conversation-history.ts': CHATS,
  'domain/config-loader-agents.ts':
    'agents stay, and say which Project they come from',
  'services/automation/automation-ledger.ts':
    'automations stay, and can no longer start work in the Project',
  'services/automation/automation-proposals.ts': 'as the automations',
  'services/automation/automation-store.ts': 'as the automations',
  'services/automation/repair-controller.ts': 'as the automations',
  'services/automation/repair-store.ts': 'as the automations',
  'services/webhooks/inbound-webhook-store.ts': 'as the automations',
  'knowledge-store/memory-review-store.ts':
    "a person's own memories stay, with the ID of the Project they are about",
  'services/board/board-store.ts':
    "a person's own boards stay, with an entry that opens nothing",
  'security/confinement/delegation-grants.ts':
    "the operator's own rules for delegated work",
  'services/projects/diff-comment-service.ts':
    'lies in the checkout, which stays',
};

/** Matches the search, and stores nothing of a Project by itself. */
const STORES_NOTHING: Record<string, string> = {
  'adapters/file-terminal-history-store.ts':
    'only read, to take over the terminals of an earlier Station',
  'domain/migration.ts': 'moves files of an earlier Station once',
  'runtime/routes/runtime-route-support.ts': 'passes stores on',
  'services/browser/browser-human-task-clip.ts': 'writes into the Task',
  'services/computer/computer-access-service.ts':
    'saves one switch; who has access is only in memory',
  'services/evidence/git-review-workspace-source.ts':
    'closed reviews, by checkout',
  'services/projects/attention-projection.ts': 'only in memory',
  'services/starter-work/starter-work-module.ts': 'only passes it on',
  'tools/station-docs-content.ts': 'documentation',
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
  ...GOES,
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
