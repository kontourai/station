import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import type { SettingProvenanceEntry } from '@kontourai/station-contracts/settings-registry';
import {
  useAgentsQuery,
  useEngineConnectionsQuery,
  useFeaturePreviewsQuery,
} from '@kontourai/station-sdk';
import { Button } from '../../components/Button';
import { InfoTip } from '../../components/InfoTip';
import { InlineLink } from '../../components/InlineLink';
import { PageSection } from '../../components/PageSection';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import type { AppConfig } from '../../types';
import {
  APPROVAL_MODE_OPTIONS,
  approvalModeLabel,
} from '../../utils/approvalMode';
import { connectionEngineId } from '../../utils/execution';
import { stationSectionPath } from '../station/station-sections';
import { useDevicesWithAccess } from '../station/useStationData';
import { AgentPermissionRules } from './AgentPermissionRules';
import {
  AUTOPILOT_DESCRIPTION,
  AutopilotGrantSettings,
  useAutopilotStatus,
} from './AutopilotGrantSettings';
import {
  DelegationGrantSettings,
  useDelegationGrantsShown,
  useDelegationStatus,
} from './DelegationGrantSettings';
import {
  type PermissionException,
  PermissionExceptions,
} from './PermissionExceptions';
import { PermissionsPreview } from './PermissionsPreview';
import { StationConfigSection } from './StationConfigSection';
import './PermissionsSettings.css';

const MODE_SOURCES = [
  ['This chat', 'composer chip', 'A mode picked in the composer.'],
  [
    'Agent',
    'engines with approvals',
    'The selected agent’s default on supported engines.',
  ],
  ['Project', 'new chats only', 'The Project’s default for new chats.'],
  [
    'Your defaults',
    'per engine, then all',
    'Your engine exception, then your all-engine default.',
  ],
  ['Station default', 'this page', 'The saved mode for this Station.'],
  ["Engine's own", 'last resort', 'The engine’s own rules.'],
] as const;

