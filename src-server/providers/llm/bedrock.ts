/**
 * Bedrock provider setup for VoltAgent using Vercel AI SDK
 */

import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { AgentSpec } from '@kontourai/station-contracts/agent';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { errorMessage } from '../../utils/error-message.js';
import { createLogger } from '../../utils/logger.js';
import {
  type BedrockAuthConfig,
  bedrockAiSdkCredentials,
} from './bedrock-credentials.js';
import { resolveBedrockRegion } from './bedrock-region.js';

const logger = createLogger({ name: 'bedrock' });

export interface BedrockProviderOptions {
  appConfig: AppConfig;
  agentSpec?: AgentSpec;
  /**
   * The bedrock connection's auth mode (docs/design/connections-onboarding.md
   * §3.1; HIGH-3, review fix round). Absent = chain, today's behavior.
   */
  auth?: BedrockAuthConfig;
  /** The bound connection's own region, between agent and workspace scope. */
  connectionRegion?: string;
}

/**
 * Create Bedrock provider instance with config
 */
export function createBedrockProvider(
  options: BedrockProviderOptions,
): ReturnType<ReturnType<typeof createAmazonBedrock>['languageModel']> {
  const { appConfig, agentSpec, auth, connectionRegion } = options;

  const model = agentSpec?.model || appConfig.defaultModel;
  // archive#1557: one resolver, shared with the model-catalogue route and with
  // the provenance the Settings badge renders.
  const { region } = resolveBedrockRegion({
    agentRegion: agentSpec?.region,
    connectionRegion,
    configRegion: appConfig.region,
    env: process.env,
  });

  const provider = createAmazonBedrock({
    region,
    ...bedrockAiSdkCredentials(auth),
  });

  return provider.languageModel(model);
}

const BEDROCK_CREDENTIALS_TIMEOUT_MS = 2_000;

/**
 * Check if AWS credentials are configured.
 *
 * `signal` ends this caller's wait and its timer (#5831): the AWS provider
 * chain itself cannot be cancelled, so a status scan whose budget ends stops
 * waiting and leaves no timer behind. Each call still runs its own chain; a
 * lookup is never shared across callers, so a stalled one given up on by a
 * status scan cannot decide what the Bedrock adapter's prerequisite sees.
 */
export async function checkBedrockCredentials(
  options: { signal?: AbortSignal } = {},
): Promise<boolean> {
  const { signal } = options;
  if (signal?.aborted) return false;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const provider = fromNodeProviderChain();
    // Cap resolution. With no creds configured, the chain falls through to the
    // EC2 IMDS probe, which waits out a ~4s timeout on non-EC2 hosts and stalls
    // the first /api/system/status (the whole app blocks on it). A 2s ceiling
    // keeps real env/profile/SSO creds working while failing fast when none.
    await Promise.race([
      provider(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('bedrock-credentials-timeout')),
          BEDROCK_CREDENTIALS_TIMEOUT_MS,
        );
        if (signal) {
          onAbort = () => reject(new Error('bedrock-credentials-aborted'));
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
    return true;
  } catch (error) {
    // "No credentials configured" is the expected answer for a default install
    // — the documented credential-free path is Ollama — so it is not an error
    // and must not print. Only a genuinely unexpected probe failure is worth
    // surfacing, and never with a stack: this runs on every startup.
    if (!isAbsentCredentials(error)) {
      logger.debug(
        `Bedrock credential probe failed unexpectedly: ${errorMessage(error)}`,
      );
    }
    return false;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Did the probe simply find no credentials, rather than fail?
 *
 * The AWS provider chain reports exhaustion as `CredentialsProviderError`, and
 * our own 2s ceiling rejects with `bedrock-credentials-timeout` when the chain
 * stalls on the EC2 IMDS probe on a non-EC2 host. Both mean "not configured".
 * A caller that stopped waiting (`bedrock-credentials-aborted`) learned
 * nothing, which is not a failure worth logging either.
 */
function isAbsentCredentials(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'CredentialsProviderError' ||
    error.message === 'bedrock-credentials-timeout' ||
    error.message === 'bedrock-credentials-aborted' ||
    /could not load credentials/i.test(error.message)
  );
}
