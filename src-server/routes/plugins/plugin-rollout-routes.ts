import { isCanonicalPluginId } from '@kontourai/station-contracts/plugin';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import type { Hono } from 'hono';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import type { PluginBrowserRecovery } from '../../services/plugins/plugin-browser-recovery.js';
import { recordRolloutInstallAttribution } from '../../services/plugins/plugin-install-attribution.js';
import {
  installPluginFromSource,
  type PluginInstallTransactionDeps,
} from '../../services/plugins/plugin-install-transaction.js';
import { ReleaseRefusal } from '../../services/plugins/plugin-release-feed.js';
import {
  PluginRollouts,
  updateCommand,
} from '../../services/plugins/plugin-rollout.js';
import type { RolloutRuntime } from '../../services/plugins/plugin-rollout-checks.js';
import { errorMessage } from '../schemas/schemas.js';
import { commandChoiceOnly } from '../working-directory-authority.js';
import { capturePluginConfigurationMutation } from './plugin-configuration-activation.js';
import {
  operatorOnly,
  type PluginPrincipalResolution,
} from './plugin-identity-enumeration.js';
import { stationPluginOperatorOnly } from './plugin-operator-authority.js';

export interface RolloutServices extends RolloutRuntime {
  preview: FeaturePreviewSelector;
  timers: NodeJS.Timeout[];
}
export function registerPluginRolloutRoutes(
  app: Hono,
  deps: PluginInstallTransactionDeps & {
    runtime?: RolloutServices;
    visibility?: PluginPrincipalResolution;
    runner?: AgentConfigurationMutationRunner;
    recovery: PluginBrowserRecovery;
    events?: EventBus;
  },
) {
  const { runtime, packageMcpJournal: journal } = deps;
  const enabled = () =>
    runtime?.preview.select({ enabled: () => true, disabled: () => false }) ??
    false;
  const manager =
    runtime && journal
      ? new PluginRollouts({
          ...runtime,
          journal,
          enabled,
          logger: deps.logger,
          projectHomeDir: deps.projectHomeDir,
          pluginsDir: deps.pluginsDir,
          disabled: (name) =>
            deps.recovery.isBootRequested() || deps.recovery.isDisabled(name),
          notify: (update) =>
            deps.events?.emit(SERVER_EVENTS.PLUGINS_UPDATES_AVAILABLE, {
              count: 1,
              updates: [update],
            }),
          install: async ({
            selection,
            directory,
            digest,
            source,
            retained,
            registry,
            access,
            recheck,
          }) => {
            const mutation = await capturePluginConfigurationMutation(
              deps.runner,
              (beginConfigurationMutation, _activation, activationSession) =>
                installPluginFromSource(
                  source,
                  [],
                  {
                    ...deps,
                    beginConfigurationMutation,
                  },
                  {
                    activationSession,
                    ...registry,
                    consent: {
                      kind: 'operator-decision',
                      contentDigest: digest,
                      ...access,
                      dependencies: [],
                    },
                    dataPolicy: 'preserve',
                    expectedPluginName: selection.manifest.name,
                    expectedInstallation: selection.revision,
                    releaseStage: { directory, retained, recheck },
                  },
                ),
              { rediscoverSkills: true },
            );
            const selected = mutation.value.lifecycle?.selected;
            if (!selected)
              throw new ReleaseRefusal(
                'No installation selected. Review Apps.',
              );
            // Authority model v2 §4.3: the update keeps its original installer,
            // or names the rollout service. Display data: never fails it.
            try {
              await recordRolloutInstallAttribution(
                deps.projectHomeDir,
                selection.manifest.name,
              );
            } catch (error) {
              deps.logger.warn('Plugin install attribution was not recorded', {
                error: errorMessage(error),
              });
            }
            return {
              generation: selected.generation,
              pending: mutation.activation?.status === 'pending',
            };
          },
        })
      : undefined;
  if (manager && runtime) {
    runtime.timers.push(
      setInterval(
        () =>
          void manager
            .tick()
            .catch((error) =>
              deps.logger.warn('Plugin update check unavailable', { error }),
            ),
        60000,
      ).unref(),
    );
  }
  app.post(
    '/:name/releases',
    stationPluginOperatorOnly('configure plugin updates'),
    commandChoiceOnly,
    operatorOnly(
      deps.visibility,
      'manage plugin updates',
    )(async (c) => {
      if (!manager || !enabled())
        return c.json(
          {
            success: false,
            error:
              'Enable Plugin updates in Feature previews on a supported personal Station.',
            code: 'feature_preview_disabled',
            previewId: 'plugin-updates',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          },
          404,
        );
      const name = c.req.param('name');
      const command = updateCommand.safeParse(
        await c.req.json().catch(() => null),
      );
      if (
        !isCanonicalPluginId(name) ||
        name === 'constructor' ||
        name === 'prototype' ||
        !command.success
      )
        return c.json(
          { success: false, error: 'Invalid update request.' },
          400,
        );
      try {
        return c.json({
          success: true,
          data: await manager.run(name, command.data),
        });
      } catch (error) {
        return c.json(
          {
            success: false,
            error:
              error instanceof ReleaseRefusal
                ? error.guidance
                : 'Cannot read the installed package or update settings. Check Apps.',
          },
          409,
        );
      }
    }),
  );
  app.use(
    '/:name/update',
    stationPluginOperatorOnly('update a plugin'),
    commandChoiceOnly,
    async (c, next) => {
      if (c.req.method === 'POST' && manager && enabled()) {
        try {
          const name = c.req.param('name');
          if (name && manager.manages(name))
            return c.json(
              {
                success: false,
                error:
                  'Use Updates in this app’s details to change its managed version.',
              },
              409,
            );
        } catch {
          return c.json(
            { success: false, error: 'Review app update settings first.' },
            409,
          );
        }
      }
      await next();
    },
  );
  return manager;
}
