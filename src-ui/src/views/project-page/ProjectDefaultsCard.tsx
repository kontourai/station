import type { ApiRequestScope } from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { Button } from '../../components/Button';
import { StartApprovalSummary } from '../../components/chat-start/StartApprovalSummary';
import type { ProjectStartDefaults } from '../../components/home/HomeStartComposer';
import { PageSection } from '../../components/PageSection';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

function DefaultAccount({
  id,
  scope,
  agentProfile,
}: {
  id: string;
  scope: ApiRequestScope;
  agentProfile?: string | null;
}) {
  const accounts = useEngineAccountsQuery(id, scope, true);
  const ref =
    agentProfile === undefined
      ? (accounts.data?.activeProfileRef ?? null)
      : agentProfile;
  const current = !accounts.isError
    ? accounts.data?.accounts.find((account) => account.ref === ref)
    : undefined;
  // The row arrived with the accounts read and pushed Approvals and the cards
  // below down; while that read is out it holds its line.
  if (accounts.isPending)
    return (
      <>
        <dt>Account</dt>
        <dd className="project-overview__pending">Checking</dd>
      </>
    );
  return current?.label ? (
    <>
      <dt>Account</dt>
      <dd>{current.label}</dd>
    </>
  ) : null;
}

export function ProjectDefaultsCard({
  defaults,
  onChange,
}: {
  defaults: ProjectStartDefaults;
  onChange: () => void;
}) {
  const scope = useHostRequestAuthorityScope();
  return (
    <PageSection
      title="New chats start on"
      actions={
        <Button variant="ghost" onClick={onChange}>
          Change
        </Button>
      }
    >
      {defaults.agent ? (
        <dl className="page-facts project-overview__facts">
          <dt>Engine</dt>
          <dd>{defaults.engineLabel ?? defaults.agent.name}</dd>
          {defaults.modelLabel && (
            <>
              <dt>Model</dt>
              <dd>{defaults.modelLabel}</dd>
            </>
          )}
          {defaults.providerLabel && (
            <>
              <dt>Provider</dt>
              <dd>{defaults.providerLabel}</dd>
            </>
          )}
          {scope && defaults.engineConnectionId && (
            <DefaultAccount
              id={defaults.engineConnectionId}
              scope={scope}
              agentProfile={defaults.agent.execution?.credentialProfileRef}
            />
          )}
          <dt>Approvals</dt>
          <dd>
            <StartApprovalSummary
              agent={defaults.agent}
              projectDefault={defaults.approvals.approvalProjectDefault}
              projectDefaultUnavailable={
                defaults.approvals.approvalProjectDefaultUnavailable
              }
              acpConnections={defaults.approvals.approvalConnections}
            />
          </dd>
        </dl>
      ) : (
        <p>No engine chosen yet</p>
      )}
    </PageSection>
  );
}
