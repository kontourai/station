/**
 * #5869: every tool an Agent can call to reach another chat is classified
 * against the held automation chat. Each Station Control tool (the policy
 * table that is Station Control's dispatch table, the `station-knowledge`
 * tools included), each route of `DISPATCH_ROUTES`, and each outside-agent
 * catalog tool is listed below, either as asking the hold, with the source
 * file where it is asked, or as exempt, with the reason.
 *
 * An unclassified tool or route fails with what to decide. A row that asks
 * the hold is checked mechanically: its file must call the hold (one of
 * `HOLD_MARKERS`), and a hold injected by the runtime must be passed where
 * `runtime-routes.ts` composes it (`wired`).
 *
 * What this does not prove: that the named route (rather than another in
 * the same file) asks the hold, that it asks it at the right point, or that
 * an exempt reason is true. Those are the behavior tests' job
 * (`runtime-routes-automation-chat-hold.test.ts` and the route suites named
 * in the PR). A tool registered outside the policy table, or an outside
 * catalog name added in a form other than the literals read below, is not
 * seen.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { createSelectedStationControlMcpServer } from '../../tools/station-control-mcp-server.js';
import {
  DISPATCH_ROUTES,
  STATION_CONTROL_TOOL_POLICY,
} from '../../tools/station-control-policy.js';
import { STATION_TOOL_FAMILY_MEMBERS } from '../../tools/station-control-tool-families.js';

// Anchored to this file so the path-read pin scanner can resolve them.
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(`${REPO_ROOT}${path}`, 'utf8');

/** A source file asks the hold when it calls one of these. */
const HOLD_MARKERS =
  /automationChatHeldFromRequest|automationChatSendsOutside|automationChatCallerStartsOutside|automationChatHold\??\.(heldFrom|sendsOutside|callerHeld|forConversation|forSession)|heldSessionRead\(|heldAfterOwnRead\(|heldCallerSendsOutside\(|heldTurnWriteRefusal\(|heldFromRequest\(|heldCallerStartsOutside\?*\.?\(|deps\.heldFrom|isHeldFromRequest|heldFrom\(/;

type Row =
  | {
      /** The file that asks the hold for this tool or route. */
      readonly asks: string;
      /** A literal `runtime-routes.ts` must contain to pass the hold in. */
      readonly wired?: string;
    }
  | { readonly exempt: string };

const ORCHESTRATION = 'src-server/routes/orchestration/orchestration.ts';
const TASKS = 'src-server/routes/orchestration/tasks.ts';
const SESSION_CONTROL =
  'src-server/routes/orchestration/session-agent-control.ts';
const CONVERSATIONS = 'src-server/routes/chat/conversations.ts';
const REFERENCE_READ = 'src-server/routes/chat/conversation-reference-read.ts';
const SCHEDULER = 'src-server/routes/operations/scheduler.ts';

const asks = (file: string, wired?: string): Row =>
  wired ? { asks: file, wired } : { asks: file };
const exempt = (reason: string): Row => ({ exempt: reason });

/** Reasons, so a row says which kind of exemption it is. */
const NO_CHAT =
  'returns no chat content and sends no work into a chat (Station, Project, catalog or device records)';
const STATE_ONLY =
  'state only: ids, titles, states and counts, which the hold leaves visible';
const OWN_ONLY = "the caller's own conversation, Session or Task only";
const PERSON_APPROVES =
  "the caller's own conversation; what it proposes exists only once a person approves it";

/** Every Station Control tool. */
const STATION_CONTROL_TOOLS: Record<string, Row> = {
  // Devices, agents, skills, appearance, personal boards.
  request_device_agent_access: exempt(NO_CHAT),
  device_list: exempt(NO_CHAT),
  device_open: exempt(NO_CHAT),
  device_screenshot: exempt(NO_CHAT),
  device_capture_to_task: exempt(NO_CHAT),
  device_logs: exempt(NO_CHAT),
  device_record_to_task: exempt(NO_CHAT),
  device_install_app: exempt(NO_CHAT),
  device_launch_app: exempt(NO_CHAT),
  device_terminate_app: exempt(NO_CHAT),
  device_open_url: exempt(NO_CHAT),
  device_snapshot: exempt(NO_CHAT),
  device_input: exempt(NO_CHAT),
  device_close: exempt(NO_CHAT),
  // Computer access: one operator-approved native window, like a device.
  computer_request_access: exempt(NO_CHAT),
  computer_status: exempt(NO_CHAT),
  computer_screenshot: exempt(NO_CHAT),
  computer_act: exempt(NO_CHAT),
  list_agents: exempt(NO_CHAT),
  get_agent: exempt(NO_CHAT),
  create_agent: exempt(NO_CHAT),
  update_agent: exempt(NO_CHAT),
  delete_agent: exempt(NO_CHAT),
  list_skills: exempt(NO_CHAT),
  list_registry_skills: exempt(NO_CHAT),
  install_skill: exempt(NO_CHAT),
  uninstall_skill: exempt(NO_CHAT),
  update_skill: exempt(NO_CHAT),
  track_skill_run: exempt(NO_CHAT),
  record_skill_outcome: exempt(NO_CHAT),
  get_appearance: exempt(NO_CHAT),
  propose_appearance: exempt(NO_CHAT),
  list_personal_boards: exempt(NO_CHAT),
  get_personal_board: exempt(NO_CHAT),
  propose_personal_board: exempt(NO_CHAT),

  // Chats.
  list_conversations: exempt(STATE_ONLY),
  get_conversation_messages: asks(CONVERSATIONS),
  read_conversation: asks(REFERENCE_READ),
  delete_conversation: asks(CONVERSATIONS),
  fork_conversation: asks(CONVERSATIONS),
  // `conversation-work-search.ts` admits each hit through the read admission.
  search_conversations: asks(REFERENCE_READ),
  list_active_work: exempt(STATE_ONLY),
  search_sessions: asks('src-server/routes/search.ts'),
  rename_session: asks('src-server/routes/chat/agent-conversation-title.ts'),
  settle_conversation: exempt(
    "state only: the person's own Open or Settled mark for a conversation; sends no work and returns no content",
  ),
  board_pin: exempt(STATE_ONLY),
  board_unpin: exempt(STATE_ONLY),
  board_move: exempt(STATE_ONLY),
  board_read: exempt(STATE_ONLY),

  // Independent review.
  run_independent_review: asks(
    'src-server/routes/evidence/reviews.ts',
    'heldCallerStartsOutside: (c) =>',
  ),
  get_review_request: exempt(
    'review evidence of a git range; a held chat’s Agent starts no review',
  ),
  list_review_receipts: exempt(
    'review evidence of a git range; a held chat’s Agent starts no review',
  ),
  get_review_receipt: exempt(
    'review evidence of a git range; a held chat’s Agent starts no review',
  ),

  // Automations, scheduler, wake-ups and proposals.
  list_automation_sources: exempt(STATE_ONLY),
  list_automation_rules: exempt(STATE_ONLY),
  list_automation_deliveries: exempt(STATE_ONLY),
  list_automation_episodes: exempt(STATE_ONLY),
  // The job's state and schedule stay listed; a run that landed in a held
  // chat is left out of the run reads (`/api/runs`, its read and output).
  list_jobs: asks(
    'src-server/routes/automation-chat-held-refusal.ts',
    'scheduleRunHeldFromRequest(automationChatHold',
  ),
  add_job: asks(SCHEDULER, 'heldCallerStartsOutside: (c, target) =>'),
  update_job: asks(SCHEDULER, 'heldCallerStartsOutside: (c, target) =>'),
  run_job: asks(SCHEDULER, 'heldCallerStartsOutside: (c, target) =>'),
  enable_job: asks(SCHEDULER, 'heldCallerStartsOutside: (c, target) =>'),
  disable_job: exempt('stops work; returns no chat content'),
  delete_job: exempt('stops work; returns no chat content'),
  list_scheduler_providers: exempt(NO_CHAT),
  get_scheduler_stats: exempt(STATE_ONLY),
  get_scheduler_status: exempt(STATE_ONLY),
  preview_schedule: exempt(NO_CHAT),
  get_job_logs: asks(
    SCHEDULER,
    'heldConversationFromRequest: (c, conversationId) =>',
  ),
  coordinator_picture_read: exempt(OWN_ONLY),
  coordinator_picture_update: exempt(OWN_ONLY),
  schedule_wake_up: exempt(OWN_ONLY),
  list_wake_ups: exempt(OWN_ONLY),
  cancel_wake_up: exempt(OWN_ONLY),
  propose_job: exempt(PERSON_APPROVES),
  propose_automation_source: exempt(PERSON_APPROVES),
  propose_automation_rule: exempt(PERSON_APPROVES),
  list_automation_proposals: exempt(OWN_ONLY),
  terminal_run: exempt(OWN_ONLY),
  terminal_read: exempt(OWN_ONLY),

  // System, logs, monitoring, setup.
  system_status: exempt(NO_CHAT),
  list_models: exempt(NO_CHAT),
  // The log can carry conversation text (redaction removes secrets, not
  // text); the person's approval of each read, with that warning, is the
  // control, as for a proposal the person confirms.
  read_logs: exempt(
    'server log; an Agent reads it only after the person approves that read in chat, and the approval says it may contain conversation content',
  ),
  read_monitoring_events: asks(
    'src-server/routes/operations/monitoring.ts',
    'heldFromRequest: (request, sessionId) =>',
  ),
  storage_report: exempt(NO_CHAT),
  get_troubleshoot_playbook: exempt(NO_CHAT),
  draft_troubleshoot_report: exempt(NO_CHAT),
  list_engine_setup: exempt(NO_CHAT),
  open_engine_setup: exempt(NO_CHAT),
  navigate_to: exempt(NO_CHAT),
  workload_status: exempt(STATE_ONLY),

  // Projects.
  list_projects: exempt(NO_CHAT),
  get_project: exempt(NO_CHAT),
  list_project_layouts: exempt(NO_CHAT),
  list_walkthroughs: exempt(
    'Project videos a person uploaded; no chat content',
  ),
  get_walkthrough: exempt('Project videos a person uploaded; no chat content'),
  list_project_library: exempt(NO_CHAT),
  read_project_library_file: exempt(NO_CHAT),
  list_project_notes: exempt(NO_CHAT),
  read_project_note: exempt(NO_CHAT),
  remember_project_note: exempt(NO_CHAT),
  forget_project_note: exempt(NO_CHAT),

  // Dispatch: each of these can reach every route of `DISPATCH_ROUTES`,
  // classified below.
  send_message: asks(ORCHESTRATION),
  list_delegation_environments: exempt(NO_CHAT),
  list_delegation_targets: exempt(NO_CHAT),
  list_delegated_tasks: asks(ORCHESTRATION),
  delegate_task: asks(ORCHESTRATION),
  get_task: asks(ORCHESTRATION),
  get_task_events: asks(ORCHESTRATION),
  continue_task: asks(ORCHESTRATION),
  respond_to_task_request: asks(ORCHESTRATION),
  interrupt_task: asks(ORCHESTRATION),

  // Session control and Project activity.
  send_to_session: asks(SESSION_CONTROL),
  cancel_coordination_subscription: exempt(OWN_ONLY),
  watch_pull_request: exempt(
    "reactive pull request event watch delivered only to the caller's own chat",
  ),
  watch_pull_request_status: exempt(
    "pull request status delivered to the caller's own chat",
  ),
  watch_workflow_run: exempt(
    "reactive workflow run event watch delivered only to the caller's own chat",
  ),
  interrupt_session: asks(SESSION_CONTROL),
  wait_session: asks(SESSION_CONTROL),
  list_project_activity: exempt(STATE_ONLY),
  get_session_digest: asks(
    'src-server/routes/orchestration/session-project-activity.ts',
  ),
  claim_work: exempt(STATE_ONLY),
  renew_claim: exempt(STATE_ONLY),
  release_claim: exempt(STATE_ONLY),

  // Environments, configuration, usage.
  create_ssh_environment: exempt(NO_CHAT),
  get_ssh_environment: exempt(NO_CHAT),
  connect_ssh_environment: exempt(NO_CHAT),
  disconnect_ssh_environment: exempt(NO_CHAT),
  remove_ssh_environment: exempt(NO_CHAT),
  get_config: exempt(NO_CHAT),
  update_config: exempt(NO_CHAT),
  get_usage: exempt(STATE_ONLY),
  get_achievements: exempt(STATE_ONLY),

  // Knowledge (`station-knowledge`).
  reindex_knowledge: exempt('rebuilds the index; returns counts only'),
  search_knowledge: asks(
    'src-server/knowledge-store/adapters/conversation-store.ts',
    'runWithRequestHoldFilter(',
  ),
  list_knowledge_roots: exempt(NO_CHAT),
  list_project_s3_sources: exempt(NO_CHAT),
  list_project_s3_objects: exempt(NO_CHAT),
  read_project_s3_object: exempt(NO_CHAT),
  list_knowledge_records: asks(
    'src-server/knowledge-store/adapters/conversation-store.ts',
    'runWithRequestHoldFilter(',
  ),
  get_knowledge_record: asks(
    'src-server/knowledge-store/adapters/conversation-store.ts',
    'runWithRequestHoldFilter(',
  ),
  add_knowledge_record: exempt('writes a new record; returns none of a chat'),
  migrate_knowledge: exempt(NO_CHAT),

  // Integrations, providers, plugins.
  list_integrations: exempt(NO_CHAT),
  get_integration: exempt(NO_CHAT),
  create_integration: exempt(NO_CHAT),
  delete_integration: exempt(NO_CHAT),
  list_registry_integrations: exempt(NO_CHAT),
  install_registry_integration: exempt(NO_CHAT),
  list_providers: exempt(NO_CHAT),
  create_provider: exempt(NO_CHAT),
  list_plugins: exempt(NO_CHAT),
  install_plugin: exempt(NO_CHAT),
  propose_plugin_install: exempt(NO_CHAT),
  validate_plugin: exempt(NO_CHAT),
  check_plugin_updates: exempt(NO_CHAT),
  update_plugin: exempt(NO_CHAT),
  remove_plugin: exempt(NO_CHAT),

  // Answers, basis, inventory.
  get_answer_assessment_target: asks(ORCHESTRATION),
  publish_answer_assessment: asks(ORCHESTRATION),
  remove_answer_assessment: asks(ORCHESTRATION),
  get_basis: asks(ORCHESTRATION),
  get_task_basis: asks(TASKS),
  get_session_inventory: exempt(
    'names only (attachment and tool names, output items, child Session ids), which the design lists as not held',
  ),

  // Pull requests and the caller's own Task.
  read_pull_request_guide: exempt(NO_CHAT),
  write_pull_request_guides: exempt(NO_CHAT),
  declare_pull_request: exempt(OWN_ONLY),
  declare_file: exempt(OWN_ONLY),
  get_task_brief: asks(
    'src-server/services/projects/task-brief-source.ts',
    'automationChatHoldForBrief.current',
  ),
  task_summary_update: exempt(OWN_ONLY),
  task_record: exempt(OWN_ONLY),
  task_thread_list: exempt(OWN_ONLY),
  task_thread_reply: exempt(OWN_ONLY),
  task_thread_resolve: exempt(OWN_ONLY),
  html_render: exempt(OWN_ONLY),
  html_preview: exempt(OWN_ONLY),
  notify_user: exempt(OWN_ONLY),
};

/** Every route the dispatch-family tools reach (`DISPATCH_ROUTES`). */
const DISPATCH_ROUTE_ROWS: Record<string, Row> = {
  'GET /api/connections/agents': exempt(NO_CHAT),
  'GET /api/connections/:id': exempt(NO_CHAT),
  'GET /api/agents': exempt(NO_CHAT),
  'GET /api/agents/:id': exempt(NO_CHAT),
  'GET /api/projects/:slug': exempt(NO_CHAT),
  'POST /api/orchestration/chat': asks(ORCHESTRATION),
  'POST /api/orchestration/chat/delegated': asks(ORCHESTRATION),
  'POST /api/orchestration/chat/background': asks(ORCHESTRATION),
  'POST /api/orchestration/chat/:conversationId/continue': asks(ORCHESTRATION),
  'POST /api/orchestration/delegations': asks(ORCHESTRATION),
  'GET /api/orchestration/delegations': exempt(
    'state only: the open request text is left out of list items',
  ),
  'GET /api/orchestration/delegations/:taskId': asks(ORCHESTRATION),
  'GET /api/orchestration/delegations/:taskId/events': asks(ORCHESTRATION),
  'POST /api/orchestration/delegations/:taskId/continue': asks(ORCHESTRATION),
  'POST /api/orchestration/delegations/:taskId/interrupt': asks(ORCHESTRATION),
  'POST /api/orchestration/commands': asks(ORCHESTRATION),
  'GET /api/orchestration/sessions/read-model': exempt(STATE_ONLY),
  'GET /api/orchestration/sessions/:threadId': asks(ORCHESTRATION),
  'GET /api/orchestration/sessions/:threadId/event-page': asks(ORCHESTRATION),
};

/** Every outside-agent catalog tool (`services/outside-agent`). */
const OUTSIDE_CATALOG_ROWS: Record<string, Row> = {
  list_projects: exempt(NO_CHAT),
  get_project: exempt(NO_CHAT),
  list_project_layouts: exempt(NO_CHAT),
  list_agents: exempt(NO_CHAT),
  get_agent: exempt(NO_CHAT),
  list_models: exempt(NO_CHAT),
  list_skills: exempt(NO_CHAT),
  list_registry_skills: exempt(NO_CHAT),
  list_registry_integrations: exempt(NO_CHAT),
  list_active_work: asks('src-server/services/outside-agent/work-admission.ts'),
  list_project_activity: asks(
    'src-server/services/outside-agent/work-admission.ts',
  ),
  search_conversations: asks(
    'src-server/services/outside-agent/work-admission.ts',
  ),
};

/** The outside catalog's names, read from its two sources' literals. */
function outsideCatalogNames(): string[] {
  const dispatch = read('src-server/services/outside-agent/mcp-dispatch.ts');
  const catalog = read('src-server/services/outside-agent/catalog.ts');
  const initial = /const catalog = new Set\(\[([^\]]*)\]\)/.exec(dispatch);
  const projections = /const projections = \{([\s\S]*?)\n\};/.exec(catalog);
  expect(initial, 'mcp-dispatch.ts no longer seeds `catalog`').not.toBeNull();
  expect(projections, 'catalog.ts no longer has `projections`').not.toBeNull();
  return [
    ...new Set([
      ...[...initial![1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!),
      ...[...dispatch.matchAll(/catalog\.add\('([a-z_]+)'\)/g)].map(
        (m) => m[1]!,
      ),
      ...[...projections![1]!.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]!),
    ]),
  ].sort();
}

function knowledgeServerNames(): string[] {
  const names: string[] = [];
  createSelectedStationControlMcpServer(
    undefined,
    (name) => names.push(name),
    'station-knowledge',
  );
  return names;
}

const DECIDE =
  'Decide whether it can return a held automation chat’s content to another chat’s Agent, or let a held chat’s Agent send or start work outside its chat. If so, ask the hold in its route (see `routes/automation-chat-held-refusal.ts`) and list it as `asks(<file>)`; if not, list it as `exempt(<reason>)`.';

function unclassified(names: Iterable<string>, rows: Record<string, Row>) {
  return [...names].filter((name) => !Object.hasOwn(rows, name)).sort();
}

function stale(names: Iterable<string>, rows: Record<string, Row>) {
  const present = new Set(names);
  return Object.keys(rows)
    .filter((name) => !present.has(name))
    .sort();
}

function unproven(rows: Record<string, Row>) {
  const runtime = read('src-server/runtime/routes/runtime-routes.ts');
  const failures: string[] = [];
  for (const [name, row] of Object.entries(rows)) {
    if (!('asks' in row)) continue;
    if (!HOLD_MARKERS.test(read(row.asks)))
      failures.push(`${name}: ${row.asks} asks no hold`);
    if (row.wired && !runtime.includes(row.wired))
      failures.push(`${name}: runtime-routes.ts does not pass ${row.wired}`);
  }
  return failures;
}

describe('every tool that reaches a chat is classified against the held automation chat (#5869)', () => {
  test('each Station Control tool, the station-knowledge tools included', () => {
    const tools = Object.keys(STATION_CONTROL_TOOL_POLICY);
    expect(tools.length).toBeGreaterThan(150);
    expect(
      unclassified(tools, STATION_CONTROL_TOOLS),
      `Classify these Station Control tools in STATION_CONTROL_TOOLS. ${DECIDE}`,
    ).toEqual([]);
    expect(
      stale(tools, STATION_CONTROL_TOOLS),
      'These rows name no Station Control tool; remove them.',
    ).toEqual([]);
    const knowledge = [
      ...knowledgeServerNames(),
      ...STATION_TOOL_FAMILY_MEMBERS.Knowledge,
    ];
    expect(knowledge.length).toBeGreaterThan(5);
    expect(
      unclassified(knowledge, STATION_CONTROL_TOOLS),
      `Classify these knowledge tools in STATION_CONTROL_TOOLS. ${DECIDE}`,
    ).toEqual([]);
  });

  test('each route of DISPATCH_ROUTES', () => {
    const routes = DISPATCH_ROUTES.map(
      (route) => `${route.method} ${route.path}`,
    );
    expect(routes.length).toBeGreaterThan(10);
    expect(
      unclassified(routes, DISPATCH_ROUTE_ROWS),
      `Classify these dispatch routes in DISPATCH_ROUTE_ROWS. ${DECIDE}`,
    ).toEqual([]);
    expect(
      stale(routes, DISPATCH_ROUTE_ROWS),
      'These rows name no dispatch route; remove them.',
    ).toEqual([]);
  });

  test('each outside-agent catalog tool', () => {
    const names = outsideCatalogNames();
    expect(names.length).toBeGreaterThan(8);
    expect(
      unclassified(names, OUTSIDE_CATALOG_ROWS),
      `Classify these outside-agent tools in OUTSIDE_CATALOG_ROWS. ${DECIDE}`,
    ).toEqual([]);
    expect(
      stale(names, OUTSIDE_CATALOG_ROWS),
      'These rows name no outside-agent tool; remove them.',
    ).toEqual([]);
  });

  test('a row that asks the hold names a file that asks it, wired where the runtime injects it', () => {
    expect(
      [
        ...unproven(STATION_CONTROL_TOOLS),
        ...unproven(DISPATCH_ROUTE_ROWS),
        ...unproven(OUTSIDE_CATALOG_ROWS),
      ],
      'Each `asks` row must name the file that calls the hold.',
    ).toEqual([]);
  });
});
