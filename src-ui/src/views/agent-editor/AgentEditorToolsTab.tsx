import {
  type AgentStationToolsView,
  STATION_ORCHESTRATION_SERVER_ID,
} from '@kontourai/station-contracts/agent';
import type { AgentEngineValidationFinding } from '@kontourai/station-contracts/agent-validation';
import type { ToolLibrarySource } from '@kontourai/station-contracts/tool-library';
import { useIntegrationsQuery } from '@kontourai/station-sdk';
import {
  useAgentStationTools,
  useToolLibrary,
} from '@kontourai/station-sdk/tool-library';
import {
  mcpToolApprovalKey,
  mcpToolApprovalPrefixes,
  mcpWildcardMayMatchSource,
  selectedMcpTools,
} from '@kontourai/station-shared/mcp-tool-selection';
import { Select } from '@kontourai/ui/react';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { Dialog } from '../../components/Dialog';
import { InlineLink } from '../../components/InlineLink';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonList } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { useConfig } from '../../contexts/ConfigContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { Tool } from '../../types';
import { toolServerStatus } from '../integrations/toolServerStatus';
import { AgentStationToolsRow } from './AgentStationToolsRow';
import { AgentToolApproval } from './AgentToolApproval';
import { AgentToolPicker } from './AgentToolPicker';
import {
  addStationTools,
  attachedServerIds,
  removeStationTools,
  stationToolsAttached,
  stationToolsDraft,
  withStationToolsServer,
} from './stationTools';
import {
  agentToolPath,
  StationToolLibraryProvider,
  useToolLibraryClient,
} from './ToolLibraryContext';
import { setToolPosture, toolPosture } from './toolPosture';
import type { AgentEditorFormProps } from './types';
import {
  getIntegrationToolKey,
  removeIntegration,
  selectIntegrationTools,
} from './utils';
import '../../components/Segmented.css';

const STATION_TOOL_ROWS = [
  ['station-control', 'Station Control'],
  ['station-knowledge', 'Knowledge'],
  ['station-docs', 'Docs'],
] as const;

type Props = Pick<AgentEditorFormProps, 'form' | 'setForm' | 'locked'> & {
  finding?: AgentEngineValidationFinding;
  engineDefaultToolsHint?: number;
  engineId?: string;
  engineName?: string;
  adding?: boolean;
  onCloseAdd?: () => void;
};

export function AgentEditorToolsTab(props: Props) {
  return (
    <StationToolLibraryProvider>
      <ToolsTab {...props} />
    </StationToolLibraryProvider>
  );
}

