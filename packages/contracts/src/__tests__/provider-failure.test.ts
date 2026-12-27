import { describe, expect, it } from 'vitest';
import {
  PROVIDER_FAILURE_KINDS,
  PROVIDER_FAILURE_RETRYABLE,
  type ProviderFailureKind,
  sessionFailureClassification,
} from '../provider-failure.js';

// Independent wire expectations: changing a mapping or its retry semantics is
// a contract decision, even when the replacement is another valid kind.
const expected: ReadonlyArray<readonly [string, ProviderFailureKind, boolean]> =
  [
    ['async_event_queue_consumer_conflict', 'conflict', false],
    ['foreground_invocation_unavailable', 'conflict', false],
    ['delegation_attempt_capacity', 'busy', true],
    ['delegation_attempt_indeterminate', 'indeterminate', false],
    ['create_request_capacity', 'busy', true],
    ['create_request_conflict', 'conflict', false],
    ['create_request_indeterminate', 'indeterminate', false],
    ['continuation_place_refused', 'input_unsupported', false],
    ['SESSION_START_INDETERMINATE', 'indeterminate', false],
    ['delegation_files_unsupported', 'input_unsupported', false],
    ['delegation_files_duplicate_name', 'input_unsupported', false],
    ['delegation_files_count', 'input_unsupported', false],
    ['delegation_files_size', 'input_unsupported', false],
    ['delegation_files_invalid_name', 'input_unsupported', false],
    ['delegation_files_invalid_data', 'input_unsupported', false],
    ['delegation_files_ref_invalid', 'input_unsupported', false],
    ['delegation_files_unavailable', 'unavailable', true],
    ['delegation_files_start_refused', 'provider_error', false],
    ['delegation_files_turn_refused', 'provider_error', false],
    ['delegation_files_outcome_unknown', 'indeterminate', false],
    ['delegation_files_cleanup_failed', 'provider_error', false],
    ['attachment_unavailable', 'input_unsupported', false],
    ['stage_not_found', 'input_unsupported', false],
    ['stage_expired', 'input_unsupported', false],
    ['stage_forbidden', 'permission_denied', false],
    ['stage_grant_invalid', 'permission_denied', false],
    ['stage_cancelled', 'cancelled', false],
    ['stage_incomplete', 'input_unsupported', false],
    ['stage_invalid_upload', 'input_unsupported', false],
    ['stage_capacity', 'busy', true],
    ['continuation_engine_not_ready', 'unavailable', true],
    ['feature_preview_disabled', 'unavailable', true],
    // A hosted Station never offers the engine (Copilot SDK graduated).
    ['engine_not_offered', 'unavailable', true],
    ['adoption_continuation_in_progress', 'busy', true],
    ['agents_refreshing', 'busy', true],
    ['continuation_source_active', 'busy', true],
    ['conversation_handoff_predecessor_busy', 'busy', true],
    ['session_configuration_replaced', 'busy', true],
    ['turn_start_held', 'busy', true],
    ['turn_start_busy', 'busy', true],
    ['conversation_predecessor_engine_live', 'busy', true],
    ['turn_start_held_until_restart', 'conflict', false],
    ['peer_conversation_handoff_refused', 'conflict', false],
    ['peer_conversation_handoff_access_refused', 'permission_denied', false],
    ['peer_conversation_handoff_pairing_required', 'permission_denied', false],
    ['paired_station_required', 'permission_denied', false],
    ['conversation_import_deleted', 'session_gone', false],
    ['conversation_checkpoint_missing', 'conflict', false],
    ['acp-approval-takeover-failed', 'warning', false],
    ['acp-transport-closed', 'unavailable', true],
    ['acp_approval_governance_refused', 'permission_denied', false],
    ['acp_resume_configuration_changed', 'conflict', false],
    ['approval-escalation-requires-restart', 'warning', false],
    ['approval-full-access-not-granted', 'permission_denied', false],
    ['attachment_disk_low', 'conflict', false],
    ['attachment_input_unsupported', 'input_unsupported', false],
    ['attachment_limit_reached', 'conflict', false],
    ['authentication_rate_limited', 'rate_limited', true],
    ['client_protocol_invalid', 'input_unsupported', false],
    ['client_protocol_unsupported', 'input_unsupported', false],
    ['client_turn_in_flight', 'busy', true],
    ['client_turn_input_conflict', 'conflict', false],
    ['inbox_key_conflict', 'conflict', false],
    ['client_turn_input_unsupported', 'input_unsupported', false],
    ['invalid_client_observation', 'input_unsupported', false],
    ['person-authored-turn-required', 'permission_denied', false],
    ['client_turn_settled', 'conflict', false],
    ['confined_full_access_unavailable', 'permission_denied', false],
    ['confined_network_denied', 'permission_denied', false],
    ['confinement_mechanism_unavailable', 'permission_denied', false],
    ['confinement_not_observed', 'permission_denied', false],
    ['confinement_workspace_incompatible', 'permission_denied', false],
    [
      'continuation_workspace_corrupt_worktree_binding',
      'input_unsupported',
      false,
    ],
    ['continuation_workspace_different_project', 'input_unsupported', false],
    ['continuation_workspace_direct_mismatch', 'input_unsupported', false],
    [
      'continuation_workspace_project_context_missing',
      'input_unsupported',
      false,
    ],
    ['continuation_workspace_unbound', 'input_unsupported', false],
    ['continuation_workspace_worktree_gone', 'input_unsupported', false],
    ['continuation_workspace_worktree_moved', 'input_unsupported', false],
    ['conversation-context-unavailable', 'conflict', false],
    ['conversation_fork_invalid_request', 'input_unsupported', false],
    ['conversation_fork_source_not_found', 'session_gone', false],
    ['conversation_fork_target_unavailable', 'input_unsupported', false],
    ['conversation_fork_caller_unresolved', 'auth', false],
    ['conversation_fork_history_unavailable', 'unavailable', true],
    ['conversation_fork_history_too_large', 'input_unsupported', false],
    ['conversation_fork_turn_incomplete', 'input_unsupported', false],
    ['conversation_fork_source_agent_mismatch', 'conflict', false],
    ['conversation_fork_idempotency_conflict', 'conflict', false],
    ['conversation_handoff_idempotency_conflict', 'conflict', false],
    ['conversation_handoff_awaiting_target', 'conflict', false],
    ['conversation_handoff_session_changed', 'conflict', false],
    ['conversation_handoff_context_change_pending', 'conflict', false],
    ['engine-credential-profile-unsupported', 'input_unsupported', false],
    ['engine-decision-not-sent', 'warning', false],
    ['engine-decision-unacknowledged', 'warning', false],
    ['engine-memory-exhausted', 'engine_crashed', true],
    ['engine-session-binding-dead', 'session_gone', false],
    ['engine-turn-failed', 'provider_error', false],
    ['engine_proxy_unavailable', 'provider_error', false],
    ['engine-sign-in-required', 'auth', false],
    ['execution_credential_changed', 'conflict', false],
    ['execution_engine_changed', 'conflict', false],
    ['foreground_message_indeterminate', 'indeterminate', false],
    ['managed-policy-capability-disabled', 'permission_denied', false],
    ['managed-policy-engine-refused', 'permission_denied', false],
    ['managed-policy-remote-clients', 'permission_denied', false],
    ['managed-policy-updates-refused', 'permission_denied', false],
    ['mcp_sign_in_required', 'auth', false],
    ['model-override-unsupported', 'input_unsupported', false],
    ['model_not_advertised', 'model_unavailable', false],
    ['model_provider_ambiguous', 'model_unavailable', false],
    ['muse-approval-decide-failed', 'warning', false],
    ['muse-approval-expired', 'warning', false],
    ['muse-approval-mode-not-applied', 'warning', false],
    ['muse-exit-without-terminal', 'engine_crashed', true],
    ['muse-held-turn-unfinished', 'warning', false],
    ['muse-lingering-child-reaped', 'warning', false],
    ['muse-model-retry-scheduled', 'warning', false],
    ['muse-model-route-unserved', 'warning', false],
    ['muse-sandbox-unavailable', 'warning', false],
    ['muse-serve-host-exited', 'engine_crashed', true],
    ['muse-serve-schema-unverified-compatible', 'warning', false],
    ['muse-serve-stop-unconfirmed', 'warning', false],
    ['muse-serve-unavailable', 'warning', false],
    ['muse-spawn-failed', 'unavailable', true],
    ['muse-terminal-not-completed', 'provider_error', false],
    ['muse-turn-idle-timeout', 'timeout', true],
    ['muse-turn-timeout', 'timeout', true],
    ['opencode_serve_denied_path', 'permission_denied', false],
    ['muse_turn_slot_releasing', 'busy', true],
    ['principal_unresolved', 'auth', false],
    ['project_held', 'conflict', false],
    ['project_identity_not_prepared', 'input_unsupported', false],
    ['project_setup_unfinished', 'conflict', false],
    // #5065: a full Project memory is a state refusal, like project_held.
    ['project_memory_full', 'conflict', false],
    ['project_room_disk_low', 'conflict', false],
    ['project_room_files_unavailable', 'unavailable', true],
    ['project_room_forbidden', 'permission_denied', false],
    ['project_room_project_not_found', 'input_unsupported', false],
    ['provider-plan-quota-exhausted', 'quota_exhausted', false],
    ['provider_model_unavailable', 'model_unavailable', false],
    ['sandbox_unavailable', 'permission_denied', false],
    ['step_engine_unsupported', 'input_unsupported', false],
    ['provider_session_start_failed', 'unavailable', true],
    ['provider_session_starting', 'busy', true],
    ['provider_turn_in_progress', 'busy', true],
    ['resource_engine_start_cancelled', 'cancelled', false],
    ['resource_engine_start_capacity', 'busy', true],
    ['session-reattach-conflict', 'conflict', false],
    ['session_ended', 'session_gone', false],
    ['managed-policy-approval-ceiling', 'permission_denied', false],
    ['managed_setting_locked', 'permission_denied', false],
    ['session_recovery_failed', 'unavailable', true],
    ['session_start_in_flight', 'busy', true],
    ['transcript-line-skipped', 'warning', false],
    ['workload-command-oom-killed', 'warning', false],
    ['workload-memory-pressure', 'warning', false],
    ['workload-memory-pressure-cleared', 'warning', false],
    ['worktree_unavailable', 'permission_denied', false],
    ['parallel_writer_refused', 'permission_denied', false],
    ['tool_not_allowed', 'permission_denied', false],
  ];

