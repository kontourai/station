import type { AppConfig } from '@kontourai/station-contracts/config';
import { connectionUnusableReason } from '@kontourai/station-contracts/connection-usability';
import type { MonitoringEmitter } from '../../monitoring/emitter.js';
import type { ProviderService } from '../connections/provider-service.js';
import type { GatewayFinish, GatewayRequest } from './local-v1-wire.js';

const MAX_CONCURRENT = 4;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export class GatewayError extends Error {
  constructor(
    readonly status: 404 | 429 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type GatewayGeneration =
  | { type: 'text'; text: string }
  | { type: 'finish'; finish: GatewayFinish };

export class LocalV1Gateway {
  private active = 0;

  constructor(
    private readonly providers: Pick<
      ProviderService,
      | 'listProviderConnections'
      | 'resolveModelConnection'
      | 'getLaunchabilityRevision'
    >,
    private readonly getConfig: () => Promise<
      Pick<AppConfig, 'defaultModel' | 'defaultLLMProvider'>
    >,
    private readonly monitoring: Pick<MonitoringEmitter, 'emitModelComplete'>,
  ) {}

  private async routes() {
    const config = await this.getConfig();
    const connections = this.providers
      .listProviderConnections()
      .filter((entry) => entry.enabled && entry.capabilities.includes('llm'));
    const defaultConnection =
      config.defaultLLMProvider?.trim() ||
      (connections.length === 1 ? connections[0].id : undefined);
    return connections.flatMap((connection) => {
      if (connectionUnusableReason(connection)) return [];
      const configured = connection.config?.defaultModel;
      const models = new Set([
        typeof configured === 'string' ? configured.trim() : undefined,
        connection.id === defaultConnection
          ? config.defaultModel?.trim()
          : undefined,
      ]);
      return [...models].flatMap((model) => {
        if (!model) return [];
        const id = [connection.id, model].map(encodeURIComponent).join(':');
        if (id.length > 512) return [];
        return [{ id, providerId: connection.id, model }];
      });
    });
  }

  async listModels() {
    return (await this.routes()).map(({ id }) => ({
      id,
      object: 'model' as const,
      created: 0,
      owned_by: 'station',
    }));
  }

  async *generate(
    request: GatewayRequest,
    traceId: string,
    signal: AbortSignal,
  ): AsyncGenerator<GatewayGeneration> {
    if (this.active >= MAX_CONCURRENT) {
      throw new GatewayError(
        429,
        'rate_limit_error',
        'Station gateway capacity is full.',
      );
    }
    this.active += 1;
    try {
      const revision = this.providers.getLaunchabilityRevision();
      const route = (await this.routes()).find(
        ({ id }) => id === request.model,
      );
      if (!route)
        throw new GatewayError(
          404,
          'not_found_error',
          'The requested Station model route is unavailable.',
        );
      const { model, provider } = await this.providers.resolveModelConnection(
        route.providerId,
        route.model,
        signal,
      );
      signal.throwIfAborted();
      if (revision !== this.providers.getLaunchabilityRevision())
        throw this.providerFailure();
      let bytes = 0;
      for await (const chunk of provider.createStream({
        model,
        messages: request.messages,
        signal,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
      })) {
        signal.throwIfAborted();
        if (chunk.type === 'text-delta' && chunk.content) {
          bytes += Buffer.byteLength(chunk.content);
          if (bytes > MAX_OUTPUT_BYTES) throw this.providerFailure();
          yield { type: 'text', text: chunk.content };
        } else if (chunk.type === 'finish') {
          const { inputTokens, outputTokens, totalTokens } = chunk.usage ?? {};
          const usage = chunk.usage
            ? { inputTokens, outputTokens, totalTokens }
            : undefined;
          this.monitoring.emitModelComplete({
            traceId,
            model: route.id,
            reason: chunk.finishReason,
            usage,
          });
          yield {
            type: 'finish',
            finish: { reason: chunk.finishReason, usage },
          };
          return;
        } else if (chunk.type === 'error' || chunk.type === 'tool-call') {
          throw this.providerFailure();
        }
      }
      throw this.providerFailure();
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw this.providerFailure();
    } finally {
      this.active -= 1;
    }
  }

  private providerFailure(): GatewayError {
    return new GatewayError(
      502,
      'api_error',
      'The configured provider could not complete the request.',
    );
  }
}
