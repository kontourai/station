import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  DELETED_WITH_CONVERSATION,
  KEPT_AFTER_DELETION,
} from '../conversation-deletion-store.js';
import { EventStore } from '../event-store.js';

const makeTempDir = trackTempDirs();

/** Cleared by `EventStore.deleteThread` or `deleteConversationLineageRows`. */
const CLEARED_BY_THE_EVENT_STORE = new Set([
  // In the archive's own file.
  'archive_threads',
  'coordinator_designations',
  'coordinator_picture',
  // The messages that wait, by `ThreadInboxStore.forget`.
  'monument_inbox_entries',
  'monument_meta',
  'orchestration_archived_ids',
  'orchestration_attachment_quota',
  'orchestration_attachment_refs',
  'orchestration_cancellation_fences',
  'orchestration_cascade_stop_custody',
  'orchestration_cascade_stop_intents',
  'orchestration_cascade_stop_results',
  'orchestration_child_steer_instructions',
  'orchestration_child_steer_keys',
  'orchestration_command_receipts',
  'orchestration_console_delivery_progress',
  'orchestration_context_seed_witnesses',
  'orchestration_coordinator_tools_restarts',
  'orchestration_conversation_context_boundaries',
  'orchestration_conversation_handoffs',
  'orchestration_conversation_history',
  'orchestration_conversation_history_quarantine',
  'orchestration_conversation_names',
  'orchestration_conversation_sessions',
  'orchestration_conversation_start_context',
  'orchestration_event_content',
  'orchestration_events',
  'orchestration_handoff_withdrawals',
  'orchestration_html_reply_pages',
  'orchestration_message_search',
  'orchestration_message_search_v2',
  'orchestration_message_search_v3',
  'orchestration_ownership_starts',
  'orchestration_prepared_turns',
  'orchestration_recovery_intents',
  'orchestration_request_state',
  'orchestration_retention',
  'orchestration_session_ownership',
  // By a trigger on its event's delete.
  'orchestration_session_parent_mentions',
  'orchestration_session_projection_facts',
  'orchestration_turn_boundaries',
  // By the thread's key.
  'orchestration_turn_dedup',
  'orchestration_turn_dedup_delete_permits',
  'orchestration_turn_dedup_expired',
  'orchestration_turn_provenance',
  'provider_session_state',
  'session_control_request_keys',
  'skill_experience_snapshots',
]);
const because = (reason: string, tables: readonly string[]) =>
  Object.fromEntries(tables.map((table) => [table, reason]));
