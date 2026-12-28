/** Goes with the Project itself, before the first step of the clean-up. */
export const WITH_THE_PROJECT = 'with the Project';

/**
 * Every source file that stores something of a Project which goes with it:
 * the step that removes it, and what proves that. Either `place`, where the
 * leftovers tests find something of it before Delete and nothing afterwards
 * (as `tracesInHome` names it, with {id} and {slug}), or the `test` that does,
 * and what it `calls` to fill the store when it doesn't import it.
 */
export const GOES: Readonly<
  Record<
    string,
    { step: string } & ({ place: string } | { test: string; calls?: string })
  >
> = {
  'domain/file-storage-adapter.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/project.json',
  },
  'domain/project-file-transactions.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/project.json',
  },
  'domain/file-storage-records.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/layouts/',
  },
  'services/projects/project-memory-store.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/memory/',
  },
  'services/walkthroughs/walkthrough-service.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/walkthroughs/',
  },
  'services/agents/skill-service.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/skills/',
  },
  'services/agents/skill-service-install.ts': {
    step: WITH_THE_PROJECT,
    place: 'projects/{slug}/skills/',
  },
  'services/projects/project-library-uploads.ts': {
    step: 'Library files',
    place: 'project-library/{id}/',
  },
  'services/orchestration/copied-chats-deletion.ts': {
    step: 'deletion of copied chats',
    test: 'services/orchestration/__tests__/copied-chats-deletion.test.ts',
  },
  // A Project's own entries. Those of its Tasks stay, as the Tasks do.
  'services/orchestration/recorded-changes-store.ts': {
    step: 'record of changes',
    test: 'runtime/routes/__tests__/project-deletion-stops.test.ts',
    calls: 'recordedChangesStore()',
  },
  'services/browser/browser-local-targets.ts': {
    step: 'browser',
    test: 'services/browser/__tests__/browser-project-deletion.test.ts',
  },
  'services/browser/browser-project-settings.ts': {
    step: 'browser',
    test: 'services/browser/__tests__/browser-project-deletion.test.ts',
  },
  'services/browser/browser-session-registry.ts': {
    step: 'browser',
    test: 'services/browser/__tests__/browser-project-deletion.test.ts',
  },
  'services/terminal/terminal-sessions.ts': {
    step: 'terminals',
    test: 'services/terminal/__tests__/terminal-retention.process.test.ts',
  },
  'services/notifications/notification-service.ts': {
    step: 'notifications',
    test: 'services/notifications/__tests__/principal-notifications.test.ts',
  },
  'services/scheduling/scheduler-ledger.ts': {
    step: 'schedules',
    test: 'services/scheduling/__tests__/scheduler-project-deletion.test.ts',
  },
  'services/projects/project-binding-store.ts': {
    step: 'folders on this computer',
    place: 'config/project-bindings.json',
  },
  'services/projects/project-s3-sources.ts': {
    step: 'S3 sources',
    place: 'project-s3-sources.json',
  },
  'services/devices/device-shares.ts': {
    step: 'shared devices',
    place: 'devices/shares.json',
  },
  'services/discord/discord-gateway-config-store.ts': {
    step: 'Discord',
    place: 'security/discord-gateway.json',
  },
  'services/agents/agent-stewardship-store.ts': {
    step: 'agent teams',
    place: 'security/agent-stewardship.json',
  },
  'services/plugins/tool-library-service.ts': {
    step: 'tools',
    place: 'security/tool-library.json',
  },
  'services/projects/project-working-configuration.ts': {
    step: 'working configuration',
    place: 'project-working-configuration/',
  },
  'services/projects/operator-setup-service.ts': {
    step: 'setup commands',
    place: 'operator-setup/',
  },
  'services/knowledge/knowledge-document-import-service.ts': {
    step: 'originals of imported documents',
    place: 'knowledge-document-imports/',
  },
  'services/open-factory/open-factory-run-service.ts': {
    step: 'Factory runs',
    place: 'open-factory/runs.json',
  },
  'services/projects/project-chat-defaults.ts': {
    step: 'last used models',
    place: 'project-chat-last-used.json',
  },
  'services/projects/proposed-change-service.ts': {
    step: 'proposed changes',
    place: 'proposed-changes.json',
  },
  'services/projects/project-creation-service.ts': {
    step: 'creation request',
    place: 'project-creation-requests/',
  },
  'services/pull-requests/pull-request-feedback-store.ts': {
    step: 'pull request reviews',
    place:
      'pull-request-feedback/pull-request-feedback.sqlite#project_defaults',
  },
  'services/projects/project-room-store.ts': {
    step: 'channels',
    place: 'security/project-rooms.sqlite#project_room_messages',
  },
  'services/projects/task-room-attachments.ts': {
    step: 'channels',
    place: 'project-room-attachments/',
  },
  'services/projects/project-room-agent-module.ts': {
    step: 'channels',
    test: 'services/projects/project-room-deletion.test.ts',
  },
  'services/projects/project-room-coordinator-store.ts': {
    step: 'channels',
    test: 'services/projects/project-room-deletion.test.ts',
  },
  'services/projects/project-room-replica.ts': {
    step: 'channels',
    test: 'services/projects/project-room-deletion.test.ts',
    calls: 'stageReplica(',
  },
  'services/projects/project-membership-store.ts': {
    step: 'members',
    place: 'security/project-membership.sqlite#project_invitations',
  },
  'services/projects/project-member-joins.ts': {
    step: 'members',
    place: 'security/project-membership.sqlite#project_member_joins',
  },
  'services/projects/project-shared-task-store.ts': {
    step: 'members',
    test: 'services/projects/project-membership-deletion.test.ts',
    calls: 'sharedTasks.share(',
  },
};

/** The places to look at for these steps, or for all of them. */
export function deletionPlaces(
  { id, slug }: { id: string; slug: string },
  steps?: readonly string[],
): string[] {
  return Object.values(GOES).flatMap((entry) =>
    'place' in entry && (!steps || steps.includes(entry.step))
      ? [entry.place.replace('{id}', id).replace('{slug}', slug)]
      : [],
  );
}
