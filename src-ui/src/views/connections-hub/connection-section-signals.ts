/**
 * The facts the Customize page renders about each connection-backed item —
 * how many things it holds, and which of them need you — derived ONCE (lane
 * design P5).
 *
 * There used to be two attention derivations: the old section rail's, and
 * the retired `/connections` resolver's, which read `/api/connections` raw
 * and ignored Knowledge entirely. So the rail could show a warn dot on
 * Knowledge while the resolver sent the user to Models. Anything that says
 * which item needs attention asks this one derivation.
 *
 * What raises a dot is only a failure Station recorded (see
 * `ConnectionHealth.needsAttention`): an engine that cannot start or whose
 * sign-in or install is unmet, a provider whose check failed or whose key is
 * missing, a tool server whose last probe failed. Turned off on purpose,
 * found but not connected, saved but untested and a search model not set up
 * are resting states and raise nothing. Agents and Skills record no
 * readiness, and Knowledge records none either, so they never raise one.
 */

import type { IntegrationViewModel } from '@kontourai/station-sdk';
import {
  useEngineConnectionsQuery,
  useIntegrationsQuery,
  useModelConnectionsQuery,
} from '@kontourai/station-sdk';
import { useManagedEngineStateFor } from '../../hooks/useManagedEngines';
import type { ProviderConnection } from '../provider-settings/types';
import { filterModelProviders } from '../provider-settings/utils';
import { useSubscriptionProviders } from '../providers/useSubscriptionProviders';
import {
  deriveConnectionHealth,
  engineHealthInput,
  modelHealthInput,
} from './connection-health';
import {
  type ConnectionProblem,
  connectionProblem,
} from './connection-problems';
import type { ConnectionSectionId } from './connection-sections';

interface ConnectionSectionSignals {
  /** Null where a number would not mean anything to a reader. */
  count: (id: ConnectionSectionId) => number | null;
  /** The recorded failures behind an item's dot; empty means no dot. */
  problems: (id: ConnectionSectionId) => ConnectionProblem[];
  needsAttention: (id: ConnectionSectionId) => boolean;
}

/**
 * A tool server's last probe failed. A server that is off was turned off on
 * purpose, and a probe that never ran is not a failure. Whether the failure
 * is a sign-in is the probe's own authorization record.
 */
function toolProblem(item: IntegrationViewModel): ConnectionProblem | null {
  const probe = item.probe;
  if (item.enabled === false || !probe || probe.ok) return null;
  const name = item.displayName ?? item.id;
  const route = `/customize/tools/${encodeURIComponent(item.id)}`;
  const state = probe.authorization?.state;
  const key = `tool:${item.id}`;
  if (
    state === 'never-authorized' ||
    state === 'awaiting-operator-consent' ||
    state === 'authorization-failed' ||
    state === 'token-expired-refresh-failed'
  )
    return {
      key,
      words: `${name} needs sign-in`,
      fix: { label: 'Sign in', route },
    };
  if (state === 'client-id-required')
    return {
      key,
      words: `${name} needs setup`,
      fix: { label: 'Set up', route },
    };
  return {
    key,
    words: `${name} couldn't connect`,
    fix: {
      label: 'Check connection',
      route,
      check: { kind: 'tool', id: item.id },
    },
  };
}

export function useConnectionSectionSignals({
  providerCount = false,
}: {
  /**
   * The view draws the Providers count. Only then does Station read the
   * accounts of engines that go through a proxy key (the count needs them);
   * every other caller keeps the dots and the other counts and makes no
   * account request.
   */
  providerCount?: boolean;
} = {}): ConnectionSectionSignals {
  const modelsQuery = useModelConnectionsQuery();
  const connections = modelsQuery.data ?? [];
  const enginesQuery = useEngineConnectionsQuery();
  const toolsQuery = useIntegrationsQuery();
  const engines = enginesQuery.data ?? [];
  const tools = toolsQuery.data ?? [];
  const managedStateFor = useManagedEngineStateFor();

  /**
   * Live capture caught both halves of getting the counts wrong: "Models 1"
   * beside a Models section reading "No model connections yet" (the count
   * included the built-in vector store, which the Models list filters out
   * because it is neither an LLM nor an embedding provider), and "Engines 0"
   * beside a list of three engines (the count read `/api/connections`, the
   * list reads `/api/connections/agents`).
   *
   * archive#3747 closes the first half at its root: the count now reads the
   * SAME route the Models list reads (`/api/connections/models`, LLM-capable
   * by contract) instead of reading the full projection and re-deriving
   * membership with a client-side filter. `filterModelProviders` with an empty
   * search is now a no-op pass-through; it is left in place because it is the
   * one place the Models list's ORDERING and search live, and a count derived
   * from a different expression than the list is what produced this bug the
   * first time.
   */
  const models = filterModelProviders(connections as ProviderConnection[], '');
  const subscriptions = useSubscriptionProviders(engines, models, {
    enabled: providerCount,
  });

  // A count is a claim about a list, so it needs the list: while a read is
  // pending, or after it failed with nothing to show, there is no number.
  const count = (id: ConnectionSectionId): number | null => {
    if (id === 'engines') return enginesQuery.data ? engines.length : null;
    if (id === 'tools') return toolsQuery.data ? tools.length : null;
    // A provider is a subscription signed in through an engine or a key or
    // local model Station keeps: the two groups the Providers page lists.
    // Both reads must have answered and the last refresh of neither may have
    // failed (a failed refresh keeps its old data, which is not a count), and
    // every proxied engine's own accounts must be read (not pending, not
    // failed): a count that leaves one out would say less than the page.
    if (id === 'providers')
      return providerCount &&
        enginesQuery.data &&
        modelsQuery.data &&
        !enginesQuery.isError &&
        !modelsQuery.isError &&
        !subscriptions.pending &&
        !subscriptions.unavailable
        ? subscriptions.providers.length + models.length
        : null;
    // Knowledge holds one store and one search model, not a list: "2" beside
    // it counted settings.
    return null;
  };

  const problems = (id: ConnectionSectionId): ConnectionProblem[] => {
    // Knowledge records no readiness: a store with no search model is a
    // resting state the page itself explains, so it never raises a problem.
    if (id === 'knowledge') return [];
    // CI-R3: `connected` is "an agent session currently holds a client",
    // which is false for every tool server — including the built-ins — until
    // a turn runs, so deriving attention from it put a warn dot on a healthy
    // section forever. A probe that FAILED is the observation that means
    // attention; never-probed is not a failure.
    if (id === 'tools') return tools.flatMap((item) => toolProblem(item) ?? []);
    if (id === 'providers')
      return models.flatMap(
        (item) =>
          connectionProblem(deriveConnectionHealth(modelHealthInput(item)), {
            kind: 'provider',
            id: item.id,
            name: item.name,
            route: `/customize/providers/${encodeURIComponent(item.id)}`,
          }) ?? [],
      );
    // Engines the list does not show (supported, never added) claim nothing
    // here either. A managed policy that refuses an engine is not something
    // the reader can fix, so it is never a problem.
    return engines
      .filter((engine) => engine.setup?.state !== 'available')
      .flatMap(
        (engine) =>
          connectionProblem(
            deriveConnectionHealth(engineHealthInput(engine), {
              policyDisallowed: managedStateFor(engine)?.disallowed === true,
            }),
            {
              kind: 'engine',
              id: engine.id,
              name: engine.name,
              route: `/customize/engines/${encodeURIComponent(engine.id)}`,
            },
          ) ?? [],
      );
  };

  return {
    count,
    problems,
    needsAttention: (id) => problems(id).length > 0,
  };
}