describe('provider failure wire contract', () => {
  it.each(expected)(
    '%s stays %s with retryable=%s',
    (code, kind, retryable) => {
      const mapping: Readonly<Record<string, ProviderFailureKind>> =
        PROVIDER_FAILURE_KINDS;
      const actualKind = mapping[code];
      expect({
        kind: actualKind,
        retryable:
          actualKind === undefined
            ? undefined
            : PROVIDER_FAILURE_RETRYABLE[actualKind],
      }).toEqual({ kind, retryable });
    },
  );

  it('pins every mapped diagnostic, including non-exported legacy codes', () => {
    expect(Object.keys(PROVIDER_FAILURE_KINDS).sort()).toEqual(
      expected.map(([code]) => code).sort(),
    );
  });
});

describe('sessionFailureClassification', () => {
  it('keeps only the known kind and absolute retry instant', () => {
    const retryAfter = '2026-12-08T00:33:59+02:00';
    expect(
      sessionFailureClassification({
        kind: 'rate_limited',
        retryAfter,
        failurePhase: 'failed',
        retryable: true,
      }),
    ).toEqual({ kind: 'rate_limited', retryAfter });
  });

  it.each([
    '17',
    'Jan 1 2027',
    '2026-12-08T00:33:59',
    '2026-14-07T00:00:00Z',
    '2026-02-30T00:00:00Z',
  ])('omits ambiguous or invalid time %s', (retryAfter) => {
    expect(
      sessionFailureClassification({ kind: 'rate_limited', retryAfter }),
    ).toEqual({ kind: 'rate_limited' });
  });
});
