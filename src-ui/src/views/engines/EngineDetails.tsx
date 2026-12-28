import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { Fragment, type ReactNode } from 'react';
import { asksForSignIn } from '../../components/engine-sign-in/account-sign-in-engine';
import { InlineLink } from '../../components/InlineLink';
import { PageSection } from '../../components/PageSection';
import { useEngineDefaultFor } from '../../hooks/useEngineDefaultFor';
import type { AgentSummary } from '../../types';
import {
  runtimeCatalogSourceLabel,
  runtimeCatalogVisibleModels,
} from '../../utils/execution';
import { waitLabel } from '../../utils/readiness-wait';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';

/**
 * "Passed 2m ago": the last check Station recorded for this engine, if any.
 * An engine's own checks (a connection check, a provider check) come first.
 * An ACP engine has neither until one is run, but Station observes its
 * handshake every time it connects: that observation, and whether the engine
 * reads ready after it, is its check.
 */
function lastCheck(connection: AgentConnectionView): string {
  const smoke = connection.readinessEvidence?.smoke;
  const check = connection.readinessEvidence?.check;
  const recorded = smoke?.testedAt ?? check?.checkedAt;
  const at = recorded ?? connection.lastCheckedAt;
  if (!at) return waitLabel(connection) ?? 'No connection check yet';
  const failed = smoke?.testedAt
    ? smoke.status === 'failed'
    : check?.checkedAt
      ? check.status === 'failed'
      : connection.status !== 'ready' && !connection.readiness;
  return `${failed ? 'Failed' : 'Passed'} ${relativeTimeAgoFromIso(at)}`;
}

/**
 * What is true of the engine, in one list: its version where it reports one,
 * who owns its sign-in, its models, its last check and what starts on it (new
 * chats, Projects). Facts only; the status is the pill beside the name.
 */
export function EngineDetails({
  connection,
  engineOn,
  signInOwner,
  version,
  usedBy = [],
}: {
  connection: AgentConnectionView;
  engineOn: boolean;
  /** Where the sign-in lives: the engine's own, or the provider it goes through. */
  signInOwner: string;
  /** The version the engine reports; absent when it reports none. */
  version?: string | undefined;
  usedBy?: readonly AgentSummary[];
}) {
  const defaultFor = useEngineDefaultFor(connection.id);
  const models = runtimeCatalogVisibleModels(connection).length;
  const source = connection.runtimeCatalog?.source ?? 'none';
  const rows: Array<[string, ReactNode]> = [
    ...(version ? ([['Version', version]] as Array<[string, string]>) : []),
    ['Sign-in', signInOwner],
    [
      'Models',
      models > 0
        ? `${models} · ${runtimeCatalogSourceLabel(source).toLowerCase()}`
        : engineOn
          ? // Without a catalog the engine is still being asked for one.
            connection.runtimeCatalog
            ? 'Not reported'
            : (waitLabel(connection) ?? 'Checking…')
          : 'Listed when on',
    ],
    // An engine that wants a sign-in says so beside its name.
    ...(asksForSignIn(connection)
      ? []
      : ([['Last check', lastCheck(connection)]] as Array<
          [string, ReactNode]
        >)),
    [
      'Used by',
      usedBy.length === 0
        ? 'No agents'
        : usedBy.map((agent, index) => (
            <Fragment key={agent.slug}>
              {index > 0 && ', '}
              <InlineLink to={`/agents/${encodeURIComponent(agent.slug)}`}>
                {agent.name}
              </InlineLink>
            </Fragment>
          )),
    ],
    ...(defaultFor.length > 0
      ? ([['Default for', defaultFor.join(' · ')]] as Array<[string, string]>)
      : []),
  ];
  return (
    <PageSection title="Details" headingAs="h2">
      <dl className="page-facts">
        {rows.flatMap(([term, description]) => [
          <dt key={`${term}-term`}>{term}</dt>,
          <dd key={`${term}-value`}>{description}</dd>,
        ])}
      </dl>
    </PageSection>
  );
}
