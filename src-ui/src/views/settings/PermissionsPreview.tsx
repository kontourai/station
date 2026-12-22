import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import { isApprovalMode } from '@kontourai/station-contracts/provider';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { startApprovalControl } from '../../components/chat-start/StartApprovalSummary';
import { InfoTip } from '../../components/InfoTip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import type { AgentData } from '../../contexts/AgentsContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useScopedProjectChatDefaultsQuery } from '../../contexts/ProjectsContext';
import { useACPConnections } from '../../hooks/useACPConnections';
import { useUiMessages } from '../../i18n/UiMessages';
import {
  interactiveApprovalEngine,
  personalApprovalMode,
} from '../../lib/account-preference-values';
import {
  APPROVAL_MODE_OPTIONS,
  type ApprovalMode,
  acpApprovalFor,
  approvalModeKnobSupported,
  approvalModeLabel,
  nonAcpApprovalEngine,
  resolveEffectiveApprovalMode,
} from '../../utils/approvalMode';

export function PermissionsPreview({
  projects,
  agents,
  stationDefault,
}: {
  projects: readonly ProjectMetadata[];
  agents: readonly AgentData[];
  stationDefault?: ApprovalMode;
}) {
  const text = useUiMessages();
  const id = useId();
  const [projectSlug, setProject] = useState('');
  const [agentSlug, setAgent] = useState('');
  const [engineId, setEngine] = useState('');
  const [chatMode, setChatMode] = useState<ApprovalMode>();
  const project = projects.find(({ slug }) => slug === projectSlug);
  const agent = agents.find(({ slug }) => slug === agentSlug);
  const defaults = useScopedProjectChatDefaultsQuery(project?.slug);
  const account = useAccountPreferences();
  const managed = useManagedApprovalCeiling();
  const engines = useEngineConnectionsQuery();
  const acp = useACPConnections();
  const selectedEngine = engines.data?.find(({ id }) => id === engineId);
  const acpConnection = acp.data?.find(({ id }) => id === selectedEngine?.id);
  const acpApproval = acpApprovalFor(acpConnection);
  const control = agent
    ? startApprovalControl(agent, acp.data)
    : {
        engine:
          acpApproval?.engineId ?? nonAcpApprovalEngine(selectedEngine?.id),
        acpControl: acpApproval?.control,
      };
  const supported = approvalModeKnobSupported(
    control.engine,
    control.acpControl,
  );
  const projectDefault = defaults.data?.approvalMode.resolved;
  const personal = personalApprovalMode(account.data?.values, control.engine);
  const accountEngine = interactiveApprovalEngine(control.engine);
  const resolved = resolveEffectiveApprovalMode({
    engineConnectionId: control.engine,
    acpControl: control.acpControl,
    sessionOverride: supported ? chatMode : undefined,
    agentDefault: agent?.execution?.approvalMode,
    projectDefault,
    projectDefaultUnavailable: Boolean(project && defaults.data === undefined),
    personalDefault: personal,
    stationDefault,
  });
  const requestedMode =
    supported && managed.ceiling && resolved.mode === 'connection-default'
      ? 'ask'
      : resolved.source === 'session override'
        ? resolved.mode
        : managed.clamp(resolved.mode);
  const reasonBySource: Record<typeof resolved.source, string> = {
    'session override': text('you chose it in this chat.'),
    'agent default': text`the ${agent?.name} agent sets it.`,
    'project default': text`the ${project?.name} Project sets it.`,
    'project last used': text`it was last used in the ${project?.name} Project.`,
    'project unavailable': '',
    'account default':
      accountEngine &&
      account.data?.values.interactiveApprovalModes?.[accountEngine]
        ? text('the engine exception sets it.')
        : text('your defaults set it.'),
    'station default': text('the Station default sets it.'),
    'adapter default': text('the engine decides.'),
  };
  const reason =
    requestedMode !== resolved.mode
      ? text('the managed limit caps it.')
      : reasonBySource[resolved.source];

  return (
    <div className="content-stack">
      <h4>
        Preview{' '}
        <InfoTip label="Preview">
          <p>
            Preview shows what a new chat would start with under today's
            settings, and which level decided it. It changes nothing.
          </p>
          <p>
            To set a different mode for one engine, project or agent, add an
            exception below.
          </p>
        </InfoTip>
      </h4>
      <div className="permissions-settings__choices">
        <label htmlFor={`${id}-project`}>
          Project
          <Select
            id={`${id}-project`}
            aria-label="Preview project"
            value={project?.slug ?? ''}
            onChange={(event) => setProject(event.target.value)}
          >
            <option value="">Without a project</option>
            {projects.map(({ slug, name }) => (
              <option value={slug} key={slug}>
                {name}
              </option>
            ))}
          </Select>
        </label>
        <label htmlFor={`${id}-agent`}>
          Agent
          <Select
            id={`${id}-agent`}
            aria-label="Preview agent"
            value={agent?.slug ?? ''}
            onChange={(event) => setAgent(event.target.value)}
          >
            <option value="">Without an agent</option>
            {agents.map(({ slug, name }) => (
              <option value={slug} key={slug}>
                {name}
              </option>
            ))}
          </Select>
        </label>
        {!agent && (
          <label htmlFor={`${id}-engine`}>
            Engine
            <Select
              id={`${id}-engine`}
              aria-label="Preview engine"
              value={selectedEngine?.id ?? ''}
              onChange={(event) => setEngine(event.target.value)}
            >
              <option value="">Choose engine</option>
              {engines.data?.map(({ id, name }) => (
                <option value={id} key={id}>
                  {name || engineDisplayLabel(id)}
                </option>
              ))}
            </Select>
          </label>
        )}
        {supported && (
          <label htmlFor={`${id}-chat-mode`}>
            Chat mode
            <Select
              id={`${id}-chat-mode`}
              aria-label="Preview chat mode"
              value={chatMode ?? ''}
              onChange={(event) => {
                const value = event.target.value;
                setChatMode(isApprovalMode(value) ? value : undefined);
              }}
            >
              <option value="">Use saved mode</option>
              {APPROVAL_MODE_OPTIONS.map(({ value, label }) => (
                <option
                  value={value}
                  disabled={managed.aboveCeiling(value)}
                  key={value}
                >
                  {text(label)}
                </option>
              ))}
            </Select>
          </label>
        )}
      </div>
      {engines.isError || acp.isError || account.status === 'error' ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read approval settings"
          action={
            <Button
              onClick={() => {
                if (engines.isError) void engines.refetch();
                if (acp.isError) void acp.refetch();
                if (account.status === 'error') account.retry();
              }}
            >
              Retry
            </Button>
          }
        />
      ) : engines.isPending ||
        acp.isPending ||
        account.status === 'loading' ||
        (project && defaults.isPending) ? (
        <SkeletonBlock label="Reading approval settings" />
      ) : resolved.source === 'project unavailable' ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read project defaults"
          action={
            <Button onClick={() => void defaults.refetch()}>Retry</Button>
          }
        />
      ) : agent || selectedEngine ? (
        <output>
          A new chat would start in{' '}
          <strong>{text(approvalModeLabel(requestedMode))}</strong>, because{' '}
          {reason}
        </output>
      ) : (
        <p>Choose an agent or engine to see the mode.</p>
      )}
    </div>
  );
}