export function PermissionsSettings({
  config,
  savedConfig,
  stationName = 'this Station',
  provenance,
  onChange,
  projects,
  readOnly = false,
}: {
  config: AppConfig;
  savedConfig: AppConfig;
  stationName?: string;
  provenance?: Record<string, SettingProvenanceEntry>;
  onChange: (config: AppConfig) => void;
  projects: ProjectMetadata[];
  readOnly?: boolean;
}) {
  const agentQuery = useAgentsQuery();
  const engineQuery = useEngineConnectionsQuery();
  const { data: agents = [] } = agentQuery;
  const account = useAccountPreferences();
  const { ceiling } = useManagedApprovalCeiling();
  const { devices } = useDevicesWithAccess();
  const autopilot = useAutopilotStatus(!readOnly);
  const delegation = useDelegationStatus(!readOnly);
  const delegationShown = useDelegationGrantsShown(!readOnly);
  // A Station lists each retired preview as graduated only where its
  // setting applies: hosted Stations never offer the chat log card or Station
  // tools in chats, and an older Station still shows its preview switch.
  const previews = useFeaturePreviewsQuery().data;
  const settingServed = (previewId: string) =>
    previews?.some(
      ({ id, graduated }) => id === previewId && graduated === true,
    ) === true;
  const chatLogRequestsServed = settingServed('chat-server-log-approval');
  const stationToolsServed = settingServed('station-default-tools');
  const stationDefault =
    savedConfig.defaultApprovalMode ?? 'connection-default';
  const exceptions: PermissionException[] = [];
  for (const [id, mode] of Object.entries(
    account.data?.values.interactiveApprovalModes ?? {},
  )) {
    if (mode)
      exceptions.push({
        id,
        level: 'Engine',
        name: engineDisplayLabel(id) ?? id,
        mode: approvalModeLabel(mode),
        editor: 'Account preferences',
        to: `/settings?view=account-preferences&highlight=personal-${id}-approval`,
      });
  }
  for (const project of projects) {
    if (
      project.defaultApprovalMode ||
      project.defaultApprovalModeSelection === 'last-used'
    )
      exceptions.push({
        id: project.slug,
        level: 'Project',
        name: project.name,
        mode:
          project.defaultApprovalModeSelection === 'last-used'
            ? 'Last used'
            : approvalModeLabel(
                project.defaultApprovalMode ?? 'connection-default',
              ),
        editor: 'Project settings',
        to: `/projects/${encodeURIComponent(project.slug)}/settings?section=new-chat`,
      });
  }
  for (const agent of agents) {
    const mode = agent.execution?.approvalMode;
    if (mode && mode !== 'connection-default')
      exceptions.push({
        id: agent.slug,
        level: 'Agent',
        name: agent.name,
        mode: approvalModeLabel(mode),
        editor: 'Agent settings',
        to: `/agents/${encodeURIComponent(agent.slug)}`,
      });
  }
  const facts = [
    {
      name: 'Station default',
      value: approvalModeLabel(stationDefault),
      to: '#default-approval-mode',
    },
    {
      name: 'Exceptions',
      value:
        agentQuery.isError || account.status === 'error'
          ? 'Partial'
          : agentQuery.isPending || account.status === 'loading'
            ? 'Loading'
            : exceptions.length,
      to: '#permission-exceptions',
    },
    {
      name: 'Devices with access',
      value: devices?.length ?? 'Unavailable',
      to: stationSectionPath('devices'),
    },
    {
      name: 'Managed limit',
      value: ceiling ? approvalModeLabel(ceiling) : 'None',
      to: '#permissions-managed-limit',
    },
  ];
  const settingProps = {
    section: 'permissions',
    embedded: true,
    containerScope: 'station',
    config,
    provenance,
    onChange,
  } as const;

  return (
    <PageSection
      id="section-permissions"
      bodyClassName="content-stack"
      title="Permissions and safety"
      description={`What agents can do without asking across all projects on ${stationName}.`}
    >
      <PageSection
        className="permissions-settings__summary"
        bodyClassName="content-stack"
        headingAs="h3"
        title="How it is set up now"
        description="Select a summary item to open its setting."
        region
      >
        <dl className="permissions-settings__facts" aria-label="At a glance">
          {facts.map(({ name, value, to }) => (
            <div key={name}>
              <dt>
                {to.startsWith('#') ? (
                  <Button
                    variant="ghost"
                    tone="link"
                    size="sm"
                    className="permissions-settings__fact-action"
                    onClick={() => {
                      const target = document.getElementById(to.slice(1));
                      target?.scrollIntoView?.({ block: 'start' });
                      target?.focus({ preventScroll: true });
                    }}
                  >
                    {name}
                  </Button>
                ) : (
                  <InlineLink
                    className="permissions-settings__fact-action"
                    to={to}
                  >
                    {name}
                  </InlineLink>
                )}
              </dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <dl className="permissions-settings__safety" aria-label="Safety status">
          <div>
            <dt>
              Approval guardian{' '}
              <InfoTip label="Saved approval guardian">
                Checks supported approval requests using the Station’s saved
                guardian setting.
              </InfoTip>
            </dt>
            <dd>{savedConfig.approvalGuardian?.enabled ? 'On' : 'Off'}</dd>
          </div>
          <div>
            <dt>
              Autopilot{' '}
              <InfoTip label="Autopilot">{AUTOPILOT_DESCRIPTION}</InfoTip>
            </dt>
            <dd>{autopilot}</dd>
          </div>
          {delegationShown && (
            <div>
              <dt>
                Delegation{' '}
                <InfoTip label="Delegation">
                  Grants specify what delegated work can do and when that access
                  ends.
                </InfoTip>
              </dt>
              <dd>{delegation}</dd>
            </div>
          )}
        </dl>
        <h4>
          Where a chat's mode comes from{' '}
          <InfoTip label="Where a chat's mode comes from">
            Read left to right: the first level with a setting wins.
          </InfoTip>
        </h4>
        <p id="permissions-managed-limit" tabIndex={-1}>
          <strong>Managed limit:</strong>{' '}
          {ceiling ? approvalModeLabel(ceiling) : 'None'}. An organization
          policy can cap every level below.
        </p>
        <ol className="permissions-settings__sources">
          {MODE_SOURCES.map(([level, hint, explanation]) => (
            <li key={level}>
              <strong>{level}</strong>{' '}
              <InfoTip
                label={
                  level === 'Station default'
                    ? 'Station default in a new chat'
                    : level
                }
              >
                {explanation}
              </InfoTip>
              <div>{hint}</div>
            </li>
          ))}
        </ol>
        <PermissionsPreview
          projects={projects}
          agents={agents}
          stationDefault={stationDefault}
        />
      </PageSection>

      <PageSection
        bodyClassName="content-stack"
        headingAs="h3"
        title="Change settings"
        description={
          readOnly
            ? `Station settings on ${stationName} are read only.`
            : `Station defaults apply to ${stationName}.`
        }
        region
      >
        <h4>
          Station default{' '}
          <InfoTip label="Station default">
            Used when nothing above sets a mode.
          </InfoTip>
        </h4>
        <StationConfigSection
          {...settingProps}
          settingKeys={['defaultApprovalMode']}
          readOnly={readOnly}
        />
        <dl className="permissions-settings__modes" aria-label="Approval modes">
          {APPROVAL_MODE_OPTIONS.map(({ value, label, description }) => (
            <div
              key={value}
              data-selected={
                value ===
                  (config.defaultApprovalMode ?? 'connection-default') ||
                undefined
              }
            >
              <dt>{label}</dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
        <PermissionExceptions
          exceptions={exceptions}
          projects={projects}
          agents={agents}
          readOnly={readOnly}
          connectedEngines={
            new Set(
              (engineQuery.data ?? [])
                .map(connectionEngineId)
                .filter((id): id is string => id !== undefined),
            )
          }
        />
        <PageSection headingAs="h4" title="Always-allowed rules">
          {agentQuery.isError || engineQuery.isError ? (
            <ErrorState
              variant="compact"
              title="Couldn’t read agent permission coverage"
              action={
                <Button
                  onClick={() => {
                    if (agentQuery.isError) void agentQuery.refetch();
                    if (engineQuery.isError) void engineQuery.refetch();
                  }}
                >
                  Retry
                </Button>
              }
            />
          ) : agentQuery.isPending || engineQuery.isPending ? (
            <SkeletonBlock label="Reading agent permission coverage" />
          ) : (
            <AgentPermissionRules
              agents={agents}
              engines={engineQuery.data ?? []}
            />
          )}
        </PageSection>
        <PageSection
          id="permissions-safety"
          bodyClassName="content-stack"
          headingAs="h4"
          title="Guard rails and safety"
        >
          <p>
            <strong>Session grants.</strong> Granted in an approval and expire
            when the chat session ends.
          </p>
          <StationConfigSection
            {...settingProps}
            settingKeys={[
              'approvalGuardian',
              ...(chatLogRequestsServed
                ? (['chatServerLogApproval'] as const)
                : []),
              ...(stationToolsServed ? (['stationDefaultTools'] as const) : []),
            ]}
            readOnly={readOnly}
          />
          {!readOnly && (
            <>
              <AutopilotGrantSettings />
              <DelegationGrantSettings />
            </>
          )}
        </PageSection>
      </PageSection>
    </PageSection>
  );
}
