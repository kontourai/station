/**
 * Classification completeness for the station-control tool surface
 * (S3 item 4, #2377 slice A): every tool the REAL MCP server registers has
 * exactly one entry in the station-control authority table
 * (`tools/station-control-policy.ts`), and the read-only / bounded-write /
 * mutating lists in runtime-control-tools.ts are derived from it. A new tool
 * that ships without an entry fails here (and would be gated as mutating by
 * the fail-safe default, and refused by the server guard, until it has one).
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  bareControlToolName,
  classifyControlTool,
  isClassifiedControlTool,
  SC_AUTO_APPROVED_SIDE_EFFECT_TOOLS,
  SC_AUTO_APPROVED_TOOLS,
  SC_MUTATING_TOOLS,
  SC_READ_ONLY_TOOLS,
} from '../../runtime/tools/runtime-control-tools.js';
import { stationControlToolCatalog } from '../station-control-mcp-server.js';
import { STATION_CONTROL_TOOL_POLICY } from '../station-control-policy.js';
import { stationKnowledgeToolCatalog } from '../station-knowledge-mcp-server.js';

/**
 * The PRODUCTION server factory (every registrar it composes, including the
 * Basis and session-inventory MCP App tools the old hand list missed).
 */
function registeredToolNames(): string[] {
  return [
    ...new Set(
      [...stationControlToolCatalog(), ...stationKnowledgeToolCatalog()].map(
        (tool) => tool.name,
      ),
    ),
  ];
}

beforeEach(() => vi.stubEnv('STATION_EXPERIMENTAL_S3_SOURCES', '1'));
afterEach(() => vi.unstubAllEnvs());

