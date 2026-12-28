import {
  BedrockClient,
  type FoundationModelSummary,
  ListFoundationModelsCommand,
} from '@aws-sdk/client-bedrock';
import { GetProductsCommand, PricingClient } from '@aws-sdk/client-pricing';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { Hono } from 'hono';
import { listAwsProfiles } from '../../providers/llm/aws-profiles.js';
import {
  type BedrockAuthConfig,
  bedrockClientAuth,
} from '../../providers/llm/bedrock-credentials.js';
import { resolveBedrockRegion } from '../../providers/llm/bedrock-region.js';
import { bedrockOps } from '../../telemetry/metrics.js';
import { createLogger } from '../../utils/logger.js';
import { errorMessage, param } from '../schemas/schemas.js';

const logger = createLogger({ name: 'models' });

/**
 * What `GET /capabilities` describes, stated on the response rather than left
 * to the route's name (archive#3373).
 *
 * `source` is the only catalogue this route has ever projected: Bedrock's
 * `ListFoundationModels`. It has no row for a Claude Code, Codex, ACP, or
 * Ollama model, so a model missing from `data` is not evidence that the model
 * lacks a capability — it is evidence that this catalogue does not describe it.
 *
 * `complete` says whether that one catalogue was actually enumerated.
 * `complete: false` means `data` is UNKNOWN, not empty: the AWS call was
 * refused (no credentials) and nothing was learned. A consumer that treats an
 * absent row as "unsupported" must first check `complete`, or it reports an
 * unqueryable Bedrock as "no model supports images".
 */
export interface ModelCapabilitiesEnvelope {
  success: true;
  data: unknown[];
  source: 'bedrock';
  complete: boolean;
  warning?: string;
}

/** The Bedrock connection the lists come from. */
interface BedrockListSource {
  auth: BedrockAuthConfig;
  /** When a person last checked it. A new check asks Bedrock again. */
  testedAt?: string;
}

export interface ModelsRouteDeps {
  /**
   * The enabled Bedrock connection (archive#3399), or nothing where none is
   * set up; then AWS is not asked and no credentials are looked for.
   *
   * The catalogue is one global answer, so this is one connection's auth: the
   * caller picks which. It cannot be per-connection the way inference is,
   * because this route is never asked about a particular connection.
   */
  getBedrockConnection: () =>
    | BedrockListSource
    | undefined
    | Promise<BedrockListSource | undefined>;

  /**
   * The stored application config. Required rather than optional
   * (archive#1557): this route used to read `process.env.AWS_REGION` alone,
   * so the catalogue a user picked models from could come from a different
   * region than the one Settings displayed and the inference path used.
   * Making the config a mandatory dependency is what stops a future caller
   * from re-forking the resolution.
   */
  getAppConfig: () => AppConfig | Promise<AppConfig>;
  now?: () => number;
}

const LIST_TTL_MS = 60 * 60 * 1000;
/** Looking for missing credentials takes seconds, so the answer is kept. */
const NO_CREDENTIALS_TTL_MS = 5 * 60 * 1000;

type BedrockList =
  | { models: FoundationModelSummary[] }
  /** Nothing was learned about the models, and why. */
  | { models?: undefined; warning: string };

