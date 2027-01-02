import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { Fragment, type ReactNode } from 'react';
import { asksForSignIn } from '../../components/engine-sign-in/account-sign-in-engine';
import { InlineLink } from '../../components/InlineLink';
import { PageSection } from '../../components/PageSection';
import { Skeleton } from '../../components/state';
import { useEngineDefaultFor } from '../../hooks/useEngineDefaultFor';
import type { AgentSummary } from '../../types';
import {
  runtimeCatalogSourceLabel,
  runtimeCatalogVisibleModels,
} from '../../utils/execution';
import { stillAnswering, waitLabel } from '../../utils/readiness-wait';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';

/**
 * "Passed 2m ago": the last check Station recorded for this engine, if any.
 * An engine's own checks (a connection check, a provider check) come first.
 * An ACP engine has neither until one is run, but Station observes its
 * handshake every time it connects, and says that it connected.
 */
function lastCheck(connection: AgentConnectionView): string {
  const smoke = connection.readinessEvidence?.smoke;
  const check = connection.readinessEvidence?.check;
  const recorded = smoke?.testedAt ?? check?.checkedAt;
  const at = recorded ?? connection.lastCheckedAt;
  const waiting = waitLabel(connection);
  if (waiting && !recorded) return waiting;
  if (!at) return 'No connection check yet';
  const ago = relativeTimeAgoFromIso(at);
  if (smoke?.testedAt && smoke.reasonCode === 'unexpected-response')
    return `Unclear answer ${ago}`;
  // A handshake is no check: the page says "Not checked" beside it.
  if (!recorded)
    return `${connection.status === 'ready' ? 'Connected' : 'Failed'} ${ago}`;
  const failed = smoke?.testedAt
    ? smoke.status === 'failed'
    : check?.status === 'failed';
  return `${failed ? 'Failed' : 'Passed'} ${ago}`;
}

function modelSummary(connection: AgentConnectionView, engineOn: boolean) {
  const models = runtimeCatalogVisibleModels(connection).length;
  const source = connection.runtimeCatalog?.source ?? 'none';
  if (models)
    return `${models} · ${runtimeCatalogSourceLabel(source).toLowerCase()}`;
  if (!engineOn) return 'Listed when on';
  if (connection.runtimeCatalog) return 'Not reported';
  const waiting = waitLabel(connection);
  if (waiting) return waiting;
  if (!stillAnswering([connection]).length) return 'Not reported';
  return (
    <span role="status" aria-label="Checking available models">
      <Skeleton variant="line" width="6em" />
    </span>
  );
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
  const rows: Array<[string, ReactNode]> = [
    ...(version ? ([['Version', version]] as Array<[string, string]>) : []),
    ['Sign-in', signInOwner],
    ['Models', modelSummary(connection, engineOn)],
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
