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

// The provider chain cannot be cancelled, so a lookup that outlives its caller
// keeps running. Callers who arrive meanwhile share it instead of starting a
// chain of their own, and a caller's `signal` ends that caller's wait (and its
// 2s timer) without waiting for the chain.
let credentialLookup: Promise<unknown> | undefined;

/**
 * Check if AWS credentials are configured
 */
export async function checkBedrockCredentials(
  signal?: AbortSignal,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    if (!credentialLookup) {
      const lookup: Promise<unknown> = fromNodeProviderChain()();
      credentialLookup = lookup;
      const clear = () => {
        if (credentialLookup === lookup) credentialLookup = undefined;
      };
      lookup.then(clear, clear);
    }
    const lookup = credentialLookup;
    // Cap resolution. With no creds configured, the chain falls through to the
    // EC2 IMDS probe, which waits out a ~4s timeout on non-EC2 hosts and stalls
    // the first /api/system/status (the whole app blocks on it). A 2s ceiling
    // keeps real env/profile/SSO creds working while failing fast when none.
    await Promise.race([
      lookup,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('bedrock-credentials-timeout')),
          2000,
        );
        if (signal) {
          onAbort = () => reject(new Error('bedrock-credentials-aborted'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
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
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Did the probe simply find no credentials, rather than fail?
 *
 * The AWS provider chain reports exhaustion as `CredentialsProviderError`, and
 * our own 2s ceiling rejects with `bedrock-credentials-timeout` when the chain
 * stalls on the EC2 IMDS probe on a non-EC2 host. Both mean "not configured".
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
