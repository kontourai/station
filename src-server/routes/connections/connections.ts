import { randomUUID } from 'node:crypto';
import { hasConfigurableEngineProgram } from '@kontourai/station-contracts/connection';
import { READ_FOR_START_HEADER } from '@kontourai/station-contracts/execution-target';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { type Context, Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { clearCliProbes } from '../../providers/auth/shared-cli-probe.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import { maySignInEngines } from '../../security/engine-login-authority.js';
import {
  isManagedEngineRefusal,
  managedEngineRefusalBody,
} from '../../security/managed-engine-limits.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import { browserCodeLoginManager } from '../../services/connections/browser-code-login.js';
import { loginTargetSettings } from '../../services/connections/connection-env.js';
import { ConnectionLists } from '../../services/connections/connection-lists.js';
import { withConnectionNamespaceLock } from '../../services/connections/connection-namespace-lock.js';
import {
  ConnectionAlreadyExistsError,
  type ConnectionService,
  EngineRouteRequiredError,
  ModelSelectionRequiredError,
} from '../../services/connections/connection-service.js';
import { deviceCodeLoginManager } from '../../services/connections/device-code-login.js';
import {
  EngineProxyConfigurationError,
  EngineProxyFormatError,
} from '../../services/connections/engine-proxy-routing.js';
import { NO_ENGINE_CHECKS } from '../../services/connections/no-engine-checks.js';
import { ProviderCheckDestinationError } from '../../services/connections/provider-check-destination.js';
import {
  START_REMAINING_HEADER,
  startDeadline,
} from '../../services/execution-target/start-deadline.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { boundFleetContributionManifest } from '../../services/inference/fleet-inference-service.js';
import { raceWithSignal, throwIfAborted } from '../../utils/bounded-async.js';
import {
  connectionAddressRefusal,
  connectionSchema,
  connectionUpdateSchema,
  errorMessage,
  getBody,
  param,
  validate,
} from '../schemas/schemas.js';
import {
  captureConfigurationMutation,
  configurationActivationPayload,
  configurationMutationStatus,
} from '../system/configuration-activation.js';
import { engineLaunchWriteRefusal } from './engine-launch-write.js';
import {
  providerForStation,
  providerToCheck,
  redactConnectionSecrets,
  restoreConnectionSecrets,
} from './provider-secrets.js';

const CONNECTION_INVENTORY_DEADLINE_MS = 5_000;
/**
 * Less than the whole read has, so a connection that does not answer is listed
 * as not checked, where a person can turn it off, instead of ending the list.
 * The same goes for an engine that is ready but slow to list its models.
 */
const CONNECTION_INVENTORY_CHECK_TIMEOUT_MS = 3_500;

async function readEngineInventory<T extends object>(
  c: Context,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const deadline = new AbortController();
  const timeout = setTimeout(
    () =>
      deadline.abort(
        new DOMException(
          'Connection inventory deadline exceeded.',
          'TimeoutError',
        ),
      ),
    CONNECTION_INVENTORY_DEADLINE_MS,
  );
  const requester = c.req.raw.signal;
  const signal = AbortSignal.any([requester, deadline.signal]);
  try {
    throwIfAborted(signal);
    const inventory = await raceWithSignal(read(signal), signal);
    throwIfAborted(signal);
    return c.json({ success: true, ...inventory });
  } catch (error: unknown) {
    if (requester.aborted) {
      return c.json(
        {
          success: false,
          code: 'connection_inventory_cancelled',
          error: 'The connection inventory request was cancelled.',
        },
        503,
      );
    }
    if (deadline.signal.aborted) {
      return c.json(
        {
          success: false,
          code: 'connection_inventory_timed_out',
          error:
            'Station could not finish checking connections in time. Open Customize again shortly.',
        },
        504,
      );
    }
    return c.json({ success: false, error: errorMessage(error) }, 500);
  } finally {
    clearTimeout(timeout);
  }
}

export function createConnectionRoutes(
  connectionService: ConnectionService,
  options: {
    applyConfigurationMutation?: AgentConfigurationMutationRunner;
    /** Who may choose where an engine keeps its sign-in (the sign-in authority). */
    maySignIn?: (c: Context) => boolean;
    /** Whether the request's credential is still the one the boundary admitted. */
    requestCurrent?: (request: Request) => boolean;
    /**
     * The `engine-launch-settings` Feature Preview. Without it, a change to an
     * engine's program is refused as the preview being off.
     */
    engineLaunchPreview?: FeaturePreviewSelector;
    /** Whether another Station is asking. It is shown less. */
    isStation?: (c: Context) => boolean;
    /** What is known of each engine and provider; shared with other readers. */
    lists?: ConnectionLists;
  } = {},
) {
  const app = new Hono();
  const lists = options.lists ?? new ConnectionLists(connectionService);
  const validateWrite = validate(connectionSchema, {
    refusal: connectionAddressRefusal,
    writeRefusal: true,
  });
  const validateUpdate = validate(connectionUpdateSchema, {
    refusal: connectionAddressRefusal,
    writeRefusal: true,
  });

  const mutate = <T>(operation: () => Promise<T>) =>
    captureConfigurationMutation(
      options.applyConfigurationMutation,
      async (beginMutation) => {
        // The registry is the connection/default identity commit authority.
        // Do not schedule a reload for a rejected or merely prepared write.
        const result = await operation();
        beginMutation();
        return result;
      },
    );

  const saveConnection = (
    config: ConnectionConfig,
    options: { createOnly?: boolean; onWriteBegin?: () => void },
  ) => mutate(() => connectionService.saveConnection(config, options));

  /**
   * The one guard for every write that can change an existing engine
   * connection's settings (PUT, and POST that names an existing registration).
   * An edit that changes which credential namespace a sign-in lands in (the
   * app-home switch, a config home, or the same selector saved as a variable)
   * chooses where a later host sign-in writes, so it needs sign-in authority;
   * it also waits for a sign-in that is running or still starting, which was
   * started against the namespace it was pinned to. Run inside the
   * connection's critical section, so a start cannot begin between this check
   * and the commit it guards.
   */
  const namespaceWriteRefusal = (
    c: Context,
    id: string,
    existing: ConnectionConfig | null | undefined,
    next: ConnectionConfig,
  ) => {
    if (
      !existing ||
      existing.kind !== 'agent' ||
      loginTargetSettings(existing.config) === loginTargetSettings(next.config)
    )
      return undefined;
    if (!(options.maySignIn ?? maySignInEngines)(c))
      return c.json(
        {
          success: false,
          error:
            'Changing where an engine keeps its sign-in needs permission to sign engines in.',
          persisted: false,
        },
        403,
      );
    if (
      browserCodeLoginManager().hasLive(id) ||
      deviceCodeLoginManager().hasLive(id)
    )
      return c.json(
        {
          success: false,
          error:
            'A sign-in for this connection is running. Finish or cancel it before changing where it signs in.',
          persisted: false,
        },
        409,
      );
    return undefined;
  };

  /**
   * What a failed save answers.
   *
   * A refusal before the write began says so (`persisted: false`): the stored
   * settings are exactly as they were, and a client may tell the person
   * nothing was saved. Anything that failed once the write had begun (the
   * write itself, the quota snapshot, reloading the saved row) may have
   * persisted, so it is a 500 that says the outcome is unknown, never a 4xx a
   * client could read as a refusal. A client reconciles against the saved
   * record instead.
   */
  const saveFailure = (
    c: Context,
    error: unknown,
    writeBegan: boolean,
    refusedStatus: ContentfulStatusCode,
  ) => {
    // A managed-policy refusal is the policy's own answer, whenever it comes.
    if (isManagedEngineRefusal(error))
      return c.json(
        {
          ...managedEngineRefusalBody(error),
          ...(writeBegan ? {} : { persisted: false as const }),
        },
        403,
      );
    if (writeBegan)
      return c.json(
        {
          success: false as const,
          error:
            'Station could not confirm whether this connection was saved. Check the saved list before trying again.',
          code: 'connection_save_outcome_unknown',
        },
        500,
      );
    return c.json(
      {
        success: false as const,
        error: errorMessage(error),
        ...(error instanceof ModelSelectionRequiredError
          ? { modelOptions: error.modelOptions }
          : {}),
        ...(error instanceof EngineRouteRequiredError ||
        error instanceof EngineProxyFormatError ||
        error instanceof EngineProxyConfigurationError
          ? { code: error.code }
          : {}),
        persisted: false as const,
      },
      refusedStatus,
    );
  };

  app.get('/', (c) =>
    readEngineInventory(c, async (signal) => ({
      data: (
        await connectionService.listConnections({
          signal,
          checkTimeoutMs: CONNECTION_INVENTORY_CHECK_TIMEOUT_MS,
          discoveryEndsWithChecks: true,
        })
      ).map(redactConnectionSecrets),
    })),
  );

  /**
   * archive#3748: `failures` is always present, and it is the difference
   * between "you have no model connections" and "Station could not read
   * them". A row that throws costs itself and names itself; the rest of the
   * inventory still reaches the picker, the Create gate and status.
   *
   * It waits for no provider: one that has not answered says so on its row.
   */
  app.get('/models', async (c) => {
    try {
      const { connections, failures } = await lists.providers.list();
      return c.json({
        success: true,
        data: connections.map((connection) =>
          options.isStation?.(c)
            ? providerForStation(connection)
            : redactConnectionSecrets(connection),
        ),
        failures,
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  /** The same for the engines, their models and commands included. */
  app.get('/agents', (c) =>
    readEngineInventory(c, async () => ({
      data: (await lists.engines.list()).map(redactConnectionSecrets),
      failures: [],
    })),
  );

  app.get('/agents/catalog', (c) =>
    readEngineInventory(c, async (signal) => ({
      data: (
        await connectionService.listRuntimeConnectionCatalog({
          signal,
          checkTimeoutMs: CONNECTION_INVENTORY_CHECK_TIMEOUT_MS,
          discoveryEndsWithChecks: true,
        })
      ).map(redactConnectionSecrets),
    })),
  );

  /**
   * archive#1398 §5.3 / §10 OQ-2 — the CONTRIBUTED-SUBSET projection, gated
   * at `inference:invoke`.
   *
   * This endpoint used to return every model this Station can launch. Both
   * halves of the recorded decision ship together, and shipping only the
   * scope half would have been worse than shipping neither: raising the tier
   * to `inference:invoke` hands the full enumeration to precisely the
   * fleet-peer class the completion route's refusal parity exists to keep
   * from learning what this Station has but has NOT contributed. A peer that
   * cannot discover a withheld model through `POST /api/inference/completions`
   * must not be able to read the whole list here.
   *
   * So the payload is now `station.fleet-contribution/v1` — the same
   * disclosure surface as `GET /api/inference/manifest`, from the same
   * projection. The schema version is the honest signal that this is a
   * different thing than it was; a consumer branching on `schemaVersion` sees
   * the change rather than silently reading a shorter list. Nothing in this
   * repo called it (the SDK's two exported functions had zero call sites),
   * and `docs/reference/api.md` records the change for out-of-repo embedders.
   *
   * archive#2051 retires the former tunnel-disclosure residue: like every
   * protected route, this read rejects a bare loopback or SSH-forwarded
   * request with `401 authentication_required`. The contributed subset remains
   * the only credentialed HTTP projection; the un-projected inventory is
   * in-process only.
   *
   * The un-projected inventory has NOT become unreachable to the code that
   * needs it: the conversation/context-window path reads the cached inventory
   * accessor in-process, and the manifest projection builds the inventory.
   * What is gone is the remote HTTP read of it.
   */
  app.get('/model-inventory', async (c) => {
    try {
      const data = boundFleetContributionManifest(
        await connectionService.getFleetContributionManifest(),
      );
      return c.json({ success: true, data });
    } catch {
      return c.json(
        {
          success: false,
          error: 'Failed to project the contributed model manifest',
        },
        500,
      );
    }
  });

  app.get('/:id', async (c) => {
    try {
      const id = param(c, 'id');
      const read =
        c.req.header(READ_FOR_START_HEADER) !== undefined
          ? await lists.readForStart(
              id,
              c.req.raw.signal,
              startDeadline(c.req.header(START_REMAINING_HEADER)),
            )
          : await connectionService.readConnection(id);
      if (read.status === 'unreadable') {
        // Saved but unreadable is not absent: a 404 would say it is gone
        // while its record is still there.
        return c.json(
          {
            success: false,
            error: `Connection '${read.failure.connectionId}' is saved but could not be read: ${read.failure.reason}`,
          },
          503,
        );
      }
      // Another Station asks only for an engine it wants to run work on.
      if (
        read.status === 'absent' ||
        (read.connection.kind === 'model' && options.isStation?.(c))
      ) {
        return c.json({ success: false, error: 'Connection not found' }, 404);
      }
      return c.json({
        success: true,
        data: redactConnectionSecrets(read.connection),
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/:id/quota', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const current = () => options.requestCurrent?.(c.req.raw) === true;
    const refused = () =>
      c.json({ error: { code: 'insufficient_scope' } }, 403);
    if (!current()) return refused();
    try {
      const data = await connectionService.readQuotaSnapshot(param(c, 'id'));
      return current() ? c.json(data) : refused();
    } catch (error: unknown) {
      if (!current()) return refused();
      const message = errorMessage(error);
      return c.json(
        { success: false, error: message },
        /not found/i.test(message) ? 404 : 500,
      );
    }
  });

  app.post('/', validateWrite, async (c) => {
    let writeBegan = false;
    try {
      const body = getBody(c) as ConnectionConfig;
      const id = body.id || randomUUID();
      const outcome = await withConnectionNamespaceLock(id, async () => {
        // POST is create-only: an engine connection is adapter-owned and is
        // updated with PUT, so naming an existing registration here is refused
        // (409) after the same namespace guard PUT meets.
        const existing = body.id
          ? await connectionService.getConnection(id)
          : undefined;
        const refused = namespaceWriteRefusal(c, id, existing, body);
        if (refused) return { refused };
        return {
          mutation: await saveConnection(
            restoreConnectionSecrets({ ...body, id }),
            {
              createOnly: true,
              onWriteBegin: () => {
                writeBegan = true;
              },
            },
          ),
        };
      });
      if ('refused' in outcome) return outcome.refused;
      const { mutation } = outcome;
      return c.json(
        {
          success: true,
          data: redactConnectionSecrets(mutation.value),
          ...configurationActivationPayload(mutation.activation),
        },
        configurationMutationStatus(mutation.activation, 201),
      );
    } catch (error: unknown) {
      return saveFailure(
        c,
        error,
        writeBegan,
        error instanceof ConnectionAlreadyExistsError ? 409 : 400,
      );
    }
  });

  app.put('/:id', validateUpdate, async (c) => {
    let writeBegan = false;
    try {
      const body = getBody(c) as ConnectionConfig;
      const id = param(c, 'id');
      const mutation = await withConnectionNamespaceLock(id, () =>
        captureConfigurationMutation(
          options.applyConfigurationMutation,
          async (beginMutation) => {
            // This read shares the configuration queue with the settings update.
            // Inspecting prerequisites here could start an engine being turned off.
            const existing = await connectionService.getConnection(
              id,
              NO_ENGINE_CHECKS,
            );
            if (body.kind !== 'model') {
              const launchSettings =
                existing?.kind === 'agent'
                  ? existing
                  : hasConfigurableEngineProgram(id)
                    ? (
                        await connectionService.listRuntimeConnectionCatalog(
                          NO_ENGINE_CHECKS,
                        )
                      ).find((candidate) => candidate.id === id)
                    : undefined;
              const refused = engineLaunchWriteRefusal(
                c,
                launchSettings?.type ?? id,
                body.config,
                launchSettings?.config,
                options.engineLaunchPreview,
              );
              if (refused) return { refused };
            }
            const restored = restoreConnectionSecrets(
              { ...body, id },
              existing,
            );
            const refused = namespaceWriteRefusal(c, id, existing, restored);
            if (refused) return { refused };
            const connection = await connectionService.saveConnection(
              restored,
              {
                onWriteBegin: () => {
                  writeBegan = true;
                },
              },
            );
            beginMutation();
            return { connection };
          },
        ),
      );
      if ('refused' in mutation.value) return mutation.value.refused;
      return c.json(
        {
          success: true,
          data: redactConnectionSecrets(mutation.value.connection),
          ...configurationActivationPayload(mutation.activation),
        },
        configurationMutationStatus(mutation.activation, 200),
      );
    } catch (error: unknown) {
      return saveFailure(c, error, writeBegan, 400);
    }
  });

  app.delete('/:id', async (c) => {
    // Once the delete has begun, the connection may already be gone, so a
    // failure after that point is never a refusal a client may read as "it is
    // still there".
    let writeBegan = false;
    try {
      const id = param(c, 'id');
      const mutation = await mutate(() =>
        connectionService.deleteConnection(id, {
          onWriteBegin: () => {
            writeBegan = true;
          },
        }),
      );
      return c.json(
        {
          success: true,
          ...configurationActivationPayload(mutation.activation),
        },
        configurationMutationStatus(mutation.activation, 200),
      );
    } catch (error: unknown) {
      if (writeBegan)
        return c.json(
          {
            success: false as const,
            error:
              'Station could not confirm whether this connection was deleted. Check the saved list before trying again.',
            code: 'connection_delete_outcome_unknown',
          },
          500,
        );
      return c.json(
        {
          success: false as const,
          error: errorMessage(error),
          persisted: false as const,
        },
        400,
      );
    }
  });

  /**
   * Who may check a provider before it is kept: the Station operator in
   * person, as for the engine installer routes. The check sends a key to an
   * address the caller chose, so an agent, an automation, a device the operator
   * has not paired as their own, and a Station's internal caller are all
   * refused. `orchestration:operate` (the pairing-scope floor) is not enough on
   * its own, because a limited browser can hold it.
   */
  const mayCheckProvider = (c: Context) =>
    (options.requestCurrent?.(c.req.raw) ?? true) &&
    stationControlRequestAuthority(c.req.raw)?.kind !== 'caller' &&
    isOperatorInPersonNotAgent(c.req.raw);

  /**
   * Check a provider before it is kept. The body is a connection as the create
   * route takes it. Nothing is saved or recorded: the person keeps the
   * settings with the create or update route, after a `passed` answer.
   *
   * The check uses only the key in the body. A saved provider's stored key is
   * never used here (a saved provider is re-checked with its Test route), and a
   * marker that says a key exists is dropped, so this route cannot send a saved
   * key anywhere. Of what is saved under the body's id, only the hidden part of
   * the address is put back, and only when the shown address is unchanged.
   *
   * The address is held to the check's destination policy: link-local and
   * cloud metadata addresses are refused, and a redirect is never followed.
   * The answer is a bounded projection. Its `reason` is a fixed sentence chosen
   * by the kind of failure (`provider-check-words.ts`), never text taken from a
   * transport error or a provider, and an unexpected failure says nothing of
   * its cause.
   */
  app.post(
    '/check',
    async (c, next) => {
      if (mayCheckProvider(c)) return next();
      return c.json(
        {
          success: false,
          code: 'operator_only',
          error:
            'Checking a provider’s key is done from the Station operator’s device.',
        },
        403,
      );
    },
    validateWrite,
    async (c) => {
      try {
        const body = getBody(c) as ConnectionConfig;
        if (body.kind !== 'model') {
          return c.json(
            {
              success: false,
              error: 'Only a provider can be checked before it is saved.',
            },
            400,
          );
        }
        const candidate = providerToCheck(
          body,
          connectionService.savedProvider(body.id),
        );
        const data = await connectionService.checkBeforeSave(
          {
            id: candidate.id,
            type: candidate.type,
            name: candidate.name,
            config: candidate.config,
            enabled: true,
            capabilities: candidate.capabilities.filter(
              (capability): capability is 'llm' | 'embedding' | 'vectordb' =>
                capability === 'llm' ||
                capability === 'embedding' ||
                capability === 'vectordb',
            ),
          },
          { signal: c.req.raw.signal },
        );
        return c.json({ success: true, data });
      } catch (error: unknown) {
        if (error instanceof ProviderCheckDestinationError) {
          return c.json({ success: false, error: error.publicMessage }, 400);
        }
        // Whatever else went wrong, the cause stays out of the answer: it can
        // quote the request, and the request carries a key.
        return c.json(
          { success: false, error: 'Station could not run this check.' },
          500,
        );
      }
    },
  );

  app.post('/:id/test', async (c) => {
    try {
      // A person asks to look again: no answer from before.
      clearCliProbes();
      const id = param(c, 'id');
      const data = await lists.whileTesting(id, () =>
        connectionService.testConnection(id),
      );
      return c.json({ success: true, data });
    } catch (error: unknown) {
      const message = errorMessage(error);
      const status = /not found/i.test(message) ? 404 : 400;
      return c.json({ success: false, error: message }, status);
    }
  });

  /**
   * Ask a saved OpenAI-compatible provider which request formats its address
   * answers, and remember the answer for the configuration it was asked of. It
   * sends the provider's saved key to its saved address, as the test route
   * does, through the same destination policy, and never follows a redirect.
   * The answer is three enumerated values and a time: nothing the server sent.
   */
  app.post('/:id/formats', async (c) => {
    // The same authority as the draft check: it sends the saved key to the
    // saved address, so only the Station operator in person may ask. A device
    // that merely holds `orchestration:operate` does not. The format gate on
    // saving an engine's route asks internally and does not come through here.
    if (!mayCheckProvider(c)) {
      return c.json(
        {
          success: false,
          code: 'operator_only',
          error:
            'Checking a provider’s formats is done from the Station operator’s device.',
        },
        403,
      );
    }
    try {
      const data = await connectionService.checkSavedFormats(param(c, 'id'), {
        signal: c.req.raw.signal,
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      if (error instanceof ProviderCheckDestinationError) {
        return c.json({ success: false, error: error.publicMessage }, 400);
      }
      const message = errorMessage(error);
      if (/not found/i.test(message)) {
        return c.json(
          { success: false, code: 'connection_not_found', error: message },
          404,
        );
      }
      // A provider with no address has no formats to ask about; anything else
      // says nothing of its cause, because the request carried a key.
      return c.json(
        {
          success: false,
          error: /no address|only a provider/i.test(message)
            ? 'Only a provider added by its address, or a proxy, has request formats.'
            : 'Station could not check this provider’s formats.',
        },
        /no address|only a provider/i.test(message) ? 400 : 500,
      );
    }
  });

  app.post('/:id/smoke', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        confirmed?: unknown;
        timeoutMs?: unknown;
      };
      const data = await connectionService.smokeConnection(param(c, 'id'), {
        confirmed: body.confirmed === true,
        ...(typeof body.timeoutMs === 'number'
          ? { timeoutMs: body.timeoutMs }
          : {}),
      });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      const message = errorMessage(error);
      const status = /not found/i.test(message) ? 404 : 400;
      return c.json({ success: false, error: message }, status);
    }
  });

  return app;
}
