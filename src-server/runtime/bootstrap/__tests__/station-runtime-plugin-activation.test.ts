import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  createPluginActivationSession,
  deferPluginActivationNotification,
  deliverPluginActivationNotifications,
  type PluginActivationComposition,
  pluginActivationCompositionPermit,
  pluginActivationProviderReadView,
  pluginActivationProviderReadViewCurrent,
  pluginActivationProviderViewPermit,
  registerPluginActivation,
} from '../../../services/plugins/plugin-activation-composition.js';
import {
  PLUGIN_ACTIVATION_STOPPED_REASON,
  StationRuntime,
} from '../station-runtime.js';

/** A real mutation barrier, admission journal and one pending plugin. */
function activationFixture(verifyResources = async () => {}) {
  const root = mkdtempSync(
    join(tmpdir(), 'station-runtime-plugin-activation-'),
  );
  const store = new EventStore(join(root, 'events.sqlite'));
  const runtime = Object.create(StationRuntime.prototype) as any;
  runtime.agentConfigurationRevision = 0;
  runtime.agentConfigurationMutationQueue = Promise.resolve();
  runtime.agentConfigurationPersistenceQueue = Promise.resolve();
  runtime.agentConfigurationMutationsClosed = false;
  runtime.agentConfigurationActivationDeadlineMs = 30;
  runtime.agentMetadataMap = new Map();
  runtime.timers = [];
  runtime.logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  runtime.scheduleAgentConfigurationReconciliation = vi.fn();
  // The journal is frozen, so completions are counted through a wrapper the
  // runtime and the session both hold.
  const recorded = store.createPackageMcpAdmissionJournal();
  const complete = vi.fn(recorded.completeActivation);
  const journal = Object.freeze({ ...recorded, completeActivation: complete });
  runtime.orchestrationEventStore = {
    createPackageMcpAdmissionJournal: () => journal,
  };
  runtime.providerService = { getLaunchabilityRevision: () => 1 };
  runtime.configLoader = { getLaunchabilityRevision: () => 1 };
  const digest = `sha256:${'a'.repeat(64)}`;
  const origin = 'b'.repeat(64);
  const record = journal.recordInstallation({
    pluginId: 'fixture',
    contentDigest: digest,
    origin,
    previous: null,
    activationPlan: {
      version: 1,
      artifactDigest: digest,
      descriptorDigest: digest,
      sourceDigest: digest,
      origin,
      consent: {
        kind: 'no-operator-decision',
        caller: 'runtime-owner-fixture',
      },
      previous: null,
      agents: [],
      ownedDependencies: [],
    },
  });
  if (record.state !== 'recorded') throw new Error('Fixture record refused');
  const session = createPluginActivationSession();
  const permit = registerPluginActivation(
    session,
    journal,
    record.installation,
    verifyResources,
  );
  return {
    runtime,
    journal,
    complete,
    record,
    session,
    permit,
    dispose() {
      for (const timer of runtime.timers) clearTimeout(timer);
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

// Real runtime mutation/barrier and journal; the model/Agent rebuild is the
// controlled asynchronous seam. This does not claim a full provider journey.
test.each(['applied', 'failed', 'deadline'] as const)(
  'runtime-owned plugin activation publishes readiness only after applied composition: %s',
  async (outcome) => {
    const { runtime, journal, record, session, permit, dispose } =
      activationFixture();
    const providerView = pluginActivationProviderReadView(session);
    expect(pluginActivationProviderReadViewCurrent({} as never)).toBe(false);
    expect(
      pluginActivationProviderViewPermit(providerView, journal, 'fixture'),
    ).toBe(permit);
    const observations: Array<{ ready: boolean; revision: number }> = [];
    const notify = vi.fn(() => {
      observations.push({
        ready: journal.admissionOpen(record.installation),
        revision: runtime.agentConfigurationRevision % 2,
      });
      throw new Error('Injected observer failure');
    });
    deferPluginActivationNotification(session, notify);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let composition: PluginActivationComposition | undefined;
    runtime.reloadConfigurationFromDisk = vi.fn(
      async (capability: PluginActivationComposition) => {
        composition = capability;
        expect(pluginActivationProviderReadViewCurrent(providerView)).toBe(
          true,
        );
        expect(
          pluginActivationProviderViewPermit(
            pluginActivationProviderReadView(capability),
            journal,
            'fixture',
          ),
        ).toBe(permit);
        expect(
          pluginActivationCompositionPermit(capability, journal, 'fixture'),
        ).toBe(permit);
        expect(journal.admissionOpen(record.installation)).toBe(false);
        if (outcome === 'failed') throw new Error('Injected rebuild failure');
        await blocked;
      },
    );
    let receipt: { status: string; reason?: string } | undefined;
    try {
      const pending = runtime.applyAgentConfigurationMutation(
        async (begin: () => void, activation: typeof receipt) => {
          receipt = activation;
          begin();
          return { persisted: true };
        },
        { pluginActivation: session },
      );
      await vi.waitFor(() => expect(composition).toBeDefined(), {
        interval: 1,
      });
      if (outcome === 'applied') {
        expect(journal.admissionOpen(record.installation)).toBe(false);
        expect(runtime.agentConfigurationRevision % 2).toBe(1);
        expect(notify).not.toHaveBeenCalled();
        release();
      }
      expect(await pending).toEqual({ persisted: true });
      expect(receipt?.status).toBe(
        outcome === 'applied' ? 'applied' : 'pending',
      );
      // Nothing resumes a plugin activation that did not complete, so its
      // receipt must not say one is continuing.
      expect(receipt?.reason).toBe(
        outcome === 'applied' ? undefined : PLUGIN_ACTIVATION_STOPPED_REASON,
      );
      // Readers branch on this structured field, never on the reason text.
      expect((receipt as { recovery?: string } | undefined)?.recovery).toBe(
        outcome === 'applied' ? undefined : 'required',
      );
      expect(journal.admissionOpen(record.installation)).toBe(
        outcome === 'applied',
      );
      expect(
        pluginActivationCompositionPermit(composition, journal, 'fixture'),
      ).toBeUndefined();
      expect(pluginActivationProviderReadViewCurrent(providerView)).toBe(false);
      expect(
        pluginActivationProviderViewPermit(providerView, journal, 'fixture'),
      ).toBeUndefined();
      expect(notify).toHaveBeenCalledTimes(outcome === 'applied' ? 1 : 0);
      expect(observations).toEqual(
        outcome === 'applied' ? [{ ready: true, revision: 0 }] : [],
      );
      deliverPluginActivationNotifications(session, runtime.logger.warn);
      expect(notify).toHaveBeenCalledTimes(outcome === 'applied' ? 1 : 0);
      if (outcome === 'applied')
        expect(runtime.logger.warn).toHaveBeenCalledWith(
          'Plugin readiness notification failed',
          { error: expect.any(Error) },
        );
      // A timed-out pass resuming later cannot publish readiness.
      release();
      await Promise.resolve();
      await Promise.resolve();
      if (outcome !== 'applied')
        expect(journal.admissionOpen(record.installation)).toBe(false);
    } finally {
      release();
      dispose();
    }
  },
);

// The setting changes inside the reload, so its real generation guard refuses
// the pass. Nothing here depends on host load.
test.each([
  { changes: 1, status: 'applied', passes: 2 },
  { changes: Number.POSITIVE_INFINITY, status: 'pending', passes: 3 },
])(
  'a setting saved during $changes reload pass(es) leaves the plugin $status',
  async ({ changes, status, passes }) => {
    const { runtime, journal, complete, record, session, dispose } =
      activationFixture();
    let revision = 1;
    runtime.agentConfigurationActivationDeadlineMs = 10_000;
    runtime.configLoader = { getLaunchabilityRevision: () => revision };
    const notify = vi.fn();
    deferPluginActivationNotification(session, notify);
    let remaining = changes;
    runtime.reloadConfigurationFromDisk = vi.fn(
      async (composition: PluginActivationComposition) => {
        const before = runtime.captureAgentConfigurationRevisions(composition);
        await Promise.resolve();
        if (remaining > 0) {
          remaining -= 1;
          revision += 1;
        }
        runtime.assertAgentConfigurationRevisions(before, composition);
      },
    );
    let receipt: { status: string; recovery?: string } | undefined;
    const persist = vi.fn(
      async (begin: () => void, activation: typeof receipt) => {
        receipt = activation;
        begin();
      },
    );
    try {
      await runtime.applyAgentConfigurationMutation(persist, {
        pluginActivation: session,
      });
      expect(receipt?.status).toBe(status);
      expect(receipt?.recovery).toBe(
        status === 'applied' ? undefined : 'required',
      );
      expect(runtime.reloadConfigurationFromDisk).toHaveBeenCalledTimes(passes);
      // Reloading again never installs, admits or announces the plugin again.
      const once = status === 'applied' ? 1 : 0;
      expect(persist).toHaveBeenCalledOnce();
      expect(complete).toHaveBeenCalledTimes(once);
      expect(notify).toHaveBeenCalledTimes(once);
      expect(journal.admissionOpen(record.installation)).toBe(
        status === 'applied',
      );
    } finally {
      dispose();
    }
  },
);

test('an activation abandoned at its deadline does not reload again', async () => {
  const { runtime, journal, record, session, dispose } = activationFixture();
  let resume!: () => void;
  const stalled = new Promise<void>((resolve) => {
    resume = resolve;
  });
  runtime.reloadConfigurationFromDisk = vi.fn(
    async (composition: PluginActivationComposition) => {
      const before = runtime.captureAgentConfigurationRevisions(composition);
      await stalled;
      runtime.assertAgentConfigurationRevisions(before);
    },
  );
  try {
    await runtime.applyAgentConfigurationMutation(
      async (begin: () => void) => begin(),
      { pluginActivation: session },
    );
    resume();
    await vi.waitFor(() =>
      expect(runtime.logger.error).toHaveBeenCalledWith(
        'Abandoned runtime activation failed',
        expect.anything(),
      ),
    );
    expect(runtime.reloadConfigurationFromDisk).toHaveBeenCalledOnce();
    expect(journal.admissionOpen(record.installation)).toBe(false);
  } finally {
    resume();
    dispose();
  }
});

// Reloading again must not outlive the approval it is acting on.
test.each(['removed', 'changed'] as const)(
  'a plugin %s between reload passes is not activated by the next pass',
  async (event) => {
    let changed = false;
    const { runtime, journal, complete, record, session, dispose } =
      activationFixture(async () => {
        if (changed) throw new Error('Plugin activation artifact changed');
      });
    let revision = 1;
    runtime.agentConfigurationActivationDeadlineMs = 10_000;
    runtime.configLoader = { getLaunchabilityRevision: () => revision };
    let passes = 0;
    runtime.reloadConfigurationFromDisk = vi.fn(
      async (composition: PluginActivationComposition) => {
        const before = runtime.captureAgentConfigurationRevisions(composition);
        passes += 1;
        if (passes === 1) {
          revision += 1;
          if (event === 'removed')
            expect(journal.requestRetirement(record.installation).state).toBe(
              'committed',
            );
          else changed = true;
        }
        runtime.assertAgentConfigurationRevisions(before, composition);
      },
    );
    let receipt: { status: string; recovery?: string } | undefined;
    try {
      await runtime.applyAgentConfigurationMutation(
        async (begin: () => void, activation: typeof receipt) => {
          receipt = activation;
          begin();
        },
        { pluginActivation: session },
      );
      expect(receipt).toMatchObject({
        status: 'pending',
        recovery: 'required',
      });
      expect(complete).not.toHaveBeenCalled();
      expect(journal.admissionOpen(record.installation)).toBe(false);
    } finally {
      dispose();
    }
  },
);