describe('station-control tool classification', () => {
  test('each catalog read owns its array and descriptors', () => {
    const tools = stationControlToolCatalog();
    const expected = structuredClone(tools);
    const first = tools.shift()!;
    first.name = 'changed';
    first.description = 'changed';
    first.readOnly = !first.readOnly;
    first.title = 'changed';
    first.group = 'changed';
    expect(stationControlToolCatalog()).toEqual(expected);
  });

  test('optional S3 tools follow the current setting only in Knowledge', () => {
    const control = stationControlToolCatalog();
    expect(control.some((tool) => tool.name.includes('_s3_'))).toBe(false);
    expect(stationKnowledgeToolCatalog().map((tool) => tool.name)).toContain(
      'list_project_s3_sources',
    );
    vi.stubEnv('STATION_EXPERIMENTAL_S3_SOURCES', '');
    expect(
      stationKnowledgeToolCatalog().some((tool) => tool.name.includes('_s3_')),
    ).toBe(false);
    expect(stationControlToolCatalog()).toEqual(control);
  });

  test('every registered tool is explicitly classified', () => {
    const names = registeredToolNames();
    expect(names.length).toBeGreaterThan(30);
    const unclassified = names.filter((name) => !isClassifiedControlTool(name));
    expect(unclassified).toEqual([]);
  });

  test('the authority table names exactly the registered tools: none missing, none stale', () => {
    const registered = registeredToolNames().sort();
    expect(Object.keys(STATION_CONTROL_TOOL_POLICY).sort()).toEqual(registered);
    // The two hand-list defects #2377 found, pinned by name.
    for (const stale of ['list_layouts', 'get_layout'])
      expect(isClassifiedControlTool(stale)).toBe(false);
    for (const read of ['get_basis', 'get_task_basis', 'get_session_inventory'])
      expect(classifyControlTool(read)).toBe('read-only');
  });

  test('bounded-write includes publishing and notify_user and spot-checked tools keep their class', () => {
    const names = registeredToolNames();
    const readOnly = names.filter(
      (name) => classifyControlTool(name) === 'read-only',
    );
    const boundedWrite = names.filter(
      (name) => classifyControlTool(name) === 'bounded-write',
    );
    const mutating = names.filter(
      (name) => classifyControlTool(name) === 'mutating',
    );
    // #2584: notify_user writes (one bounded inbox record), so it is not
    // labelled a reader; it is auto-approved as a bounded write.
    // #4003: task_summary_update and task_record write one bounded revision
    // or record version of the caller's own Task's memory.
    // #4138: task_thread_reply and task_thread_resolve append one review event
    // to a thread on the caller's own Task; they never delete or reopen.
    // #3994: terminal_run only records a request; a person approves each run.
    // #5065: remember_project_note appends one bounded note to the caller
    // Session's own Project memory; forget_project_note deletes one, so it
    // stays mutating.
    expect(boundedWrite).toEqual([
      'terminal_run',
      'notify_user',
      'html_render',
      'html_preview',
      'task_summary_update',
      'task_record',
      'remember_project_note',
      'task_thread_reply',
      'task_thread_resolve',
    ]);
    expect(SC_AUTO_APPROVED_TOOLS).toEqual([
      ...SC_READ_ONLY_TOOLS,
      'station-control_terminal_run',
      'station-control_task_summary_update',
      'station-control_task_record',
      'station-control_remember_project_note',
      'station-control_task_thread_reply',
      'station-control_task_thread_resolve',
      'station-control_html_render',
      'station-control_html_preview',
      'station-control_notify_user',
    ]);
    // Skill listing is a read, so it stays on the auto-approved list.
    expect(SC_AUTO_APPROVED_TOOLS).toContain('station-control_list_skills');
    expect(classifyControlTool('device_capture_to_task')).toBe('mutating');
    expect(SC_AUTO_APPROVED_TOOLS).not.toContain(
      'station-control_device_capture_to_task',
    );
    // Spot-check the contract: CRUD/install/dispatch are mutating. Most
    // list/get/navigate/status tools are read-only; delegation discovery is
    // gated because selecting an SSH environment may reconnect it.
    expect(mutating).toEqual(
      expect.arrayContaining([
        'create_agent',
        'update_agent',
        'delete_agent',
        'install_skill',
        'install_registry_integration',
        'install_plugin',
        // #2323 S5: they record a proposal (a durable write), so they are
        // not auto-approved as readers.
        'propose_plugin_install',
        'update_plugin',
        'remove_plugin',
        'add_job',
        'run_job',
        'update_config',
        'send_message',
        'list_delegation_targets',
        'list_delegated_tasks',
        'delegate_task',
        'get_task',
        'get_task_events',
        'continue_task',
        'respond_to_task_request',
        'interrupt_task',
        'update_skill',
        'track_skill_run',
        'record_skill_outcome',
        'run_independent_review',
        // #3161: a durable session record, so mutating, not a bounded write.
        'declare_pull_request',
        'declare_file',
      ]),
    );
    expect(readOnly).toEqual(
      expect.arrayContaining([
        'list_agents',
        'get_agent',
        'list_delegation_environments',
        'system_status',
        'navigate_to',
        'get_config',
        'get_review_request',
        'list_review_receipts',
        'get_review_receipt',
        'list_projects',
        // #2323 S1: validation reads the folder in place, writes nothing and
        // returns nothing an install can consume, so it needs no
        // platform-mutation approval.
        'validate_plugin',
      ]),
    );
  });

  test('no tool is listed in more than one of the three lists', () => {
    // `classifyControlTool` checks read-only, then bounded-write, then
    // mutating, so a name in two lists would silently take the first (more
    // permissive) class. Pin the lists themselves, not the classifier.
    const lists = [
      SC_READ_ONLY_TOOLS,
      SC_AUTO_APPROVED_SIDE_EFFECT_TOOLS,
      SC_MUTATING_TOOLS,
    ];
    const all = lists.flat();
    expect(new Set(all).size).toBe(all.length);
    expect(SC_READ_ONLY_TOOLS.length).toBeGreaterThan(10);
    expect(SC_MUTATING_TOOLS.length).toBeGreaterThan(10);
  });

  test('classification handles loader-prefixed names', () => {
    expect(classifyControlTool('stationKnowledge_listKnowledgeRoots')).toBe(
      'read-only',
    );
    expect(classifyControlTool('stationKnowledge_searchKnowledge')).toBe(
      'read-only',
    );
    expect(classifyControlTool('stationKnowledge_addKnowledgeRecord')).toBe(
      'mutating',
    );
    expect(SC_AUTO_APPROVED_TOOLS).toContain(
      'station-knowledge_list_knowledge_roots',
    );
    expect(classifyControlTool('station-control_create_agent')).toBe(
      'mutating',
    );
    expect(classifyControlTool('stationControl_create_agent')).toBe('mutating');
    expect(classifyControlTool('station-control_list_agents')).toBe(
      'read-only',
    );
    expect(bareControlToolName('stationControl_list_agents')).toBe(
      'list_agents',
    );
  });

  test('unknown station-control tool names classify as mutating (fail-safe)', () => {
    expect(classifyControlTool('station-control_brand_new_tool')).toBe(
      'mutating',
    );
    expect(isClassifiedControlTool('station-control_brand_new_tool')).toBe(
      false,
    );
  });
});