export function createModelsRoutes(deps: ModelsRouteDeps) {
  const app = new Hono();
  const now = deps.now ?? Date.now;

  const currentRegion = async (): Promise<string> => {
    const appConfig = await deps.getAppConfig();
    return resolveBedrockRegion({
      configRegion: appConfig?.region,
      env: process.env,
    }).region;
  };

  const bedrockConnection = async () => {
    try {
      return await deps.getBedrockConnection();
    } catch (error) {
      logger.debug('Could not read the Bedrock connection', {
        error: errorMessage(error),
      });
      return undefined;
    }
  };

  const askBedrock = async (
    region: string,
    auth: BedrockAuthConfig,
  ): Promise<BedrockList> => {
    bedrockOps.add(1, { op: 'list_models' });
    try {
      const client = new BedrockClient({ region, ...bedrockClientAuth(auth) });
      const { modelSummaries = [] } = await client.send(
        new ListFoundationModelsCommand({}),
      );
      return {
        // LEGACY models still work.
        models: modelSummaries.filter(
          ({ modelLifecycle }) =>
            modelLifecycle?.status === 'ACTIVE' ||
            modelLifecycle?.status === 'LEGACY',
        ),
      };
    } catch (error: unknown) {
      // Absent credentials are an expected state, not a failure worth an
      // ERROR with a stack.
      if (
        (error instanceof Error && error.name === 'CredentialsProviderError') ||
        errorMessage(error)?.includes('credentials')
      ) {
        logger.debug('Bedrock models unavailable: no AWS credentials');
        return { warning: 'AWS credentials not configured' };
      }
      throw error;
    }
  };

  /**
   * Both lists below are views of one answer, so it is asked for once. The key
   * names everything the answer depends on: a changed region or connection,
   * or a new check of it, is a new question.
   */
  let last: { key: string; until: number; list: Promise<BedrockList> } | null =
    null;
  const bedrockList = async (): Promise<BedrockList> => {
    const source = await bedrockConnection();
    if (!source) return { warning: 'Amazon Bedrock is not set up' };
    const region = await currentRegion();
    const key = JSON.stringify([region, source.auth, source.testedAt]);
    if (last?.key === key && now() < last.until) return last.list;
    const asked = {
      key,
      until: Number.POSITIVE_INFINITY,
      list: askBedrock(region, source.auth),
    };
    last = asked;
    try {
      const list = await asked.list;
      asked.until = now() + (list.models ? LIST_TTL_MS : NO_CREDENTIALS_TTL_MS);
      return list;
    } catch (error) {
      if (last === asked) last = null;
      throw error;
    }
  };

  app.get('/', async (c) => {
    try {
      const list = await bedrockList();
      return c.json(
        list.models
          ? { success: true, data: list.models }
          : { success: true, data: [], warning: list.warning },
      );
    } catch (error: unknown) {
      logger.error('Error fetching model catalog', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/aws-profiles', async (c) => {
    try {
      bedrockOps.add(1, { op: 'list_aws_profiles' });
      const result = await listAwsProfiles();
      return c.json({ success: true, data: result });
    } catch (error: unknown) {
      logger.error('Error listing AWS profiles', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  /**
   * Bedrock foundation-model capabilities. Despite the path, this is not a
   * universal model-capability index — see {@link ModelCapabilitiesEnvelope}
   * for what `source` and `complete` commit to.
   */
  app.get('/capabilities', async (c) => {
    try {
      const list = await bedrockList();
      if (!list.models)
        // `complete: false` is what carries the difference between "Bedrock
        // reported no such model" and "Bedrock was never asked".
        return c.json({
          success: true,
          data: [],
          source: 'bedrock',
          complete: false,
          warning: list.warning,
        } satisfies ModelCapabilitiesEnvelope);
      const accepts = (model: FoundationModelSummary, ...inputs: string[]) =>
        inputs.some((input) =>
          ((model.inputModalities ?? []) as string[]).includes(input),
        );
      return c.json({
        success: true,
        data: list.models.map((model) => ({
          modelId: model.modelId,
          modelName: model.modelName,
          provider: model.providerName,
          inputModalities: model.inputModalities || [],
          outputModalities: model.outputModalities || [],
          supportsStreaming: model.responseStreamingSupported,
          supportsImages: accepts(model, 'IMAGE'),
          supportsVideo: accepts(model, 'VIDEO'),
          supportsAudio: accepts(model, 'AUDIO', 'SPEECH'),
          lifecycleStatus: model.modelLifecycle?.status,
        })),
        source: 'bedrock',
        complete: true,
      } satisfies ModelCapabilitiesEnvelope);
    } catch (error: unknown) {
      logger.error('Error fetching model capabilities', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/pricing/:modelId', async (c) => {
    try {
      const modelId = param(c, 'modelId');
      // An explicit `?region=` still wins — it is the caller asking about a
      // specific region, not a second opinion about which one is in effect.
      const region = c.req.query('region') || (await currentRegion());
      if (!(await bedrockConnection()))
        return c.json({
          success: true,
          data: {
            modelId,
            region,
            inputTokenPrice: null,
            outputTokenPrice: null,
            currency: 'USD',
          },
          warning: 'Amazon Bedrock is not set up',
        });
      bedrockOps.add(1, { op: 'get_pricing' });
      // Extract model name from modelId (e.g., "anthropic.claude-3-7-sonnet-20250219-v1:0" -> "Claude 3.7 Sonnet")
      const pricingClient = new PricingClient({ region: 'us-east-1' }); // Pricing API only in us-east-1

      const response = await pricingClient.send(
        new GetProductsCommand({
          ServiceCode: 'AmazonBedrock',
          MaxResults: 100,
          Filters: [{ Field: 'regionCode', Value: region, Type: 'TERM_MATCH' }],
        }),
      );

      const priceList = response.PriceList || [];
      const modelPricing: {
        modelId: string;
        region: string;
        inputTokenPrice: number | null;
        outputTokenPrice: number | null;
        currency: string;
      } = {
        modelId,
        region,
        inputTokenPrice: null,
        outputTokenPrice: null,
        currency: 'USD',
      };

      // Parse pricing data
      for (const priceItem of priceList) {
        const data = JSON.parse(priceItem);
        const attrs = data.product?.attributes || {};

        // Match by model name or ID
        if (
          attrs.model &&
          modelId
            .toLowerCase()
            .includes(attrs.model.toLowerCase().replace(/\s+/g, '-'))
        ) {
          const terms = data.terms?.OnDemand || {};
          const termKey = Object.keys(terms)[0];
          if (termKey) {
            const dimensions = terms[termKey].priceDimensions || {};
            const dimKey = Object.keys(dimensions)[0];
            if (dimKey) {
              const price = parseFloat(
                dimensions[dimKey].pricePerUnit?.USD || '0',
              );

              if (attrs.inferenceType?.includes('input')) {
                modelPricing.inputTokenPrice = price;
              } else if (attrs.inferenceType?.includes('output')) {
                modelPricing.outputTokenPrice = price;
              }
            }
          }
        }
      }

      return c.json({ success: true, data: modelPricing });
    } catch (error: unknown) {
      logger.error('Error fetching model pricing', { error });
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
