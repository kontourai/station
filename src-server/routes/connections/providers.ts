/**
 * Provider Connection Routes
 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { OpenToOthersError } from '@kontourai/station-shared/station-home-folder';
import { type Context, Hono } from 'hono';
import {
  createEmbeddingProvider,
  createLLMProvider,
  createVectorDbProvider,
} from '../../providers/connection-factories.js';
import { safeListModelCatalog } from '../../providers/llm/model-catalog.js';
import type { AgentConfigurationMutationRunner } from '../../runtime/types.js';
import { withoutCredentialModels } from '../../services/connections/connection-refusal-redaction.js';
import {
  type ProviderService,
  providerTypeLabel,
} from '../../services/connections/provider-service.js';
import { providerOps } from '../../telemetry/metrics.js';
import { assertBoundedJsonResponse } from '../chat/bounded-response.js';
import {
  connectionAddressRefusal,
  errorMessage,
  getBody,
  param,
  providerSchema,
  providerUpdateSchema,
  validate,
} from '../schemas/schemas.js';
import {
  captureConfigurationMutation,
  configurationActivationPayload,
  configurationMutationStatus,
} from '../system/configuration-activation.js';
import {
  redactLegacyProviderSecrets,
  restoreLegacyProviderSecrets,
} from './provider-secrets.js';

/**
 * The classified check the rest of the product reads, named structurally so
 * these legacy routes can consult it without depending on the whole service
 * (archive#3654 review, M2).
 *
 * `testConnection` is the explicit, classified check — the same one the
 * connections UI and the CLI run, including the fallback chat probe that is
 * the only evidence a catalogue-less connection can produce. It belongs on a
 * POST and nowhere else.
 *
 * `getModelConnectionCheck` READS the standing receipt for one connection:
 * no provider is constructed, no request is made, no other connection is
 * touched (archive#3654). The first version of this consulted the
 * whole model listing, which runs catalogue discovery against every
 * configured provider — a GET for one connection amplified into network
 * traffic to all of them, at a polling frequency no one here can see.
 */
export interface ProviderCheckAuthority {
  testConnection(id: string): Promise<{ healthy: boolean; reason?: string }>;
  getModelConnectionCheck(
    id: string,
  ): { status: string; reason?: string } | null;
  /** Refuses an edit that leaves an engine's proxy not answering its format. */
  assertRoutedProviderEditAnswers?(
    previous: ProviderConnectionConfig | undefined,
    next: ProviderConnectionConfig,
  ): Promise<void>;
}

const OPEN_KEYS_FOLDER =
  "Nothing was saved. Other accounts on this computer can open the folder with your keys, and Station couldn't close it. See the notice about the data folder.";

