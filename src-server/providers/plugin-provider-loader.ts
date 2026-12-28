import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PluginManifest } from '@kontourai/station-contracts/plugin';
import { publishGrantedPluginProviderGeneration } from '../services/plugins/plugin-installation-generation-fence.js';
import { importPluginModule } from '../services/plugins/plugin-module-import.js';
import {
  type CapturedPluginPermissionArtifact,
  type PluginProviderGrantSnapshot,
  withPluginProviderGrantSnapshot,
  withPluginProviderGrantsPublication,
} from '../services/plugins/plugin-permissions.js';
import { errorMessage } from '../utils/error-message.js';
import { createLogger, type Logger } from '../utils/logger.js';
import { assertExistingPathInside } from '../utils/path-containment.js';
import { isProviderAdapterShape } from './adapter-shape.js';
import {
  disposePreparedPluginProviders,
  type PluginProviderVisibility,
  type PreparedPluginProviderRegistration,
  pluginProviderRegistryGeneration,
  pluginProviderSourceGeneration,
  replacePluginProviders,
  replacePluginProvidersForSourceGeneration,
} from './registries/registry.js';

const loaderLogger = createLogger({ name: 'plugin-provider-loader' });

let pluginProviderImportRevision = 0;

/** What a module that is not used after all may have started. */
async function disposeUnusedModule(
  mod: { default?: unknown },
  registration: Omit<PreparedPluginProviderRegistration, 'provider'>,
): Promise<void> {
  // An object export was already constructed by module evaluation. A factory
  // has not run and must not run merely to obtain a disposer.
  const provider = mod.default || mod;
  if (
    typeof provider !== 'function' &&
    typeof (provider as { stopAll?: unknown }).stopAll === 'function'
  )
    await disposePreparedPluginProviders([{ ...registration, provider }]);
}

export async function loadPluginProviders(
  pluginsDir: string,
  pluginName: string,
  manifest: PluginManifest,
  logger: Pick<Logger, 'error'>,
  options: {
    strict?: boolean;
    packageRoot?: string;
    artifact?: CapturedPluginPermissionArtifact;
    visibility?: PluginProviderVisibility;
    beforeEffect?: () => Promise<void>;
  } = {},
): Promise<number> {
  const expectedProviderGeneration = pluginProviderSourceGeneration(pluginName);
  const prepared = await preparePluginProviders(
    pluginsDir,
    pluginName,
    manifest,
    logger,
    options,
  );
  const outcome =
    prepared.length === 0
      ? await replacePluginProvidersForSourceGeneration(
          pluginName,
          expectedProviderGeneration,
          prepared,
          () => options.artifact?.isCurrent() ?? true,
        )
      : await publishGrantedPluginProviderGeneration({
          projectHomeDir: dirname(pluginsDir),
          pluginName,
          expectedProviderGeneration,
          prepared,
          isCurrent: () => options.artifact?.isCurrent() ?? true,
          artifact: options.artifact,
        });
  return outcome === 'activated' ? prepared.length : 0;
}

export interface PluginProviderGenerationBasis {
  readonly projectHomeDir: string;
  readonly expectedGeneration: number;
  readonly grantSnapshot: PluginProviderGrantSnapshot;
}

/** Bind the complete grant state, registry epoch, and candidate resolution. */
export async function capturePluginProviderGeneration<T>(
  projectHomeDir: string,
  resolveCandidates: () => T,
): Promise<{ basis: PluginProviderGenerationBasis; candidates: T }> {
  const captured = await withPluginProviderGrantSnapshot(
    projectHomeDir,
    () => ({
      expectedGeneration: pluginProviderRegistryGeneration(),
      candidates: resolveCandidates(),
    }),
  );
  return {
    basis: Object.freeze({
      projectHomeDir,
      expectedGeneration: captured.value.expectedGeneration,
      grantSnapshot: captured.snapshot,
    }),
    candidates: captured.value.candidates,
  };
}

/**
 * Publishes a prepared reload through the same durable grant authority. The
 * apps named in `failed` stay as they were, as long as they still may.
 */