function ToolsTab({
  form,
  setForm,
  locked,
  finding,
  engineDefaultToolsHint,
  engineId = 'station',
  engineName = 'Station',
  adding,
  onCloseAdd,
}: Props) {
  const mobile = useIsMobile();
  const client = useToolLibraryClient();
  const { data: catalogue, isError: libraryError } = useToolLibrary(
    client,
    form.project || undefined,
  );
  const { data: integrations = [], isError: integrationError } =
    useIntegrationsQuery();
  const stationDefault = useConfig()?.defaultApprovalMode;
  // #6067: the Station's answer for the form as it stands. While a newer
  // answer loads, the last one for this Agent stays on screen.
  const stationRead = useAgentStationTools(
    client,
    form.slug,
    stationToolsDraft(form),
  );
  const lastStation = useRef<
    { slug: string; view: AgentStationToolsView } | undefined
  >(undefined);
  if (stationRead.data)
    lastStation.current = { slug: form.slug, view: stationRead.data };
  const station =
    stationRead.data === null
      ? undefined
      : (stationRead.data ??
        (lastStation.current?.slug === form.slug
          ? lastStation.current.view
          : undefined));
  const stationAttached = stationToolsAttached(form);
  // Every edit of the tool list counts Station tools among the Agent's
  // servers, so adding or narrowing another server leaves its selection.
  const setToolsForm: typeof setForm = (action) =>
    setForm((current) =>
      withStationToolsServer(current, (draft) =>
        typeof action === 'function' ? action(draft) : action,
      ),
    );
  const [showAdd, setShowAdd] = useState(false);
  const [choosing, setChoosing] = useState<string>();
  const [confirming, setConfirming] = useState<{
    id: string;
    instanceId: string;
  }>();
  const disabled = locked || !!finding;
  const sources = (catalogue?.sources ?? []).filter(
    (source) =>
      source.kind === 'integration' && source.id !== 'station-control',
  );
  const getSource = (id: string) => sources.find((source) => source.id === id);
  const integrationFor = (id: string) =>
    integrations.find((integration) => integration.id === id);
  const statusFor = (source: ToolLibrarySource) =>
    toolServerStatus(integrationFor(source.id) ?? { enabled: source.enabled });
  const canAsk = engineId === 'station' || engineId === 'claude';
  const stationCandidate: ToolLibrarySource[] =
    station && !stationAttached && !locked
      ? [
          {
            id: STATION_ORCHESTRATION_SERVER_ID,
            kind: 'integration',
            name: station.label,
            from: 'Station',
            installed: true,
            enabled: true,
            permitted: true,
            operatorOnly: false,
            tools: [],
          },
        ]
      : [];
  const candidates =
    catalogue?.canManageAgents && canAsk && !disabled
      ? sources.filter(
          (source) =>
            source.permitted &&
            source.installed &&
            source.enabled &&
            source.instanceId &&
            source.instanceId !==
              (form.toolSourceReview?.[source.id] ??
                form.toolsOriginal?.mcpServerInstances?.[source.id]),
        )
      : [];
  const stationTools: Tool[] = (station?.catalog ?? []).map((tool) => ({
    id: `${STATION_ORCHESTRATION_SERVER_ID}_${tool.name}`,
    name: tool.name,
    toolName: tool.name,
    description: tool.description,
  }));
  const catalogs: Record<string, Tool[]> = {
    ...Object.fromEntries(
      sources.map((source) => [
        source.id,
        source.tools
          .filter((tool) => !tool.disabled)
          .map((tool) => ({
            ...tool,
            id: `${source.id}_${tool.name}`,
            toolName: tool.name,
          })),
      ]),
    ),
    ...(station ? { [STATION_ORCHESTRATION_SERVER_ID]: stationTools } : {}),
  };
  function closePicker() {
    setShowAdd(false);
    onCloseAdd?.();
  }
  function attach(source: ToolLibrarySource) {
    if (source.id === STATION_ORCHESTRATION_SERVER_ID) {
      setForm(addStationTools);
      closePicker();
      return;
    }
    if (!source.instanceId) return;
    const instanceId = source.instanceId;
    setToolsForm((current) => {
      const selected = selectIntegrationTools(
        current,
        source.id,
        'all',
        catalogs,
      );
      const prefixes = mcpToolApprovalPrefixes(source.id);
      const outside = (rule: string) =>
        !prefixes.some((prefix) => rule.startsWith(prefix)) &&
        !mcpWildcardMayMatchSource(rule, source.id);
      return setToolPosture(
        {
          ...selected,
          toolSourceReview: {
            ...selected.toolSourceReview,
            [source.id]: instanceId,
          },
          tools: {
            ...selected.tools,
            autoApprove: selected.tools.autoApprove.filter(outside),
            askBeforeUse: selected.tools.askBeforeUse?.filter(outside),
            unattendedAutoApprove:
              selected.tools.unattendedAutoApprove.filter(outside),
          },
        },
        source.id,
        'ask',
      );
    });
    closePicker();
  }
  const selectedSource = choosing ? getSource(choosing) : undefined;
  const confirmed = confirming && getSource(confirming.id);
  const confirmValid =
    confirmed &&
    confirmed.instanceId === confirming?.instanceId &&
    confirmed.enabled &&
    confirmed.permitted;
  const keepsNative =
    form.tools.mcpMode === 'add' ||
    (form.tools.mcpMode === undefined &&
      (engineId === 'codex' || form.toolsOriginal?.mcpServers === undefined));
  const authoredIds = form.tools.mcpServers.filter(
    (id) =>
      id !== 'station-control' &&
      (form.slug !== 'station' ||
        !STATION_TOOL_ROWS.some(([builtin]) => builtin === id)),
  );
  const withPosture = {
    engineId,
    toolsConfig: form.tools,
    execution: form.execution,
  };

  const postureFor = (id: string) => {
    const posture = toolPosture(withPosture, id, stationDefault);
    if (
      posture === 'engine' ||
      form.toolSourceConsent?.[id] ||
      form.toolsOriginal?.mcpServerInstances?.[id]
    )
      return posture;
    const wildcard = [
      ...form.tools.autoApprove,
      ...form.tools.unattendedAutoApprove,
    ].some((rule) => mcpWildcardMayMatchSource(rule, id));
    return wildcard ? 'ask' : posture;
  };

  return (
    <div className="content-stack">
      {finding && <p role="status">{finding.message}</p>}
      {!mobile && ((!disabled && canAsk) || stationCandidate.length > 0) && (
        <div>
          <Button onClick={() => setShowAdd(true)}>Add tool server</Button>
        </div>
      )}
      {!!engineDefaultToolsHint && !finding && authoredIds.length === 0 && (
        <p className="editor-hint">
          This engine supplies {engineDefaultToolsHint} default tool servers.
        </p>
      )}
      <PageGroupList>
        {station && stationAttached ? (
          <AgentStationToolsRow
            view={station}
            mobile={mobile}
            locked={locked}
            stale={stationRead.isFetching}
            onChoose={() => setChoosing(STATION_ORCHESTRATION_SERVER_ID)}
            onRemove={() => setForm(removeStationTools)}
          />
        ) : stationRead.isPending && form.slug && stationAttached ? (
          <SkeletonList count={1} label="Loading Station tools" />
        ) : null}
        {stationRead.isError && stationAttached && (
          <ErrorState
            variant="compact"
            title={
              station
                ? "Couldn't refresh Station tools"
                : "Couldn't load Station tools"
            }
            action={
              <Button onClick={() => void stationRead.refetch()}>Retry</Button>
            }
          />
        )}
        {authoredIds.map((id) => {
          const source = getSource(id);
          const integration = integrationFor(id);
          const name = source?.name ?? integration?.displayName ?? id;
          const status = source
            ? statusFor(source)
            : toolServerStatus(integration ?? {});
          const bound =
            form.toolSourceReview?.[id] ??
            form.toolsOriginal?.mcpServerInstances?.[id];
          const replaced = bound !== undefined && bound !== source?.instanceId;
          const path =
            !integrationError &&
            !libraryError &&
            agentToolPath(integration, source, bound);
          const posture = postureFor(id);
          const exceptions = [
            ...(form.tools.autoApprove ?? []),
            ...(form.tools.askBeforeUse ?? []),
          ].some(
            (rule) =>
              rule !== mcpToolApprovalKey(id) &&
              rule.startsWith(mcpToolApprovalKey(id, '')),
          );
          return (
            <PageRow
              key={id}
              className={mobile ? 'agent-page__tool-row--mobile' : undefined}
              title={
                path ? (
                  <InlineLink className="agent-page__source" to={path}>
                    {name}
                  </InlineLink>
                ) : (
                  name
                )
              }
              statusPlacement="label"
              status={
                <StatusChip tone={status.tone}>{status.label}</StatusChip>
              }
              description={
                replaced
                  ? 'The server changed. Add it again to review access.'
                  : exceptions
                    ? 'Individual tool choices also apply.'
                    : undefined
              }
              control={
                posture === 'engine' ? (
                  <span>{engineName} decides</span>
                ) : (
                  <div
                    className={
                      mobile ? 'agent-page__tool-posture--mobile' : undefined
                    }
                  >
                    <Select
                      aria-label={`Approval for ${name}`}
                      value={!replaced ? posture : 'ask'}
                      disabled={disabled || replaced}
                      onChange={(event) => {
                        if (event.currentTarget.value === 'ask')
                          setForm((current) =>
                            setToolPosture(current, id, 'ask'),
                          );
                        else if (
                          source?.instanceId &&
                          source.enabled &&
                          source.permitted
                        )
                          setConfirming({ id, instanceId: source.instanceId });
                      }}
                    >
                      <option value="ask">Ask me first</option>
                      <option
                        value="always"
                        disabled={
                          !source?.instanceId ||
                          !source.enabled ||
                          !source.permitted
                        }
                      >
                        Run without asking
                      </option>
                    </Select>
                  </div>
                )
              }
            >
              <button
                type="button"
                className="inline-link agent-page__tool-action"
                disabled={disabled || !source || replaced}
                onClick={() => setChoosing(id)}
              >
                Choose tools
              </button>
              <button
                type="button"
                className="inline-link agent-page__tool-action"
                disabled={disabled}
                aria-label={`Remove ${name}`}
                onClick={() =>
                  setToolsForm((current) => removeIntegration(current, id))
                }
              >
                Remove
              </button>
            </PageRow>
          );
        })}
        {['claude', 'codex'].includes(engineId) && (
          <PageRow
            className={mobile ? 'agent-page__tool-row--mobile' : undefined}
            title={`${engineName}'s own tool servers`}
            description={`Station can't see the tool servers ${engineName} sets up itself. ${engineName} decides how they run.`}
            control={
              <fieldset className="segmented" aria-label="Engine tool servers">
                {(
                  [
                    ['add', 'Keep them'],
                    ['replace', 'Use only these'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    type="button"
                    key={mode}
                    className="segmented__option"
                    disabled={disabled}
                    aria-pressed={keepsNative === (mode === 'add')}
                    onClick={() =>
                      setForm((current) => ({
                        ...current,
                        tools: { ...current.tools, mcpMode: mode },
                      }))
                    }
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
            }
          />
        )}
        <PageRow
          title="Station's instructions"
          description="Helps this agent use Station's tools."
          control={
            <Toggle
              label="Station's instructions"
              checked={form.tools.stationInstructions !== false}
              disabled={disabled}
              onChange={(stationInstructions) =>
                setForm((current) => ({
                  ...current,
                  tools: { ...current.tools, stationInstructions },
                }))
              }
            />
          }
        />
        {engineId === 'claude' && (
          <PageRow
            title="Browser tools"
            description="Lets this agent use the project's browser."
            control={
              <Toggle
                label="Browser tools"
                checked={form.tools.browser !== false}
                disabled={disabled}
                onChange={(browser) =>
                  setForm((current) => ({
                    ...current,
                    tools: { ...current.tools, browser },
                  }))
                }
              />
            }
          />
        )}
      </PageGroupList>
      {form.slug === 'station' && (
        <PageSection title="Built into Station">
          {STATION_TOOL_ROWS.map(([id, name]) => {
            const integration = integrationFor(id);
            const status = integration && toolServerStatus(integration);
            return (
              <PageRow
                key={id}
                title={name}
                description="Provided by Station"
                status={
                  status && (
                    <StatusChip tone={status.tone}>{status.label}</StatusChip>
                  )
                }
              />
            );
          })}
        </PageSection>
      )}
      <p className="editor-hint">
        New chats use saved tools. Revoking access can also affect running
        chats.
        {authoredIds.some((id) => postureFor(id) === 'ask') &&
          ' Autopilot can still run a tool without asking.'}
      </p>
      <p className="editor-hint">
        <InlineLink to="/customize/tools">
          Add and sign in to servers in Customize › Tools
        </InlineLink>
      </p>
      {(showAdd || adding) &&
        ((!disabled && canAsk) || stationCandidate.length > 0) && (
          <AgentToolPicker
            sources={[...stationCandidate, ...candidates]}
            statusFor={(source) =>
              source.id === STATION_ORCHESTRATION_SERVER_ID && station
                ? station.status
                : statusFor(source)
            }
            onAdd={attach}
            onClose={closePicker}
          />
        )}
      {selectedSource && (
        <ChooseTools
          source={selectedSource}
          tools={catalogs[selectedSource.id] ?? []}
          catalogs={catalogs}
          form={form}
          setForm={setToolsForm}
          engineId={engineId}
          onClose={() => setChoosing(undefined)}
        />
      )}
      {choosing === STATION_ORCHESTRATION_SERVER_ID && station && (
        <ChooseTools
          source={{ id: STATION_ORCHESTRATION_SERVER_ID, name: station.label }}
          tools={stationTools}
          catalogs={catalogs}
          form={form}
          setForm={setToolsForm}
          engineId={engineId}
          onClose={() => setChoosing(undefined)}
          control={(tool) =>
            station.catalog.find((entry) => entry.name === tool.name)?.approval
          }
        />
      )}
      <ConfirmModal
        isOpen={!!confirming}
        title="Run without asking?"
        message={`${form.name} can use the current tools from ${confirmed?.name ?? 'this server'}, and any it adds later, without asking. You can still choose tools one by one.`}
        confirmLabel="Run without asking"
        confirmDisabled={!confirmValid}
        onCancel={() => setConfirming(undefined)}
        onConfirm={() => {
          if (confirmValid && confirming)
            setForm((current) =>
              setToolPosture(
                current,
                confirming.id,
                'always',
                confirming.instanceId,
              ),
            );
          setConfirming(undefined);
        }}
      />
    </div>
  );
}

function ChooseTools({
  source,
  tools,
  catalogs,
  form,
  setForm,
  engineId,
  onClose,
  control,
}: Pick<Props, 'form' | 'setForm'> & {
  source: Pick<ToolLibrarySource, 'id' | 'name'>;
  tools: Tool[];
  catalogs: Record<string, Tool[]>;
  engineId: string;
  onClose: () => void;
  /** What stands beside a tool in place of its approval choice. */
  control?: (tool: Tool) => ReactNode;
}) {
  const id = source.id;
  const selected = selectedMcpTools(
    id,
    tools.map((tool) => tool.toolName || tool.name),
    form.toolsOriginal?.available === undefined &&
      !form.toolsAvailableEdited &&
      !form.tools.available.length
      ? ['*']
      : form.tools.available,
    attachedServerIds(form),
  );
  const keys = tools.map((tool) => getIntegrationToolKey(id, tool));
  const active =
    selected === undefined ? keys : selected.map((name) => `${id}_${name}`);
  return (
    <Dialog
      title="Choose tools"
      closeLabel="Close tool choices"
      subtitle={source.name}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <Checkbox
        checked={selected === undefined}
        onChange={(checked) =>
          setForm((current) =>
            selectIntegrationTools(current, id, checked ? 'all' : [], catalogs),
          )
        }
      >
        Use every tool
      </Checkbox>
      <PageGroupList>
        {tools.map((tool) => {
          const key = getIntegrationToolKey(id, tool);
          return (
            <PageRow
              key={key}
              title={
                <Checkbox
                  checked={active.includes(key)}
                  onChange={(checked) =>
                    setForm((current) =>
                      selectIntegrationTools(
                        current,
                        id,
                        checked
                          ? [...active, key]
                          : active.filter((entry) => entry !== key),
                        catalogs,
                      ),
                    )
                  }
                >
                  {tool.title || tool.name}
                </Checkbox>
              }
              description={tool.description}
              control={
                control ? (
                  <span>{control(tool)}</span>
                ) : (
                  <AgentToolApproval
                    form={form}
                    setForm={setForm}
                    integrationId={id}
                    tool={tool}
                    tools={tools}
                    engineId={engineId}
                    disabled={!active.includes(key)}
                  />
                )
              }
            />
          );
        })}
      </PageGroupList>
    </Dialog>
  );
}
