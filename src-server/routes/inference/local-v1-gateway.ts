import { randomUUID } from 'node:crypto';
import { type Context, Hono } from 'hono';
import { classifyOperatorCredentialPosition } from '../../security/host-operator-credential.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  GatewayError,
  type LocalV1Gateway,
} from '../../services/inference/local-v1-gateway.js';
import {
  type GatewayProtocol,
  gatewayDelta,
  gatewayEnd,
  gatewayError,
  gatewayResponse,
  gatewayStart,
  parseGatewayRequest,
} from '../../services/inference/local-v1-wire.js';
import { raceWithSignal } from '../../utils/bounded-async.js';
import {
  RequestBodyTooLargeError,
  readRequestText,
} from '../schemas/schema-validation.js';
import { streamSSE } from '../sse-response.js';

const MAX_BODY_BYTES = 1024 * 1024;
const GENERATION_TIMEOUT_MS = 120_000;
const gatewayFailures = {
  not_found_error: {
    status: 404,
    message: 'The requested Station model route is unavailable.',
  },
  rate_limit_error: {
    status: 429,
    message: 'Station gateway capacity is full.',
  },
  api_error: {
    status: 502,
    message: 'The configured provider could not complete the request.',
  },
} as const;

export function createLocalV1GatewayRoutes(
  preview: FeaturePreviewSelector,
  gateway: Pick<LocalV1Gateway, 'listModels' | 'generate'>,
) {
  const app = new Hono();

  async function admit(c: Context, run: () => Promise<Response>) {
    c.header('Cache-Control', 'no-store');
    const principal = getRuntimeAuthenticatedRequestPrincipal(c.req.raw);
    if (
      principal?.kind !== 'credential' ||
      principal.source !== 'bearer' ||
      principal.operatorSession ||
      classifyOperatorCredentialPosition(c) !== 'host-direct'
    ) {
      return c.json(
        { error: { code: 'local_inference_credential_required' } },
        403,
      );
    }
    return preview.select({
      enabled: run,
      disabled: async () =>
        c.json(
          new FeaturePreviewDisabledError(
            'local-v1-gateway',
            'Local API gateway',
          ).refusal,
          404,
        ),
    });
  }

  function message(protocol: GatewayProtocol) {
    return (c: Context) =>
      admit(c, async () => {
        let body: unknown;
        try {
          body = JSON.parse(await readRequestText(c.req.raw, MAX_BODY_BYTES));
        } catch (error) {
          const tooLarge = error instanceof RequestBodyTooLargeError;
          return c.json(
            gatewayError(
              protocol,
              'invalid_request_error',
              tooLarge
                ? 'The request exceeds 1 MiB.'
                : 'Expected a JSON request.',
            ),
            tooLarge ? 413 : 400,
          );
        }
        const request = parseGatewayRequest(protocol, body);
        if (!request)
          return c.json(
            gatewayError(
              protocol,
              'invalid_request_error',
              'Expected a supported text-only completion request.',
            ),
            400,
          );

        const traceId = randomUUID();
        const id =
          protocol === 'openai' ? `chatcmpl-${traceId}` : `msg_${traceId}`;
        const identity = {
          id,
          model: request.model,
          created: Math.floor(Date.now() / 1000),
        };
        const client = new AbortController();
        const signal = AbortSignal.any([
          c.req.raw.signal,
          client.signal,
          AbortSignal.timeout(GENERATION_TIMEOUT_MS),
        ]);
        const generation = gateway.generate(request, traceId, signal);
        const next = () => raceWithSignal(generation.next(), signal);
        const finish = () => {
          client.abort();
          void generation.return(undefined).catch(() => {});
        };
        try {
          // Pull once before writing headers so admission, capacity and early
          // upstream failures have an ordinary HTTP error status.
          const first = await next();
          if (request.stream) {
            const response = streamSSE(c, async (stream) => {
              stream.onAbort(() => client.abort());
              const write = (frame: Parameters<typeof stream.writeSSE>[0]) =>
                raceWithSignal(stream.writeSSE(frame), signal);
              try {
                for (const frame of gatewayStart(protocol, identity))
                  await write(frame);
                for (let part = first; !part.done; part = await next()) {
                  if (part.value.type === 'text') {
                    await write(
                      gatewayDelta(protocol, identity, part.value.text),
                    );
                  } else {
                    for (const frame of gatewayEnd(
                      protocol,
                      identity,
                      part.value.finish,
                      request.includeUsage,
                    ))
                      await write(frame);
                  }
                }
              } catch {
                if (signal.aborted) stream.abort();
                else {
                  await write({
                    ...(protocol === 'anthropic' ? { event: 'error' } : {}),
                    data: JSON.stringify(
                      gatewayError(
                        protocol,
                        'api_error',
                        'The provider stream ended early.',
                      ),
                    ),
                  });
                }
              } finally {
                finish();
              }
            });
            response.headers.set('Cache-Control', 'no-store');
            return response;
          }
          let content = '';
          for (let part = first; !part.done; part = await next()) {
            if (part.value.type === 'text') content += part.value.text;
            else {
              finish();
              return c.json(
                gatewayResponse(protocol, identity, content, part.value.finish),
              );
            }
          }
          throw new Error('Incomplete generation');
        } catch (error) {
          finish();
          const code = error instanceof GatewayError ? error.code : 'api_error';
          const { status, message } = gatewayFailures[code];
          return c.json(gatewayError(protocol, code, message), status);
        }
      });
  }

  app.get('/models', (c) =>
    admit(c, async () => {
      try {
        const data = await gateway.listModels();
        return c.json({ object: 'list', data });
      } catch {
        return c.json(
          gatewayError(
            'openai',
            'api_error',
            'Station model routes are unavailable.',
          ),
          502,
        );
      }
    }),
  );
  app.post('/chat/completions', message('openai'));
  app.post('/messages', message('anthropic'));
  return app;
}