export async function publishPluginProviderGeneration(
  basis: PluginProviderGenerationBasis,
  prepared: PreparedPluginProviderRegistration[],
  artifacts?: ReadonlyMap<string, CapturedPluginPermissionArtifact>,
  failed: readonly string[] = [],
): Promise<PreparedPluginProviderRegistration[]> {
  let registryOwnsPrepared = false;
  let unowned = prepared;
  try {
    const { projectHomeDir, expectedGeneration, grantSnapshot } = basis;
    if (typeof grantSnapshot !== 'string')
      throw new Error(
        'Plugin provider publication requires a captured grant snapshot.',
      );
    return await withPluginProviderGrantsPublication(
      projectHomeDir,
      [...prepared.map((entry) => entry.source), ...failed],
      async (granted) => {
        // Dispose refused staging before publication. Do not transfer those
        // objects to the registry, which owns only the remaining accepted set.
        const accepted = prepared.filter((entry) => granted.has(entry.source));
        unowned = accepted;
        await disposeLeftOut(
          prepared.filter((entry) => !granted.has(entry.source)),
          accepted,
        );
        registryOwnsPrepared = true;
        const changed = await replacePluginProviders(accepted, {
          isCurrent: () =>
            pluginProviderRegistryGeneration() === expectedGeneration,
          isAppCurrent: (source) =>
            !artifacts || artifacts.get(source)?.isCurrent() === true,
          unchanged: new Set(failed.filter((source) => granted.has(source))),
        });
        return accepted.filter((entry) => !changed.has(entry.source));
      },
      grantSnapshot,
      artifacts,
    );
  } catch (error) {
    if (!registryOwnsPrepared) await disposePreparedPluginProviders(unowned);
    throw error;
  }
}

export interface PluginProviderPreparationRequest {
  visibility?: PluginProviderVisibility;
  packageRoot?: string;
  artifact?: CapturedPluginPermissionArtifact;
  pluginName: string;
  manifest: PluginManifest;
}

/**
 * Prepares every app for itself: one whose code is broken, or does not finish
 * loading, is left out with all it prepared, and the others go on.
 */
export async function preparePluginProviderGeneration(
  pluginsDir: string,
  requests: PluginProviderPreparationRequest[],
  logger: Pick<Logger, 'error'>,
): Promise<{
  prepared: PreparedPluginProviderRegistration[];
  failed: string[];
}> {
  const apps = new Map<string, PluginProviderPreparationRequest[]>();
  for (const request of requests)
    apps.set(request.pluginName, [
      ...(apps.get(request.pluginName) ?? []),
      request,
    ]);
  // At the same time, so that several slow apps wait no longer than one.
  const outcomes = await Promise.all(
    [...apps].map(async ([pluginName, own]) => {
      const prepared: PreparedPluginProviderRegistration[] = [];
      for (const request of own) {
        try {
          prepared.push(
            ...(await preparePluginProviders(
              pluginsDir,
              pluginName,
              request.manifest,
              logger,
              {
                strict: true,
                packageRoot: request.packageRoot,
                artifact: request.artifact,
                visibility: request.visibility,
              },
            )),
          );
        } catch (error) {
          const providers = request.manifest.providers;
          logger.error(errorMessage(error), {
            plugin: pluginName,
            ...(providers?.length === 1 ? { type: providers[0].type } : {}),
          });
          return { pluginName, prepared, failed: true };
        }
      }
      return { pluginName, prepared, failed: false };
    }),
  );
  const prepared = outcomes.flatMap((app) => (app.failed ? [] : app.prepared));
  await disposeLeftOut(
    outcomes.flatMap((app) => (app.failed ? app.prepared : [])),
    prepared,
  );
  return {
    prepared,
    failed: outcomes.flatMap((app) => (app.failed ? [app.pluginName] : [])),
  };
}

/**
 * Stops what is not published, unless an app that is uses the same object. A
 * failure stays with the app it belongs to: the registry keeps it to try again.
 */
async function disposeLeftOut(
  leftOut: PreparedPluginProviderRegistration[],
  kept: PreparedPluginProviderRegistration[],
): Promise<void> {
  const used = new Set(kept.map((entry) => entry.provider));
  const unused = leftOut.filter((entry) => !used.has(entry.provider));
  try {
    await disposePreparedPluginProviders(unused);
  } catch (error) {
    loaderLogger.error('An app that was left out did not stop cleanly', {
      plugins: [...new Set(unused.map((entry) => entry.source))],
      error: errorMessage(error),
    });
  }
}

