import { deriveAgentEditorTabs } from '@kontourai/station-contracts/agent-capability-profile';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import {
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useMemo,
  useState,
} from 'react';
import {
  AGENT_PAGE_TABS,
  type AgentPageTab,
  agentPagePath,
  isAgentPageTab,
} from '../../app-shell/agent-routes';
import { ActionOverflowMenu } from '../../components/ActionOverflowMenu';
import { agentReadinessState } from '../../components/AgentReadinessCell';
import { isEngineProvenanceAgent } from '../../components/agent-provenance';
import { Button } from '../../components/Button';
import { DetailFooterActions } from '../../components/DetailHeader';
import { AgentIcon } from '../../components/icons/AgentIcon';
import { EditGlyph } from '../../components/icons/Glyph';
import { PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { PageFrameActions, usePageHeader } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState } from '../../components/state/ErrorState';
import { Tabs, tabElementId, tabPanelElementId } from '../../components/Tabs';
import { Tag } from '../../components/Tag';
import type { AgentData } from '../../contexts/AgentsContext';
import { useConfig } from '../../contexts/ConfigContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { dismissOnEscape } from '../../hooks/useMenuFocus';
import { agentRunsOn } from '../../lib/agentRunsOn';
import { CustomizeDetailTitle } from '../customize/CustomizeDetailTitle';
import { agentApprovalModeLabel } from './AgentEditorApprovalDefault';
import { agentToolProblem } from './agentListModel';
import type { AgentFormData } from './types';
import './AgentPage.css';

const TAB_GROUP = 'agent-sections';

