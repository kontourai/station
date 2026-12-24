import { randomUUID } from 'node:crypto';
import type { PluginManifest } from '@kontourai/station-contracts/plugin';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { type Context, Hono } from 'hono';
import { isContextSafetyError } from '../../services/orchestration/context-safety.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { parseExperienceIdentity } from '../../services/orchestration/skill-experience-model.js';
import type { PackageMcpAdmissionJournal } from '../../services/plugins/package-mcp-admission.js';
import type { PluginBrowserRecovery } from '../../services/plugins/plugin-browser-recovery.js';
import {
  type PluginCommandWithdrawalCapture,
  pluginCommandEffectFields,
  settlePluginCommandEffectsForResponse,
  withdrawPluginCommandEffects,
} from '../../services/plugins/plugin-command-effects.js';
import {
  type PluginGrantReconciliationService,
  pluginPermissionsNeedRuntimeReconciliation,
} from '../../services/plugins/plugin-grant-reconciliation.js';
import { assertPluginNameSegment } from '../../services/plugins/plugin-name.js';
import {
  assertGrantablePermissions,
  describePluginGrantState,
  getPermissionTier,
  getPluginGrants,
  grantPermissions,
  hasGrantOrThrow,
  PluginContentUnavailableError,
  PluginGrantsUnavailableError,
  readPluginGrantRecord,
  readPluginGrantStateAsync,
  requiredPermissionsForManifest,
  revokeGrants,
} from '../../services/plugins/plugin-permissions.js';
import {
  acquirePluginPublicServerModule,
  buildPluginRequestContext,
  createScopedPluginRequest,
  type LoadedPluginServerModule,
  type PluginServerModuleContext,
  readPluginServerSettings,
} from '../../services/plugins/plugin-public-server.js';
import {
  capturePluginRuntimeArtifactAsync,
  type PluginRuntimeArtifact,
} from '../../services/plugins/plugin-runtime-artifact.js';
import {
  pluginServerRequestDuration,
  pluginServerRequests,
  routingDecision,
} from '../../telemetry/metrics.js';
import type { Logger } from '../../utils/logger.js';
import {
  errorMessage,
  getBody,
  param,
  pluginFetchSchema,
  pluginGrantSchema,
  validate,
} from '../schemas/schemas.js';
import { readPluginBundle } from './plugin-bundles.js';
import { stationPluginOperatorOnly } from './plugin-operator-authority.js';

interface PluginPublicRouteDeps {
  browserRecovery?: PluginBrowserRecovery;
  pluginsDir: string;
  packageMcpJournal?: PackageMcpAdmissionJournal;
  projectHomeDir: string;
  logger: Logger;
  eventBus?: EventBus;
  grantReconciliation?: PluginGrantReconciliationService;
  /**
   * Whether this request's principal may see the named plugin: the same
   * per-principal projection `GET /api/plugins` applies (#2067). Bundle
   * delivery goes through it (authority model E-6), so a plugin outside the
   * caller's projection answers exactly as a plugin nobody installed.
   * Present in the type on purpose: `undefined` is a composition with no
   * visibility, and it serves no bundle rather than every bundle.
   */
  canSeePlugin: ((c: Context, name: string) => boolean) | undefined;
}