export function createProviderRoutes(
  providerService: ProviderService,
  options: {
    applyConfigurationMutation?: AgentConfigurationMutationRunner;
    /**
     * Optional so an isolated composition (and the route tests that predate
     * this) still works: without it these routes answer from the provider's
     * own health boolean exactly as they always did.
     */
    connectionService?: ProviderCheckAuthority;
  } = {},
) {
  const app = new Hono();
  const validateWrite = validate(providerSchema, {
    refusal: connectionAddressRefusal,
    writeRefusal: true,
  });
  const validateUpdate = validate(providerUpdateSchema, {
    refusal: connectionAddressRefusal,
    writeRefusal: true,
  });

  /**
   * A save that failed. Before the write began, nothing was stored and the
   * answer says so (`persisted: false`); once it had begun, the record may be
   * saved, so the answer is a 500 that says the outcome is unknown, never a 4xx.
   */
  const saveFailure = (
    c: Context,
    error: unknown,
    writeBegan: boolean,
  ): Response =>
    // Refused before the first byte, although the save had been called.
    writeBegan && !(error instanceof OpenToOthersError)
      ? c.json(
          {
            success: false,
            error:
              'Station could not confirm whether this provider was saved. Check the saved list before trying again.',
            code: 'connection_save_outcome_unknown',
          },
          500,
        )
      : c.json(
          {
            success: false,
            // Paths are taken out of answers, so this one needs none.
            error:
              error instanceof OpenToOthersError
                ? OPEN_KEYS_FOLDER
                : errorMessage(error),
            persisted: false,
          },
          400,
        );

  /**
   * The standing classified observation already recorded for THIS connection,
   * or `null` when nothing has observed its current configuration.
   *
   * A bare `healthCheck()` boolean is not the same question. Bedrock's is now
   * "did AWS answer with a catalogue", so an IAM identity allowed
   * `InvokeModel` and denied the listing — a connection an explicit test can
   * prove works, and whose pass is protected from being superseded by that
   * very catalogue answer — reported `healthy: false` here (archive#3654 review, M2).
   * Reading the receipt instead means these endpoints and the connections
   * surface answer from one derivation, and reading only THIS connection's
   * receipt means a targeted GET stays targeted.
   */
  const standingCheck = (id: string) => {
    if (!options.connectionService) return null;
    const check = options.connectionService.getModelConnectionCheck(id);
    if (!check || check.status === 'not-checked') return null;
    return {
      healthy: check.status === 'passed',
      status: check.status,
      ...(check.reason ? { reason: check.reason } : {}),
    };
  };
  const mutate = <T>(operation: (beginMutation: () => void) => Promise<T>) =>
    captureConfigurationMutation(options.applyConfigurationMutation, operation);

  app.get('/', async (c) => {
    try {
      providerOps.add(1, { op: 'list' });
      const data = await providerService.listProviderConnections();
      return c.json({
        success: true,
        data: data.map(redactLegacyProviderSecrets),
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/', validateWrite, async (c) => {
    let writeBegan = false;
    try {
      const body = restoreLegacyProviderSecrets(
        getBody(c) as ProviderConnectionConfig,
      );
      if (body.type === 'ollama' && body.capabilities === undefined) {
        return c.json(
          {
            success: false,
            error: 'Specify capabilities for the Ollama connection.',
            persisted: false,
          },
          400,
        );
      }
      const result = await mutate(async (beginMutation) => {
        const duplicate = providerService.findDuplicateConnection(
          body.type,
          body.config ?? {},
        );
        if (duplicate) return { kind: 'duplicate', duplicate } as const;
        if (!body.id) body.id = randomUUID();
        beginMutation();
        providerOps.add(1, { op: 'register' });
        writeBegan = true;
        await providerService.saveProviderConnection(body);
        return { kind: 'created', connection: body } as const;
      });
      if (result.value.kind === 'duplicate') {
        providerOps.add(1, { op: 'duplicate-rejected', type: body.type });
        return c.json(
          {
            success: false,
            error: `A connection to this ${providerTypeLabel(body.type)} server already exists: ${result.value.duplicate.name}`,
            existingId: result.value.duplicate.id,
            persisted: false,
          },
          409,
        );
      }
      return c.json(
        {
          success: true,
          data: redactLegacyProviderSecrets(result.value.connection),
          ...configurationActivationPayload(result.activation),
        },
        configurationMutationStatus(result.activation, 201),
      );
    } catch (error: unknown) {
      return saveFailure(c, error, writeBegan);
    }
  });

  app.put('/:id', validateUpdate, async (c) => {
    let writeBegan = false;
    try {
      const id = param(c, 'id');
      const body = getBody(c) as Omit<ProviderConnectionConfig, 'id'>;
      const result = await mutate(async (beginMutation) => {
        const existing = providerService
          .listProviderConnections()
          .find((connection) => connection.id === id);
        if (!existing) return { kind: 'missing' } as const;
        const connection = restoreLegacyProviderSecrets(
          { ...body, id } as ProviderConnectionConfig,
          existing,
        );
        if (isDeepStrictEqual(existing, connection)) {
          return { kind: 'unchanged', connection } as const;
        }
        // An engine routed through this provider keeps being answered in its
        // format, or the edit is refused before anything is written.
        if (options.connectionService?.assertRoutedProviderEditAnswers) {
          await options.connectionService.assertRoutedProviderEditAnswers(
            existing,
            connection,
          );
        }
        beginMutation();
        writeBegan = true;
        await providerService.saveProviderConnection(connection);
        return { kind: 'updated', connection } as const;
      });
      if (result.value.kind === 'missing') {
        return c.json(
          { success: false, error: 'Provider not found', persisted: false },
          404,
        );
      }
      return c.json(
        {
          success: true,
          data: redactLegacyProviderSecrets(result.value.connection),
          ...configurationActivationPayload(result.activation),
        },
        configurationMutationStatus(result.activation, 200),
      );
    } catch (error: unknown) {
      return saveFailure(c, error, writeBegan);
    }
  });

  app.delete('/:id', async (c) => {
    // As for a save: once the delete has begun, the provider may already be
    // gone, so a later failure says the outcome is unknown.
    let writeBegan = false;
    try {
      const id = param(c, 'id');
      providerOps.add(1, { op: 'delete' });
      const result = await mutate(async (beginMutation) => {
        const existing = providerService
          .listProviderConnections()
          .some((connection) => connection.id === id);
        if (!existing) return false;
        beginMutation();
        writeBegan = true;
        await providerService.deleteProviderConnection(id);
        return true;
      });
      if (!result.value) {
        return c.json(
          { success: false, error: 'Provider not found', persisted: false },
          404,
        );
      }
      return c.json(
        {
          success: true,
          ...configurationActivationPayload(result.activation),
        },
        configurationMutationStatus(result.activation, 200),
      );
    } catch (error: unknown) {
      if (writeBegan)
        return c.json(
          {
            success: false,
            error:
              'Station could not confirm whether this provider was deleted. Check the saved list before trying again.',
            code: 'connection_delete_outcome_unknown',
          },
          500,
        );
      return c.json(
        { success: false, error: errorMessage(error), persisted: false },
        400,
      );
    }
  });

  app.post('/:id/test', async (c) => {
    try {
      const id = param(c, 'id');
      const connections = await providerService.listProviderConnections();
      const conn = connections.find((p) => p.id === id);
      if (!conn)
        return c.json({ success: false, error: 'Provider not found' }, 404);
      if (!conn.enabled || !conn.capabilities.includes('llm')) {
        return c.json(
          {
            success: false,
            error: 'Provider is not an enabled LLM connection',
          },
          400,
        );
      }

      const provider = createLLMProvider(conn);
      if (!provider)
        return c.json(
          {
            success: false,
            error: `No provider implementation for type: ${conn.type}`,
          },
          400,
        );

      // An explicit test is exactly what the connection service's classified
      // check is, chat fallback and all — running the bare health boolean here
      // instead answered a narrower question than the caller asked (archive#3654
      // review, M2).
      if (options.connectionService) {
        const outcome = await options.connectionService.testConnection(id);
        return c.json({
          success: true,
          data: {
            healthy: outcome.healthy,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          },
        });
      }
      const healthy = await providerService.checkHealth(provider, conn.type);
      return c.json({ success: true, data: { healthy } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/:id/health', async (c) => {
    try {
      const id = param(c, 'id');
      providerOps.add(1, { op: 'health' });
      const connections = await providerService.listProviderConnections();
      const conn = connections.find((p) => p.id === id);
      if (!conn)
        return c.json({ success: false, error: 'Provider not found' }, 404);

      const provider = createLLMProvider(conn);
      if (!provider)
        return c.json({
          success: true,
          data: {
            healthy: false,
            reason: `No implementation for type: ${conn.type}`,
          },
        });

      const classified = standingCheck(id);
      const healthy = classified
        ? classified.healthy
        : await providerService.checkHealth(provider, conn.type);
      return c.json({
        success: true,
        data: {
          healthy,
          type: conn.type,
          name: conn.name,
          // Additive: a boolean cannot tell "these settings were refused" from
          // "reachable, and nothing has proven it can run work yet".
          ...(classified
            ? {
                status: classified.status,
                ...(classified.reason ? { reason: classified.reason } : {}),
              }
            : {}),
        },
      });
    } catch (error: unknown) {
      return c.json({
        success: true,
        data: { healthy: false, reason: errorMessage(error) },
      });
    }
  });

  app.get('/:id/models', async (c) => {
    try {
      const id = param(c, 'id');
      const connections = await providerService.listProviderConnections();
      const conn = connections.find((p) => p.id === id);
      if (!conn)
        return c.json({ success: false, error: 'Provider not found' }, 404);
      if (!conn.enabled || !conn.capabilities.includes('llm')) {
        return c.json(
          {
            success: false,
            error: 'Provider is not an enabled LLM connection',
          },
          400,
        );
      }

      const provider = createLLMProvider(conn);
      if (!provider)
        return c.json(
          {
            success: false,
            error: `No provider implementation for type: ${conn.type}`,
          },
          400,
        );

      const configuredModel =
        typeof conn.config.defaultModel === 'string'
          ? conn.config.defaultModel.trim()
          : '';
      const catalog = await safeListModelCatalog(
        provider,
        configuredModel ? [{ id: configuredModel, name: configuredModel }] : [],
        undefined,
        c.req.raw.signal,
      );
      // The catalogue is the provider's own text: an entry that carries the
      // saved key is dropped before the response is bounded and serialised.
      return c.json(
        assertBoundedJsonResponse(
          {
            success: true,
            data: withoutCredentialModels(catalog.models, conn.config),
          },
          'Provider model catalog',
        ),
      );
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/:id/test-embedding', async (c) => {
    try {
      const id = param(c, 'id');
      const connections = await providerService.listProviderConnections();
      const conn = connections.find((p) => p.id === id);
      if (!conn)
        return c.json({ success: false, error: 'Provider not found' }, 404);
      const provider = createEmbeddingProvider(conn);
      if (!provider)
        return c.json(
          {
            success: false,
            error: `No embedding implementation for type: ${conn.type}`,
          },
          400,
        );
      // Plugin-provided embedding providers are not required to expose a
      // health probe. Treating an absent probe as healthy turns a missing
      // observation into a credential verdict.
      const healthy = provider.healthCheck
        ? await provider.healthCheck()
        : null;
      return c.json({ success: true, data: { healthy } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/:id/test-vectordb', async (c) => {
    try {
      const id = param(c, 'id');
      const connections = await providerService.listProviderConnections();
      const conn = connections.find((p) => p.id === id);
      if (!conn)
        return c.json({ success: false, error: 'Provider not found' }, 404);
      const provider = createVectorDbProvider(conn);
      if (!provider)
        return c.json(
          {
            success: false,
            error: `No vectordb implementation for type: ${conn.type}`,
          },
          400,
        );
      const healthy = await provider
        .namespaceExists('__health-check')
        .then(() => true)
        .catch(() => false);
      return c.json({ success: true, data: { healthy } });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
