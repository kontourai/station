import type { LanguageModelV3 } from '@ai-sdk/provider';
import { modelProviderMayFailOver } from '../../providers/model-provider-failure.js';
import type { ProviderService } from '../../services/connections/provider-service.js';

type Candidate = Awaited<
  ReturnType<ProviderService['resolveModelFailovers']>
>[number];

export interface ModelConnectionFailover {
  enabled: () => boolean;
  candidates: (primaryId: string) => Promise<readonly Candidate[]>;
  accepted: (primaryId: string, candidate: Candidate) => void;
}

export function wrapModelConnectionFailover(
  primary: LanguageModelV3,
  primaryId: string,
  policy: ModelConnectionFailover,
  build: (candidate: Candidate) => LanguageModelV3,
): LanguageModelV3 {
  async function dispatch<T>(
    invoke: (model: LanguageModelV3) => PromiseLike<T>,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    let failure: unknown;
    try {
      return await invoke(primary);
    } catch (error) {
      failure = error;
    }
    if (
      signal?.aborted ||
      !modelProviderMayFailOver(failure) ||
      !policy.enabled()
    )
      throw failure;
    const candidates = await policy.candidates(primaryId);
    for (const candidate of candidates) {
      if (signal?.aborted || !policy.enabled()) break;
      const model = build(candidate);
      let response: T;
      try {
        response = await invoke(model);
      } catch (error) {
        if (!modelProviderMayFailOver(error)) throw error;
        failure = error;
        continue;
      }
      policy.accepted(primaryId, candidate);
      return response;
    }
    throw failure;
  }
  return {
    specificationVersion: primary.specificationVersion,
    provider: primary.provider,
    modelId: primary.modelId,
    supportedUrls: primary.supportedUrls,
    doGenerate: (options) =>
      dispatch((model) => model.doGenerate(options), options.abortSignal),
    doStream: (options) =>
      dispatch((model) => model.doStream(options), options.abortSignal),
  };
}
