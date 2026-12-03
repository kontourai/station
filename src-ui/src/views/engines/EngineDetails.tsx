import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { useNewChatDefaultEngineId } from '../../hooks/useNewChatDefaultEngineId';
import {
  runtimeCatalogSourceLabel,
  runtimeCatalogVisibleModels,
} from '../../utils/execution';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';
import './EngineDetails.css';

/** "Passed 2m ago": the last check Station recorded for this engine, if any. */
function lastCheck(connection: AgentConnectionView): string {
  const smoke = connection.readinessEvidence?.smoke;
  const check = connection.readinessEvidence?.check;
  const at = smoke?.testedAt ?? check?.checkedAt;
  if (!at) return 'Not checked';
  const failed = smoke?.testedAt
    ? smoke.status === 'failed'
    : check?.status === 'failed';
  return `${failed ? 'Failed' : 'Passed'} ${relativeTimeAgoFromIso(at)}`;
}

/**
 * What is true of the engine, in one list: who owns its sign-in, its models,
 * its last check and whether new chats start on it. Facts only; the status is
 * the pill beside the name.
 */
export function EngineDetails({
  connection,
  engineOn,
  signInOwner,
}: {
  connection: AgentConnectionView;
  engineOn: boolean;
  /** Where the sign-in lives: the engine's own, or the provider it goes through. */
  signInOwner: string;
}) {
  const defaultId = useNewChatDefaultEngineId();
  const models = runtimeCatalogVisibleModels(connection).length;
  const source = connection.runtimeCatalog?.source ?? 'none';
  const rows: Array<[string, string]> = [
    ['Sign-in', signInOwner],
    [
      'Models',
      models > 0
        ? `${models} · ${runtimeCatalogSourceLabel(source).toLowerCase()}`
        : engineOn
          ? 'Not reported'
          : 'Listed when on',
    ],
    ['Last check', lastCheck(connection)],
    ...(defaultId === connection.id
      ? ([['Default for', 'New chats']] as Array<[string, string]>)
      : []),
  ];
  return (
    <section className="engine-details" aria-label="Details">
      <h3 className="engine-details__heading">Details</h3>
      <dl className="engine-details__list">
        {rows.map(([term, description]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{description}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