export function AgentPage({
  agent,
  readinessAgent,
  form,
  setForm,
  tab,
  locked,
  dirty,
  outcome,
  saveRefusal,
  sectionAction,
  save,
  onChat,
  onDuplicate,
  onDelete,
  children,
}: {
  agent: AgentData;
  readinessAgent?: AgentData;
  form: AgentFormData;
  setForm: Dispatch<SetStateAction<AgentFormData>>;
  tab?: AgentPageTab;
  locked: boolean;
  dirty: boolean;
  outcome?: ReactNode;
  saveRefusal?: string;
  sectionAction?: (tab: AgentPageTab) => ReactNode;
  save?: ReactNode;
  onChat?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  children: (tab: AgentPageTab, tabs: readonly AgentPageTab[]) => ReactNode;
}) {
  const mobile = useIsMobile();
  const { navigate } = useNavigation();
  const config = useConfig();
  const { data: engines = [] } = useEngineConnectionsQuery();
  const { data: providers = [] } = useModelConnectionsQuery();
  const { data: integrations = [] } = useIntegrationsQuery();
  const [renaming, setRenaming] = useState(false);
  const matrix = resolveEngineCapabilityMatrix(
    form.execution.agentConnectionId,
    engines.find(({ id }) => id === form.execution.agentConnectionId),
  );
  const capabilities = deriveAgentEditorTabs(matrix, {
    prompt: !!form.prompt.trim(),
    skills: form.skills.length > 0,
    tools: form.tools.mcpServers.length > 0,
    commands: false,
  });
  const tabs = AGENT_PAGE_TABS.filter(({ key }) => {
    const surface = key === 'instructions' ? 'prompt' : key;
    return (
      (surface !== 'prompt' && surface !== 'skills' && surface !== 'tools') ||
      capabilities.some((item) => item.key === surface)
    );
  });
  const activeTab = tabs.find(({ key }) => key === tab)?.key ?? 'overview';
  const phoneIndex = mobile && !tab;
  const readiness = readinessAgent
    ? agentReadinessState(readinessAgent, 'list')
    : undefined;
  const name = form.name || agent.name;
  const title = useMemo(
    () => (
      <CustomizeDetailTitle
        icon={<AgentIcon agent={{ ...agent, icon: form.icon }} size="medium" />}
        name={
          <span className="agent-page__name">
            {renaming && !locked ? (
              <input
                aria-label="Agent name"
                className="editor-input"
                value={form.name}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setForm((current) => ({ ...current, name: value }));
                }}
                onBlur={() => setRenaming(false)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') setRenaming(false);
                  else dismissOnEscape(event, () => setRenaming(false));
                }}
                ref={(input) => input?.focus()}
              />
            ) : (
              <>
                <span>{name}</span>
                {!locked && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="agent-page__rename"
                    aria-label="Rename agent"
                    onClick={() => setRenaming(true)}
                  >
                    <EditGlyph />
                  </Button>
                )}
              </>
            )}
          </span>
        }
        status={
          <StatusChip tone={readiness?.tone ?? 'neutral'}>
            {readiness?.label ?? 'Readiness unknown'}
          </StatusChip>
        }
        tag={
          (agent.slug === 'station' || isEngineProvenanceAgent(agent)) && (
            <Tag>Ready-made</Tag>
          )
        }
      />
    ),
    [
      agent,
      form.icon,
      form.name,
      locked,
      name,
      readiness?.label,
      readiness?.tone,
      renaming,
      setForm,
    ],
  );
  const parent = mobile && tab ? agentPagePath(agent.slug) : '/agents';
  const parentLabel = mobile && tab ? agent.name : 'Agents';
  const eyebrow = useMemo(
    () => (
      <a
        href={parent}
        className="page__label-link"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          navigate(parent);
        }}
      >
        ‹ {parentLabel}
      </a>
    ),
    [navigate, parent, parentLabel],
  );
  usePageHeader({ title, eyebrow, subtitle: agent.description });

  const chat = onChat && (
    <Button variant="secondary" onClick={onChat}>
      Chat
    </Button>
  );
  const addAction = mobile && !phoneIndex && sectionAction?.(activeTab);
  const pinDuplicate = mobile && !addAction;
  const overflowActions = [
    ...(!pinDuplicate && onDuplicate
      ? [{ key: 'duplicate', label: 'Duplicate', onSelect: onDuplicate }]
      : []),
    ...(onDelete
      ? [
          {
            key: 'delete',
            label: 'Delete',
            tone: 'danger' as const,
            onSelect: onDelete,
          },
        ]
      : []),
  ];
  const moreActions = overflowActions.length > 0 && (
    <ActionOverflowMenu
      actions={overflowActions}
      label={mobile ? 'More agent actions' : 'More actions'}
    />
  );
  const route = agentRunsOn(agent, engines, providers, {
    providerId: config?.defaultLLMProvider,
    model: config?.defaultModel,
  });
  const toolCount = form.tools.mcpServers.length;
  const skillCount = form.skills.length;
  const summaries: Partial<Record<AgentPageTab, string>> = {
    overview: `Runs on ${route.text}`,
    instructions: form.prompt.trim().split('\n')[0],
    skills: `${skillCount} ${skillCount === 1 ? 'skill' : 'skills'}`,
    tools: [
      `${toolCount} tool ${toolCount === 1 ? 'server' : 'servers'}`,
      agentToolProblem({ toolsConfig: form.tools }, integrations),
    ]
      .filter(Boolean)
      .join(' · '),
    'runs-on': route.engine,
    permissions: agentApprovalModeLabel(
      form.execution.approvalMode,
      config?.defaultApprovalMode,
    ),
  };

  return (
    <div className="agent-page content-stack">
      {!mobile && (
        <PageFrameActions>
          {chat}
          {moreActions}
          {outcome}
          {save}
        </PageFrameActions>
      )}
      {saveRefusal && (
        <ErrorState
          className="agent-page__save-refusal page-measure"
          variant="compact"
          mark="glyph"
          title={saveRefusal}
        />
      )}
      {phoneIndex ? (
        <PageGroupList>
          {tabs.map(({ key, label }) => (
            <PageRow
              key={key}
              title={label}
              description={
                summaries[key] && (
                  <span className="agent-page__summary">{summaries[key]}</span>
                )
              }
              to={agentPagePath(agent.slug, key)}
            />
          ))}
        </PageGroupList>
      ) : (
        <>
          {!mobile && (
            <Tabs
              id={TAB_GROUP}
              aria-label="Agent sections"
              items={tabs}
              activeKey={activeTab}
              activation="manual"
              onSelect={(key) => {
                if (isAgentPageTab(key))
                  navigate(
                    agentPagePath(
                      agent.slug,
                      key === 'overview' ? undefined : key,
                    ),
                  );
              }}
            />
          )}
          {mobile ? (
            <div className="agent-page__panel">
              {children(
                activeTab,
                tabs.map(({ key }) => key),
              )}
            </div>
          ) : (
            <div
              className="agent-page__panel"
              role="tabpanel"
              id={tabPanelElementId(TAB_GROUP, activeTab)}
              aria-labelledby={tabElementId(TAB_GROUP, activeTab)}
            >
              {children(
                activeTab,
                tabs.map(({ key }) => key),
              )}
            </div>
          )}
        </>
      )}
      {mobile && (
        <DetailFooterActions className="agent-page__mobile-actions">
          {outcome}
          {addAction}
          {dirty ? (
            save
          ) : (
            <>
              {moreActions}
              {pinDuplicate && onDuplicate && (
                <Button onClick={onDuplicate}>Duplicate</Button>
              )}
              {chat}
            </>
          )}
        </DetailFooterActions>
      )}
    </div>
  );
}
