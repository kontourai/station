import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

/**
 * Every source file that writes to disk and knows a Project by its short name,
 * with the decision whether that keeps the short name used after the Project is
 * deleted. A new one fails this test until somebody has decided.
 *
 * It can't see a short name in a field called `projectId`; automations, Tasks
 * and proposed changes have such ones, and count.
 *
 * It belongs to the Project, works in it, or opens it to somebody? Then add a
 * source to `stationShortNames`: a new Project with the name would get it.
 */
const src = fileURLToPath(new URL('../../../', import.meta.url));
const WRITES =
  /JsonFileStore|DatabaseSync\(|CREATE TABLE|writeJson[A-Z]\w*\(|writePrivateJson\(|mutateJsonFile|appendFile(Sync)?\(|writeFile(Sync)?\(|createWriteStream\(|publishThroughOwnedFile|publishJsonFile|openPrivateSqlite|renameSync\(|INSERT (OR \w+ )?INTO/;
const NAMES =
  /projectSlugs?\b|project_slugs?\b|projectFileProjects|ownProjectSlug|\bprojects\??: (readonly )?string|\bproject\??: string|grant\.projects/;

/** `what` of the source that covers it. */
const COUNTS: Record<string, string> = {
  'domain/config-loader-agents.ts': 'agents',
  'domain/agent-registry.ts': 'agents',
  'security/confinement/delegation-grants.ts': 'rules for delegated work',
  'services/discord/discord-gateway-config-store.ts': 'Discord',
  'services/orchestration/event-store.ts': 'chats',
  'services/projects/task-graph-service.ts': 'Tasks',
  'services/pull-requests/pull-request-feedback-store.ts':
    'reviews of pull requests',
  'services/scheduling/scheduler-ledger.ts': 'schedules',
  'services/webhooks/inbound-webhook-store.ts': 'webhooks',
};

const FOLDER = 'lies in the folder of the Project, which goes with it';
const TASK = 'belongs to a Task, which counts';
const CHAT = 'belongs to a chat, which counts';
const ID = 'goes by the ID of the Project; the short name is only shown';
/** Doesn't keep the name used, and why a new Project gets nothing from it. */
const DOES_NOT: Record<string, string> = {
  'domain/file-storage-adapter.ts': FOLDER,
  'domain/file-storage-records.ts': FOLDER,
  'domain/project-file-transactions.ts': FOLDER,
  'services/agents/skill-service.ts': FOLDER,
  'services/agents/skill-service-install.ts': FOLDER,
  'services/projects/project-memory-store.ts': FOLDER,
  'services/walkthroughs/walkthrough-service.ts': FOLDER,
  'services/evidence/answer-narrative-binding-module.ts': TASK,
  'services/evidence/task-answer-support-module.ts': TASK,
  'services/orchestration/project-task-room-history-worker.ts': TASK,
  'services/orchestration/project-task-room-replica.ts': TASK,
  'services/projects/task-room-work-module.ts': TASK,
  'services/evidence/answer-assessment-module.ts': CHAT,
  'services/identity/linked-conversation-history.ts': CHAT,
  'services/orchestration/agent-schedule.ts': CHAT,
  'services/orchestration/delegation-attempt-claim-store.ts': CHAT,
  'services/search/transcript-search-worker.ts': CHAT,
  'services/automation/automation-proposals.ts': ID,
  'services/browser/browser-session-registry.ts': ID,
  'services/devices/device-shares.ts': ID,
  'services/plugins/tool-library-service.ts': ID,
  'services/projects/operator-setup-service.ts': ID,
  'services/projects/project-chat-defaults.ts': ID,
  'services/projects/project-creation-service.ts': ID,
  'services/projects/project-shared-task-store.ts': ID,
  'services/terminal/terminal-sessions.ts': ID,
  'services/orchestration/recorded-changes-store.ts': ID,
  'services/orchestration/copied-chats-deletion.ts':
    'deleting a Project forgets its entry (`forgetProject`)',
  'services/projects/work-follow-up.ts':
    "a person's own reminders; the Project is read from the work each time",
  'services/chat-apps/chat-app-core.ts':
    'opens files only together with Discord, which counts',
  'services/evidence/git-review-workspace-source.ts':
    'closed reviews, by checkout',
  'services/evidence/review-receipt-store.ts':
    'lies in the checkout, and belongs to it',
  'services/computer/computer-access-service.ts': 'only in memory',
  'services/projects/attention-projection.ts': 'only in memory',
  'services/secrets/secret-binding-administration.ts':
    "holds the Station's own; one for a Project can't be made yet",
  'domain/migration.ts': 'moves files of an earlier Station once',
  'tools/station-docs-content.ts': 'documentation',
};

const found = readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => ({ path, name: relative(src, path).replaceAll('\\', '/') }))
  .filter(({ path, name }) => {
    if (
      /(^|\/)__|\.test\.ts$|\.d\.ts$/.test(name) ||
      // Each table there belongs to a store above.
      name.startsWith('domain/migrations/')
    )
      return false;
    const text = readFileSync(path, 'utf8');
    return WRITES.test(text) && NAMES.test(text);
  })
  .map(({ name }) => name)
  .sort();
const decided = [...Object.keys(COUNTS), ...Object.keys(DOES_NOT)].sort();

test('every place that stores a short name has a decision', () => {
  expect(found.length).toBeGreaterThan(30);
  expect(found.filter((name) => !decided.includes(name))).toEqual([]);
});

test('no decision is left for a place that is gone, and none is there twice', () => {
  expect(decided.filter((name) => !found.includes(name))).toEqual([]);
  expect(new Set(decided).size).toBe(decided.length);
});

test('what counts is read by a source of its own', () => {
  const text = readFileSync(
    join(src, 'services/projects/project-short-names.ts'),
    'utf8',
  );
  for (const what of Object.values(COUNTS))
    expect(text).toContain(`what: '${what}'`);
});