/** Tables without a row about one chat, or without its words, each with why. */
const SAYS_NOTHING_OF_A_CHAT: Readonly<Record<string, string>> = {
  ...because('no words, and nothing that names a chat by itself', [
    'agent_job_proposal_claims',
    'agent_job_proposal_results',
    'automation_rule_session_starts_since',
    'coordinator_retries',
    'native_invocation_runs',
    'orchestration_conversation_history_upgrade',
    'orchestration_cursor_keys',
    'orchestration_event_store_backfill_progress',
    'orchestration_event_store_backfills',
    'orchestration_message_search_acp_backfill',
    'orchestration_message_search_backfill',
    'orchestration_message_search_backfill_v3',
    'orchestration_message_search_reply_backfill',
    'orchestration_runner_policy',
    'orchestration_stream_epoch',
    'orchestration_stream_identity',
    'orchestration_usage_export_state',
    'orchestration_usage_projection_checkpoint',
    'shared_compute_generations',
    'station_schema_upgrades',
    'station_session_inventory',
    'usage_limit_resume_choices',
  ]),
  ...because('a cursor over all chats', [
    'orchestration_conversation_project_progress',
    'orchestration_thread_content_migration',
  ]),
  ...because('a split nobody can make', [
    'orchestration_conversation_native_fork_effect',
  ]),
  ...because('a count only; its items name the chats', [
    'copied_chat_deletions',
  ]),
  ...because('event ids only', [
    'orchestration_declared_output_handle_uses',
    'orchestration_message_search_projection',
    'orchestration_message_search_projection_v3',
  ]),
  ...because('the engine’s sign-in', [
    'credential_profile_applications',
    'credential_profile_connection_locks',
  ]),
  ...because('Station’s own events, plugins and packages', [
    'operational_event_consumer_gaps',
    'operational_event_consumer_scopes',
    'operational_event_consumer_types',
    'operational_event_consumers',
    'operational_event_deliveries',
    'operational_event_delivery_receipts',
    'operational_event_identities',
    'operational_event_scopes',
    'operational_events',
    'package_mcp_admission_journal',
    'package_mcp_generation_history',
    'package_mcp_settled_effects',
    'package_plugin_activation_plans',
    // Identifies the host of a plugin change by machine and process namespace.
    'package_plugin_change_hosts',
    'package_plugin_trust_migration',
    'registry_trust_policy_decisions',
  ]),
  ...because('the Task’s record, which stays', [
    'flow_peer_assignments',
    'project_supervision_intents',
    'project_supervision_wakes',
    'project_task_room_activations',
    'project_task_room_agent_lifecycle_outbox',
    'project_task_room_live_recovery',
    'project_task_room_replica_files',
    'project_task_room_replica_receipts',
    'project_task_room_revision_evidence_heads',
    'project_task_room_revision_publication_outbox',
    'project_task_room_save_revisions_pending',
    'project_task_room_seal_state',
    'project_task_room_source_seals',
    'project_task_room_working_batches',
    'project_task_room_working_revisions',
    'project_task_room_working_states',
    'recorded_change_devices',
    'recorded_change_names',
    'recorded_histories_going',
    'recorded_people',
    'recorded_plans_given',
    'revision_evidence_receipts',
    'task_brief_answers',
    'task_learning_dismissals',
    'task_learning_promotions',
    'task_question_wake_acknowledgements',
    'task_question_wake_retries',
    'task_record_automation_marks',
    'task_record_versions',
    'task_summary_revisions',
    'task_write_back_attempts',
    'task_write_back_outcomes',
  ]),
  ...because('a Project’s move to another Station', [
    'home_transfer_room_bindings',
    'planned_home_admissions',
    'planned_home_control_sessions',
    'planned_home_owners',
    'planned_home_transfers',
  ]),
};

const SEARCH_PARTS = /_(config|content|data|docsize|idx)$/;

// A table may name a chat under any column, or inside a record, so none is
// judged by its columns: each is decided by hand, once.
test('every table of the chat database is decided: cleared, kept or not about a chat', () => {
  const path = join(
    makeTempDir('conversation-tables-'),
    'orchestration.sqlite',
  );
  const store = new EventStore(path);
  // These create their tables when they are first asked for.
  store.agentScheduleStore();
  store.automationProposalStore();
  store.contextCompactionStore();
  store.coordinatorStore();
  store.delegationResultStore();
  store.htmlReplyPages();
  store.peerDelegationAttemptStore();
  store.projectSupervisionStore();
  store.sessionControlRequestKeys();
  store.taskMemoryStore();
  store.taskReviewStore();
  store.taskWriteBackStore();
  store.threadInboxStore();
  store.usageLimitResumeChoices();
  store.worktreeOutputSettlementStore();
  store.close();
  const db = new DatabaseSync(path, { readOnly: true });
  let tables: Set<string>;
  try {
    tables = new Set(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
        .map(({ name }) => String(name)),
    );
  } finally {
    db.close();
  }
  expect(tables.size).toBeGreaterThan(100);
  // And any that a store of this folder would create and is not named above.
  const folder = join(import.meta.dirname, '..');
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.ts')))
    for (const [, name] of readFileSync(join(folder, file), 'utf8').matchAll(
      /CREATE TABLE IF NOT EXISTS ([a-z_]+)\s*\(/g,
    ))
      if (name) tables.add(name);
  const decided = new Set([
    ...CLEARED_BY_THE_EVENT_STORE,
    ...DELETED_WITH_CONVERSATION.map(({ table }) => table),
    ...Object.keys(KEPT_AFTER_DELETION),
    ...Object.keys(SAYS_NOTHING_OF_A_CHAT),
  ]);
  const undecided = [...tables].filter(
    (table) =>
      !decided.has(table) && !decided.has(table.replace(SEARCH_PARTS, '')),
  );
  expect(undecided.sort()).toEqual([]);
});
