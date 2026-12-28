import type {
  ACPConnectionConfig,
  ACPStatusValue,
} from '@kontourai/station-contracts/acp';
import {
  ENGINE_SIGN_IN_REQUIRED_CODE,
  isAcpFamilyEngine,
} from '@kontourai/station-contracts/provider';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { loadOrCreateAgentRegistry } from '../../domain/agent-registry.js';
import type { ConfigLoader } from '../../domain/config-loader.js';
import { listProviders } from '../../providers/registries/registry.js';
import {
  assertEngineAllowedByManagedPolicy,
  isManagedEngineRefusal,
} from '../../security/managed-engine-limits.js';
import type { ACPManager } from '../../services/acp/acp-bridge.js';
import { stationOwnsEngineSignIn } from '../../services/acp/acp-engine-descriptors.js';
import { engineSignInStatus } from '../../services/acp/engine-auth-status.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import type { ThreadInboxDeliveryPorts } from '../../services/orchestration/thread-inbox.js';
import { mergeRuntimeACPConnections } from '../bootstrap/runtime-background-tasks.js';

type Readiness = NonNullable<ThreadInboxDeliveryPorts['engineReadiness']>;
type Decision = Awaited<ReturnType<Readiness['check']>>;

function refused(reasonCode: string, reason: string) {
  return { kind: 'refused' as const, reasonCode, reason };
}

function signInRequired() {
  return refused(
    ENGINE_SIGN_IN_REQUIRED_CODE,
    'Sign in again in Engines, then send this message.',
  );
}

/** The configured engine's name is local. Never publish a probe's error text. */
export function inboxEngineDecision(
  connection: ACPConnectionConfig | undefined,
  enabled: boolean,
  probe:
    | { status: ACPStatusValue; lastError?: { code?: string; phase: string } }
    | undefined,
): Decision {
  if (!connection)
    return refused(
      'engine_removed',
      'This engine was removed. Add it again in Engines.',
    );
  try {
    assertEngineAllowedByManagedPolicy('acp', connection);
  } catch (error) {
    if (!isManagedEngineRefusal(error)) throw error;
    return refused(
      'engine_not_allowed',
      'This engine isn’t allowed. Ask your administrator.',
    );
  }
  if (!enabled || connection.enabled === false)
    return refused(
      'engine_disabled',
      'This engine is off. Turn it on in Engines.',
    );
  if (probe?.status === 'available') return;
  const failure = probe?.lastError;
  if (probe?.status === 'unavailable') {
    if (failure?.code === ENGINE_SIGN_IN_REQUIRED_CODE) return signInRequired();
    if (failure?.code === 'engine-update-required')
      return refused(
        'engine_update_required',
        'Update this engine, then send this message.',
      );
    if (failure?.code === 'managed-runtime-not-installed')
      return refused(
        'engine_not_installed',
        'Install this engine, then send this message.',
      );
    if (failure?.phase === 'spawn')
      return refused(
        'engine_start_failed',
        'This engine couldn’t start. Check its setup in Engines.',
      );
  }
  // A missing probe can mean startAll hasn't run. A deadline says nothing
  // about whether the next background check will succeed.
  const name = connection.name?.trim() || 'the engine';
  return {
    kind: 'waiting',
    reason: `Waiting for ${name} to start`,
    slowReason: `${connection.name?.trim() || 'The engine'} still hasn’t started. Check it in Engines.`,
  };
}

export function inboxEngineReadiness(
  store: EventStore,
  {
    configLoader,
    acpBridge,
    eventBus,
    getAgentConfigurationRevision,
    getAgentConfigurationQueue,
  }: {
    configLoader: ConfigLoader;
    acpBridge: ACPManager;
    eventBus: EventBus;
    getAgentConfigurationRevision: () => number | null;
    getAgentConfigurationQueue?: () => Promise<void>;
  },
): Readiness {
  // The last handshake can start a catalog refresh without a subsequent
  // AGENTS_CHANGED. Observe each queue tail once, even if the refresh failed
  // and the revision is still unavailable. Never hold up a check on it.
  let observed: Promise<void> | undefined;
  let wakeInbox: (() => void) | undefined;
  function watchRefresh() {
    const pending = getAgentConfigurationQueue?.();
    if (!pending || pending === observed) return;
    observed = pending;
    void pending.then(() => wakeInbox?.());
  }

  // One read for chats woken together. Never retain a snapshot across drives.
  let reading: ReturnType<typeof readConnections> | undefined;
  async function readConnections() {
    const [saved, app, registry] = await Promise.all([
      configLoader.loadACPConfig(),
      configLoader.loadAppConfig(),
      loadOrCreateAgentRegistry(configLoader),
    ]);
    const registered = new Set<string>(
      registry.engineConnections.map(({ id }) => id),
    );
    const configs: ACPConnectionConfig[] = mergeRuntimeACPConnections(
      saved.connections,
      listProviders('acpConnections'),
    );
    const probes = acpBridge.getStatus().connections;
    const decisions = new Map<string, Promise<Decision>>();
    async function decide(id: string): Promise<Decision> {
      const config = registered.has(id)
        ? configs.find((item) => item.id === id)
        : undefined;
      const probe = probes.find((entry) => entry.id === id);
      const decision = inboxEngineDecision(
        config,
        app.agentConnections?.acp?.enabled !== false,
        probe,
      );
      if (decision || !config) return decision;
      // Some managed engines answer initialize even when signed out.
      // Read only Station's own status. No external command or cached
      // rejection of a previous prompt can decide this message.
      if (stationOwnsEngineSignIn(config)) {
        const status = await engineSignInStatus(config, {
          detectOnly: true,
          commandOnly: true,
        });
        if (status.state === 'unauthenticated') return signInRequired();
      }
      if (getAgentConfigurationRevision() === null) {
        watchRefresh();
        const name = config.name?.trim() || 'the engine';
        return {
          kind: 'waiting',
          reason: `Waiting for Station to load ${name}`,
          slowReason: `Station is still loading ${name}. Check it in Engines.`,
        };
      }
    }
    return (id: string) => {
      const pending = decisions.get(id) ?? decide(id);
      decisions.set(id, pending);
      return pending;
    };
  }
  return {
    check(threadId) {
      const session = store.readSessionByThread(threadId);
      if (!isAcpFamilyEngine(session?.provider)) return;
      const id = store.readSessionConnectionId(threadId);
      if (!id) return;
      reading ??= readConnections().finally(() => {
        reading = undefined;
      });
      return reading.then((decide) => decide(id));
    },
    changed(conversationId) {
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_INBOX_CHANGED, {
        conversationId,
      });
    },
    subscribe(wake) {
      wakeInbox = wake;
      const unsubscribe = eventBus.subscribe(({ event }) => {
        if (event === SERVER_EVENTS.AGENTS_CHANGED) wake();
      });
      return () => {
        wakeInbox = undefined;
        unsubscribe();
      };
    },
  };
}
