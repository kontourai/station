import { STATION_ORCHESTRATION_SERVER_ID } from '@kontourai/station-contracts/agent';
import { stationOrchestrationAttachment } from '@kontourai/station-shared/mcp-tool-selection';
import { describe, expect, test } from 'vitest';
import {
  buildAgentPayload,
  buildAgentUpdatePayload,
  cloneableAgentFields,
  formFromAgent,
  isAgentFormDirty,
} from '../agentsViewUtils';
import {
  addStationTools,
  attachedServerIds,
  removeStationTools,
  stationToolsDraft,
  withStationToolsServer,
} from '../stationTools';
import { removeIntegration, selectIntegrationTools } from '../utils';

const ID = STATION_ORCHESTRATION_SERVER_ID;
const agent = (toolsConfig?: Record<string, unknown>) =>
  formFromAgent({
    slug: 'claude',
    name: 'Claude Code',
    execution: { agentConnectionId: 'claude' },
    ...(toolsConfig ? { toolsConfig } : {}),
  } as never);
/** What a save of this form would store, read as the server reads it. */
const stored = (form: ReturnType<typeof agent>) =>
  stationOrchestrationAttachment(buildAgentPayload(form).tools);

describe('Station tools in the Agent form', () => {
  test('an Agent nobody configured has it by default, and saving writes nothing about it', () => {
    const form = agent();
    expect(attachedServerIds(form)).toEqual([ID]);
    expect(buildAgentPayload(form).tools).toBeUndefined();
    expect(stored(form)).toMatchObject({
      attachment: 'default',
      everyTool: true,
    });
  });

  test('Remove is a draft change that saves the removal and nothing else', () => {
    const saved = agent({ mcpServers: ['docs'], available: ['docs_*'] });
    const form = removeStationTools(saved);
    expect(isAgentFormDirty(form, saved)).toBe(true);
    expect(attachedServerIds(form)).toEqual(['docs']);
    // The update carries the tools alone, checked against what was loaded.
    const update = buildAgentUpdatePayload(form, saved);
    expect(Object.keys(update).sort()).toEqual(['editorSave', 'tools']);
    expect((update as { tools?: unknown }).tools).toEqual({
      mcpServers: ['docs'],
      available: ['docs_*'],
      stationDefaults: false,
    });
    // On an Agent that authored no tool list, none is authored by removing.
    expect(buildAgentPayload(removeStationTools(agent())).tools).toEqual({
      stationDefaults: false,
    });
  });

  test('Remove drops the selection and approval rules written for it', () => {
    const form = removeStationTools(
      agent({
        mcpServers: ['docs'],
        available: ['docs_find', `${ID}_get_task`],
        askBeforeUse: [`mcp/${ID}/*`, 'mcp/docs/*'],
      }),
    );
    expect(buildAgentPayload(form).tools).toMatchObject({
      available: ['docs_find'],
      askBeforeUse: ['mcp/docs/*'],
      stationDefaults: false,
    });
  });

  test('Add attaches it with every tool, with an entry only where the list is narrow', () => {
    const open = addStationTools(agent({ stationDefaults: false }));
    expect(buildAgentPayload(open).tools).toEqual({ stationDefaults: true });
    expect(stored(open)).toMatchObject({
      attachment: 'attached',
      everyTool: true,
    });

    const narrow = addStationTools(
      agent({
        mcpServers: ['docs'],
        available: ['docs_find'],
        stationDefaults: false,
      }),
    );
    expect(buildAgentPayload(narrow).tools).toMatchObject({
      mcpServers: ['docs'],
      available: ['docs_find', `${ID}_*`],
      stationDefaults: true,
    });
    expect(stored(narrow).everyTool).toBe(true);
  });

  test('choosing tools writes entries like any server’s, and never a server list entry', () => {
    const form = withStationToolsServer(agent(), (draft) =>
      selectIntegrationTools(draft, ID, [
        `${ID}_get_task`,
        `${ID}_delegate_task`,
      ]),
    );
    expect(form.tools.mcpServers).toEqual([]);
    expect(form.tools.stationDefaults).toBeUndefined();
    expect(buildAgentPayload(form).tools).toEqual({
      available: [`${ID}_get_task`, `${ID}_delegate_task`],
    });
    expect(stored(form)).toMatchObject({
      attachment: 'default',
      tools: ['delegate_task', 'get_task'],
      everyTool: false,
    });
  });

  test('adding or removing another server in the editor keeps its tools', () => {
    const catalogs = {
      docs: [{ id: 'docs_find', name: 'find', toolName: 'find' }],
    };
    // An "every tool" list becomes per-server when a server is added. Without
    // counting Station tools as a server, it would be left with none.
    const added = withStationToolsServer(agent(), (draft) =>
      selectIntegrationTools(draft, 'docs', 'all', catalogs),
    );
    expect(added.tools.mcpServers).toEqual(['docs']);
    expect(added.tools.available).toEqual([`${ID}_*`, 'docs_*']);
    expect(stored(added).everyTool).toBe(true);
    expect(
      stationOrchestrationAttachment(
        buildAgentPayload(
          selectIntegrationTools(agent(), 'docs', 'all', catalogs),
        ).tools,
      ).tools,
    ).toEqual([]);

    const removed = withStationToolsServer(added, (draft) =>
      removeIntegration(draft, 'docs'),
    );
    expect(removed.tools.mcpServers).toEqual([]);
    expect(stored(removed).everyTool).toBe(true);
    // A removed Station tools server is not counted, so it is not added back.
    const off = withStationToolsServer(removeStationTools(agent()), (draft) =>
      selectIntegrationTools(draft, 'docs', 'all', catalogs),
    );
    expect(off.tools.available).toEqual(['docs_*']);
    expect(off.tools.stationDefaults).toBe(false);
  });

  test('a copy keeps a removal, and the stored choice round-trips through the form', () => {
    for (const stationDefaults of [true, false]) {
      const form = agent({ stationDefaults });
      expect(form.tools.stationDefaults).toBe(stationDefaults);
      expect(buildAgentPayload(form).tools).toEqual({ stationDefaults });
    }
    expect(
      cloneableAgentFields({
        slug: 'claude',
        toolsConfig: { stationDefaults: false },
      } as never).tools?.stationDefaults,
    ).toBe(false);
  });

  test('the draft sent to the Station is what a save would write, without other servers’ entries', () => {
    const form = withStationToolsServer(
      agent({ mcpServers: ['docs'], available: ['docs_find', 'docs_read'] }),
      (draft) => selectIntegrationTools(draft, ID, [`${ID}_get_task`]),
    );
    expect(stationToolsDraft({ ...form, prompt: ' Be brief. ' })).toEqual({
      connection: 'claude',
      stationDefaults: null,
      available: [`${ID}_get_task`],
      mcpLoading: null,
      stationInstructions: null,
      browser: null,
      prompt: true,
    });
    // A form with no Agent id yet (a new Agent, or one still loading) has a
    // draft too: building it must not need the whole Agent payload.
    expect(
      stationToolsDraft({ ...agent(), slug: '' }).stationDefaults,
    ).toBeNull();
    // No authored list is sent as none, so the Station's default still reads.
    expect(stationToolsDraft(agent()).available).toBeNull();
    expect(stationToolsDraft(removeStationTools(agent())).stationDefaults).toBe(
      false,
    );
  });
});