export function registerPluginPublicRoutes(
  app: Hono,
  deps: PluginPublicRouteDeps,
): void {
  const { logger, pluginsDir, projectHomeDir } = deps;
  const callerMaySeePlugin = (c: Context, name: string): boolean => {
    try {
      return deps.canSeePlugin?.(c, name) === true;
    } catch {
      // An unresolved principal sees no plugin, as in the plugin list.
      return false;
    }
  };
  const browserBundleDisabled = (name: string) =>
    deps.browserRecovery?.isBootRequested() ||
    deps.browserRecovery?.isDisabled(name);

  function manifestSafetyFailure(
    name: string,
    correlationId: string,
    error: unknown,
  ) {
    logger.warn('Plugin public manifest failed safety validation', {
      correlationId,
      error: errorMessage(error),
      plugin: name,
    });
    return {
      correlationId,
      error: 'Plugin manifest failed safety validation',
      success: false,
    };
  }

  app.get('/:name/bundle.js', async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.text(errorMessage(error), 400);
    }
    // E-6: checked before the disabled marker or the tree is read, and
    // answered exactly as a missing bundle, so a hidden plugin is
    // indistinguishable from an absent one.
    if (!callerMaySeePlugin(c, name)) return c.text('Bundle not found', 404);
    if (browserBundleDisabled(name)) return c.text('Bundle disabled', 404);
    const claimed = c.req.query('experienceIdentity');
    let expected: ReturnType<typeof parseExperienceIdentity>;
    try {
      expected =
        claimed && claimed.length <= 2048
          ? parseExperienceIdentity(JSON.parse(claimed))
          : undefined;
    } catch {
      return c.text('Invalid experience identity', 400);
    }
    if (claimed && !expected) return c.text('Invalid experience identity', 400);
    const bundle = await readPluginBundle(
      pluginsDir,
      name,
      'bundle.js',
      deps.packageMcpJournal,
      expected,
    );
    if (bundle === null) return c.text('Bundle not found', 404);
    if (browserBundleDisabled(name)) return c.text('Bundle disabled', 404);
    c.header('Content-Type', 'application/javascript');
    c.header('Cache-Control', 'no-cache');
    // Hono's text() overwrites the media type. Desktop refuses non-JavaScript responses.
    return c.body(bundle);
  });

  app.get('/:name/bundle.css', async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.text(errorMessage(error), 400);
    }
    // E-6: a plugin outside the caller's projection answers as an absent
    // one does here, with an empty stylesheet.
    const visible = callerMaySeePlugin(c, name);
    if (visible && browserBundleDisabled(name))
      return c.text('Bundle disabled', 404);
    const claimed = c.req.query('experienceIdentity');
    let expected: ReturnType<typeof parseExperienceIdentity>;
    try {
      expected =
        claimed && claimed.length <= 2048
          ? parseExperienceIdentity(JSON.parse(claimed))
          : undefined;
    } catch {
      return c.text('Invalid experience identity', 400);
    }
    if (claimed && !expected) return c.text('Invalid experience identity', 400);
    const css = visible
      ? await readPluginBundle(
          pluginsDir,
          name,
          'bundle.css',
          deps.packageMcpJournal,
          expected,
        )
      : null;
    if (visible && browserBundleDisabled(name))
      return c.text('Bundle disabled', 404);
    c.header('Content-Type', 'text/css');
    c.header('Cache-Control', 'no-cache');
    c.header('Access-Control-Allow-Origin', '*');
    return c.body(css ?? '');
  });

  app.get('/:name/permissions', async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    // Hidden equals absent, before the installation or its grants are read.
    if (!callerMaySeePlugin(c, name))
      return c.json({ success: false, error: 'Plugin unavailable' }, 404);
    try {
      const artifact = await capturePluginRuntimeArtifactAsync(
        pluginsDir,
        name,
        deps.packageMcpJournal,
      );
      if (!artifact)
        return c.json({ success: false, error: 'Plugin unavailable' }, 404);
      const manifest = artifact.manifest;
      const declared = requiredPermissionsForManifest(manifest);
      // archive#4288: `granted` is the EFFECTIVE set. When the installed tree
      // no longer matches the one consent was given against, the withheld
      // names and the binding state travel with it, so the panel can say what
      // was taken away and why instead of a permission just disappearing.
      const state = await readPluginGrantStateAsync(
        projectHomeDir,
        name,
        artifact,
      );
      return c.json({
        declared,
        granted: state.granted,
        contentBinding: state.binding,
        withheld: state.withheld,
      });
    } catch (error: unknown) {
      if (isContextSafetyError(error)) {
        return c.json(manifestSafetyFailure(name, randomUUID(), error), 400);
      }
      if (error instanceof PluginGrantsUnavailableError) {
        // Display surface: an unreadable store must not render as "nothing
        // granted" (archive#1835). Surface the unavailable state explicitly.
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            grantsUnavailable: true,
          },
          503,
        );
      }
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  // Authority model E-5: granting a Station plugin a permission changes what
  // its code may do in every window it loads in, and withdrawing one is an
  // outage for everyone who uses it. Both are the operator's, refused before
  // the installation is read or the body is validated.
  app.on(
    ['POST', 'DELETE'],
    '/:name/grant',
    stationPluginOperatorOnly('change plugin permissions'),
  );
  app.post('/:name/grant', validate(pluginGrantSchema), async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    const { permissions } = getBody(c);
    if (!Array.isArray(permissions)) {
      return c.json(
        { success: false, error: 'permissions array required' },
        400,
      );
    }
    try {
      const artifact = await capturePluginRuntimeArtifactAsync(
        pluginsDir,
        name,
        deps.packageMcpJournal,
      );
      if (!artifact)
        return c.json({ success: false, error: 'Plugin unavailable' }, 404);
      const manifest = artifact.manifest;
      assertGrantablePermissions(manifest, permissions);
      const trusted = permissions.filter(
        (permission) => getPermissionTier(permission) === 'trusted',
      );
      if (trusted.length > 0) {
        return c.json(
          {
            success: false,
            error:
              'Trusted plugin permissions require an isolated host approval channel',
          },
          403,
        );
      }
      const outcome = await grantPermissions(
        projectHomeDir,
        name,
        permissions,
        artifact,
      );
      deps.eventBus?.emit(SERVER_EVENTS.PLUGINS_GRANTS_CHANGED, {
        name,
      });
      // LP-W (grant withdrawal, kontourai/station#1419): a grant against a
      // changed binding can withdraw `plugin.server`. The grants write is
      // durable, and admissions that need it append inside the grants lease.
      // Ledger trouble never un-commits the grant change: it is reported as
      // commandEffectsUnavailable on a 202, never as completion.
      const withdrawal: PluginCommandWithdrawalCapture =
        outcome.withdrawn.includes('plugin.server')
          ? await withdrawPluginCommandEffects(projectHomeDir, {
              pluginId: name,
              cause: 'grant-withdrawal',
              captures: (effect) => effect.requiresPluginServer,
            })
          : { kind: 'none' };
      const reconciliation = pluginPermissionsNeedRuntimeReconciliation(
        outcome.withdrawn,
      )
        ? deps.grantReconciliation
          ? await deps.grantReconciliation.reconcile({
              pluginName: name,
              permissions: outcome.withdrawn,
            })
          : {
              status: 'incomplete' as const,
              failures: ['runtime-unavailable'],
            }
        : undefined;
      // Derived, never the request echoed back (archive#4288, delta review
      // MEDIUM 2). Granting one permission against a `changed` binding
      // withdraws every OTHER recorded permission — `trusted` ones included,
      // which are re-acquirable only through the isolated host-approval
      // channel — so answering with the request would report a capability
      // loss as a success carrying exactly what was asked for. `DELETE
      // /:name/grant` already answers with derived state; this makes the two
      // verbs agree.
      const settled = await settlePluginCommandEffectsForResponse(
        projectHomeDir,
        pluginCommandEffectFields(withdrawal),
        reconciliation?.status === 'winding-down' ? 202 : 200,
      );
      return c.json(
        {
          success: true,
          granted: outcome.granted,
          withdrawn: outcome.withdrawn,
          ...(reconciliation ? { reconciliation } : {}),
          ...settled.fields,
        },
        settled.status as 200 | 202,
      );
    } catch (error: unknown) {
      if (isContextSafetyError(error)) {
        return c.json(manifestSafetyFailure(name, randomUUID(), error), 400);
      }
      if (error instanceof PluginGrantsUnavailableError) {
        // Consent write path: nothing was granted; say why (archive#1835).
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            grantsUnavailable: true,
          },
          503,
        );
      }
      if (error instanceof PluginContentUnavailableError) {
        // A grant is a consent to bytes; bytes we cannot read cannot be
        // consented to, so nothing was written (archive#4288).
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            contentUnavailable: true,
          },
          503,
        );
      }
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  /**
   * Withdraws permissions a plugin currently holds (archive#3815).
   *
   * DELETE, not POST: this removes authority and is idempotent — asking
   * twice leaves the same state, and asking for something never granted is
   * already satisfied.
   *
   * Deliberately NOT symmetric with granting. `POST /grant` refuses
   * `trusted` permissions outright and sends them through the isolated host
   * approval channel, because granting is the act that can hand a plugin
   * server-side code execution. Withdrawal only ever narrows what a plugin
   * may do, so requiring the same ceremony would make the safe direction
   * harder than the dangerous one. Every tier can be revoked here.
   *
   * Missing manifest is NOT a refusal: a plugin whose files are gone may
   * still hold grants in the store, and being unable to withdraw them
   * because the thing holding them is broken would be exactly backwards.
   */
  app.delete('/:name/grant', validate(pluginGrantSchema), async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    const { permissions } = getBody(c);
    if (!Array.isArray(permissions)) {
      return c.json(
        { success: false, error: 'permissions array required' },
        400,
      );
    }
    try {
      await revokeGrants(projectHomeDir, name, permissions);
      deps.eventBus?.emit(SERVER_EVENTS.PLUGINS_GRANTS_CHANGED, {
        name,
      });
      // LP-W (grant withdrawal, kontourai/station#1419): `revokeGrants` waited
      // on the grants lease every plugin-server admission appends inside, so
      // each such effect admitted before the revoke is already in the ledger.
      // Ledger trouble never un-commits the grant change: it is reported as
      // commandEffectsUnavailable on a 202, never as completion.
      const withdrawal: PluginCommandWithdrawalCapture = permissions.includes(
        'plugin.server',
      )
        ? await withdrawPluginCommandEffects(projectHomeDir, {
            pluginId: name,
            cause: 'grant-withdrawal',
            captures: (effect) => effect.requiresPluginServer,
          })
        : { kind: 'none' };
      const reconciliation = pluginPermissionsNeedRuntimeReconciliation(
        permissions,
      )
        ? deps.grantReconciliation
          ? await deps.grantReconciliation.reconcile({
              pluginName: name,
              permissions,
            })
          : {
              status: 'incomplete' as const,
              failures: ['runtime-unavailable'],
            }
        : {
            status: 'completed' as const,
            effects: [] as const,
          };
      const settled = await settlePluginCommandEffectsForResponse(
        projectHomeDir,
        pluginCommandEffectFields(withdrawal),
        reconciliation.status === 'winding-down' ? 202 : 200,
      );
      return c.json(
        {
          success: true,
          revoked: permissions,
          granted: getPluginGrants(projectHomeDir, name),
          reconciliation,
          ...settled.fields,
        },
        settled.status as 200 | 202,
      );
    } catch (error: unknown) {
      if (error instanceof PluginGrantsUnavailableError) {
        // Nothing was withdrawn; say why rather than reporting success for a
        // write that did not land (archive#1835's posture, applied to this verb).
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            grantsUnavailable: true,
          },
          503,
        );
      }
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
  });

  app.post('/:name/fetch', validate(pluginFetchSchema), async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    // Hidden equals absent: a plugin nobody installed holds no grant.
    if (!callerMaySeePlugin(c, name))
      return c.json(
        {
          success: false,
          error: `Plugin '${name}' does not have network.fetch permission`,
        },
        403,
      );
    try {
      if (!hasGrantOrThrow(projectHomeDir, name, 'network.fetch')) {
        return c.json(
          {
            success: false,
            error: `Plugin '${name}' does not have network.fetch permission`,
          },
          403,
        );
      }
    } catch (error: unknown) {
      if (error instanceof PluginGrantsUnavailableError) {
        // Enforcement gate, fail-closed with the honest reason (archive#1835).
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            grantsUnavailable: true,
          },
          503,
        );
      }
      throw error;
    }
    return c.json(
      {
        success: false,
        error:
          'Plugin fetch proxy is disabled until plugin execution identity is verifiable',
      },
      403,
    );
  });

  app.post('/fetch', validate(pluginFetchSchema), async (c) =>
    c.json(
      {
        success: false,
        error: 'Plugin fetch requires a named plugin route',
      },
      403,
    ),
  );

  app.all('/:name/*', async (c) => {
    const name = param(c, 'name');
    try {
      assertPluginNameSegment(name);
    } catch (error) {
      return c.json({ success: false, error: errorMessage(error) }, 400);
    }
    // Hidden equals absent: a plugin outside the caller's projection has no
    // server mount for them, and nothing of it is read or run.
    if (!callerMaySeePlugin(c, name))
      return c.json({ success: false, error: 'Plugin route not found' }, 404);
    const requestContext = buildPluginRequestContext(c, name);
    let manifest: PluginManifest | null;
    let artifact: PluginRuntimeArtifact | null;
    try {
      artifact = await capturePluginRuntimeArtifactAsync(
        pluginsDir,
        name,
        deps.packageMcpJournal,
      );
      manifest = artifact?.manifest ?? null;
    } catch (error: unknown) {
      if (isContextSafetyError(error)) {
        return c.json(
          manifestSafetyFailure(name, requestContext.correlationId, error),
          400,
        );
      }
      logger.error('Plugin public manifest read failed', {
        correlationId: requestContext.correlationId,
        error: errorMessage(error),
        path: requestContext.path,
        plugin: name,
      });
      return c.json(
        {
          correlationId: requestContext.correlationId,
          error: 'Plugin server route failed',
          success: false,
        },
        500,
      );
    }
    if (!manifest?.serverModule) {
      return c.json({ success: false, error: 'Plugin route not found' }, 404);
    }
    // This preflight explains a missing grant. Module acquisition below owns
    // the fresh content/grant authorization before any plugin code executes.
    try {
      if (
        !artifact ||
        !describePluginGrantState(
          readPluginGrantRecord(projectHomeDir, name),
          artifact.digest,
        ).granted.includes('plugin.server')
      ) {
        return c.json(
          {
            success: false,
            error: `Plugin '${name}' does not have plugin.server permission`,
          },
          403,
        );
      }
    } catch (error: unknown) {
      if (error instanceof PluginGrantsUnavailableError) {
        // Enforcement gate, fail-closed with the honest reason (archive#1835).
        return c.json(
          {
            success: false,
            error: errorMessage(error),
            grantsUnavailable: true,
          },
          503,
        );
      }
      throw error;
    }

    let acquired: Awaited<
      ReturnType<typeof acquirePluginPublicServerModule>
    > | null = null;
    let loaded: LoadedPluginServerModule | null = null;

    try {
      acquired = await acquirePluginPublicServerModule(
        pluginsDir,
        name,
        manifest,
        logger,
        {
          journal: deps.packageMcpJournal,
          artifact: artifact ?? undefined,
          projectHomeDir,
        },
      );
      loaded = acquired?.loaded ?? null;
      if (!loaded) {
        return c.json({ success: false, error: 'Plugin route not found' }, 404);
      }

      const configValues = await readPluginServerSettings(
        projectHomeDir,
        name,
        manifest,
      );
      const routeApp = new Hono();
      const moduleContext: PluginServerModuleContext = {
        config: {
          all: () => ({ ...configValues }),
          get: (key: string) => configValues[key],
        },
        logger,
        pluginName: name,
        projectHomeDir,
        telemetry: {
          recordRoutingDecision: (attributes) => {
            routingDecision.add(1, { plugin: name, ...attributes });
          },
        },
      };

      const assertCurrent = async () => {
        // The acquired witness includes the exact artifact and current grants.
        if (!(await acquired?.isCurrentAsync()))
          throw new Error('Plugin execution is unavailable.');
      };
      routeApp.onError((error) => {
        throw error;
      });

      routeApp.use('*', async (subc, next) => {
        await assertCurrent();
        if (loaded?.hooks?.onRequest) {
          await loaded.hooks.onRequest(requestContext);
          await assertCurrent();
        }
        await next();
        if (loaded?.hooks?.onResponse) {
          await assertCurrent();
          await loaded.hooks.onResponse({
            ...requestContext,
            status: subc.res.status,
          });
        }
      });

      await assertCurrent();
      await loaded.register(routeApp, moduleContext);
      const routed = await routeApp.fetch(createScopedPluginRequest(c, name));
      // The final owner hook can revoke its own grant or change its bytes.
      await assertCurrent();
      const headers = new Headers(routed.headers);
      headers.set('x-station-correlation-id', requestContext.correlationId);
      pluginServerRequests.add(1, {
        method: requestContext.method,
        plugin: name,
        status: String(routed.status),
      });
      pluginServerRequestDuration.record(
        Date.now() - requestContext.startedAt,
        {
          method: requestContext.method,
          plugin: name,
        },
      );
      return new Response(routed.body, {
        headers,
        status: routed.status,
        statusText: routed.statusText,
      });
    } catch (error: unknown) {
      try {
        if (await acquired?.isCurrentAsync())
          await loaded?.hooks?.onError?.({ ...requestContext, error });
      } catch (hookError) {
        logger.error('Plugin server error hook failed', {
          correlationId: requestContext.correlationId,
          error: errorMessage(hookError),
          path: requestContext.path,
          plugin: name,
        });
      }
      pluginServerRequests.add(1, {
        method: requestContext.method,
        plugin: name,
        status: '500',
      });
      pluginServerRequestDuration.record(
        Date.now() - requestContext.startedAt,
        {
          method: requestContext.method,
          plugin: name,
        },
      );
      logger.error('Plugin server route failed', {
        correlationId: requestContext.correlationId,
        error: errorMessage(error),
        path: requestContext.path,
        plugin: name,
      });
      return c.json(
        {
          correlationId: requestContext.correlationId,
          error: 'Plugin server route failed',
          success: false,
        },
        500,
      );
    } finally {
      acquired?.release();
    }
  });
}