export async function preparePluginProviders(
  pluginsDir: string,
  pluginName: string,
  manifest: PluginManifest,
  logger: Pick<Logger, 'error'>,
  options: {
    strict?: boolean;
    packageRoot?: string;
    artifact?: CapturedPluginPermissionArtifact;
    visibility?: PluginProviderVisibility;
    beforeEffect?: () => Promise<void>;
  } = {},
): Promise<PreparedPluginProviderRegistration[]> {
  if (!manifest.providers) return [];

  const { ConfigLoader } = await import('../domain/config-loader.js');
  const configLoader = new ConfigLoader({
    projectHomeDir: dirname(pluginsDir),
  });
  const overrides = await configLoader.loadPluginOverrides();
  const pluginSettings = overrides[pluginName]?.settings || {};

  const prepared: PreparedPluginProviderRegistration[] = [];
  try {
    for (const provider of manifest.providers) {
      let admissionFailure = false;
      const checkAdmission = async () => {
        try {
          await options.beforeEffect?.();
        } catch (error) {
          admissionFailure = true;
          throw error;
        }
      };
      await checkAdmission();
      const pluginRoot = options.packageRoot ?? join(pluginsDir, pluginName);
      if (options.artifact && !options.artifact.isCurrent())
        throw new Error('Plugin installation changed before provider import');
      const modulePath = join(pluginRoot, provider.module);
      assertExistingPathInside(
        pluginRoot,
        modulePath,
        'Plugin provider module',
      );
      if (!existsSync(modulePath)) {
        if (options.strict) {
          throw new Error(`Plugin provider module not found: ${modulePath}`);
        }
        continue;
      }

      try {
        if (
          modulePath.endsWith('.json') &&
          (provider.type === 'agentRegistry' ||
            provider.type === 'integrationRegistry' ||
            provider.type === 'pluginRegistry')
        ) {
          const { JsonManifestRegistryProvider } = await import(
            './registries/json-manifest-registry.js'
          );
          if (options.artifact && !options.artifact.isCurrent())
            throw new Error(
              'Plugin installation changed before provider construction',
            );
          const instance = new JsonManifestRegistryProvider(
            modulePath,
            dirname(pluginsDir),
            undefined,
            'warn' in logger ? (logger as Pick<Logger, 'warn'>) : undefined,
          );
          prepared.push({
            type: provider.type,
            visibility:
              options.visibility ??
              (options.artifact
                ? { ready: () => false, permits: () => false }
                : undefined),
            // Each registry type gets the view of the manifest it names:
            // the agent registry lists only agent entries, never the
            // manifest's plugins (#1536 D2), now that every agent catalog
            // is listed rather than only the first.
            provider:
              provider.type === 'integrationRegistry'
                ? instance.integrationRegistry()
                : provider.type === 'agentRegistry'
                  ? instance.agentRegistry()
                  : instance,
            source: pluginName,
            layout: provider.layout,
          });
          continue;
        }

        const fileUrl = pathToFileURL(modulePath);
        fileUrl.searchParams.set(
          'stationPluginRevision',
          String(++pluginProviderImportRevision),
        );
        await checkAdmission();
        const unused = {
          type: provider.type,
          source: pluginName,
          layout: provider.layout,
        };
        const mod = await importPluginModule(fileUrl.href, (late) => {
          disposeUnusedModule(late, unused).catch((error) =>
            logger.error('A provider that loaded too late did not stop', {
              plugin: pluginName,
              error: errorMessage(error),
            }),
          );
        });
        const factory = mod.default || mod;
        try {
          await checkAdmission();
          if (options.artifact && !options.artifact.isCurrent())
            throw new Error(
              'Plugin installation changed before provider construction',
            );
        } catch (admissionError) {
          await disposeUnusedModule(mod, unused);
          throw admissionError;
        }
        let instance: unknown;
        try {
          instance =
            typeof factory === 'function' ? factory(pluginSettings) : factory;
        } catch (factoryError: unknown) {
          logger.error('Plugin provider factory threw', {
            plugin: pluginName,
            type: provider.type,
            error: errorMessage(factoryError),
          });
          if (options.strict) throw factoryError;
          continue;
        }

        if (provider.type === 'providerAdapter') {
          if (!isProviderAdapterShape(instance)) {
            const error = new Error('Invalid plugin provider adapter shape');
            if (options.strict) throw error;
            logger.error(error.message, {
              plugin: pluginName,
              type: provider.type,
            });
            continue;
          }
        }
        prepared.push({
          visibility:
            options.visibility ??
            (options.artifact
              ? { ready: () => false, permits: () => false }
              : undefined),
          type: provider.type,
          provider: instance,
          source: pluginName,
          layout: provider.layout,
        });
      } catch (error: unknown) {
        if (options.strict || admissionFailure) throw error;
        logger.error('Failed to load provider', {
          plugin: pluginName,
          type: provider.type,
          error: errorMessage(error),
        });
      }
    }

    return prepared;
  } catch (error) {
    try {
      await disposePreparedPluginProviders(prepared);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Plugin provider preparation and cleanup both failed.',
      );
    }
    throw error;
  }
}
