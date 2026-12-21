import type {
  IPullRequestProvider,
  PullRequest,
} from '@kontourai/station-contracts/pull-request-provider';

/** A pull request as a person or tool names it: the link store's identity. */
interface PullRequestIdentityQuery {
  provider: string;
  host: string;
  repository: { owner: string; name: string };
  ref: string;
}

type PullRequestIdentityRead =
  | {
      kind: 'current';
      pullRequest: PullRequest;
      /** When the forge was read, when the provider reports it (cached). */
      observedAt?: string;
    }
  | { kind: 'unsupported' }
  /** `thrown`: the provider call failed outright, rather than answering no. */
  | { kind: 'unavailable'; thrown: boolean; reason?: string };

function providerForIdentity(
  providers: () => IPullRequestProvider[],
  identity: PullRequestIdentityQuery,
) {
  return providers().find(
    (candidate) =>
      candidate.id === identity.provider &&
      candidate.canServeHost(identity.host),
  );
}

/** Return only evidence of a merge. Never use a second reader to overrule
 * an unavailable observation, a closed PR or a mismatched identity. */
export async function readMergedPullRequestByIdentity(
  providers: () => IPullRequestProvider[],
  identity: PullRequestIdentityQuery,
): Promise<(PullRequestIdentityQuery & { nativeId: string }) | undefined> {
  const provider = providerForIdentity(providers, identity);
  if (!provider) return;
  if (provider.observeMergeByIdentity) {
    try {
      const result = await provider.observeMergeByIdentity(
        { host: identity.host, repository: identity.repository },
        identity.ref,
      );
      if (result.state === 'merged') return result.identity;
      if (result.state !== 'unsupported') return;
    } catch {
      return;
    }
  }
  const detail = await readPullRequestByIdentity(() => [provider], identity);
  return detail.kind === 'current' && detail.pullRequest.state === 'MERGED'
    ? detail.pullRequest
    : undefined;
}

/** Read the named pull request for conversation and status surfaces.
 * Never search by branch. */
export async function readPullRequestByIdentity(
  providers: () => IPullRequestProvider[],
  identity: PullRequestIdentityQuery,
  /**
   * `status`: the narrow, shared read a status surface needs, where the
   * provider offers one (`getPullRequestStatusByIdentity`); otherwise the
   * full read.
   */
  options: { status?: true; includeMergeQueue?: boolean } = {},
): Promise<PullRequestIdentityRead> {
  const provider = providerForIdentity(providers, identity);
  const read =
    (options.status &&
      provider?.getPullRequestStatusByIdentity?.bind(provider)) ||
    provider?.getPullRequestByIdentity?.bind(provider);
  if (!read) return { kind: 'unsupported' };
  try {
    const result = await read(
      {
        host: identity.host,
        repository: identity.repository,
        ...(options.includeMergeQueue ? { includeMergeQueue: true } : {}),
      },
      identity.ref,
    );
    return result.available && result.data
      ? {
          kind: 'current',
          pullRequest: result.data,
          ...('observedAt' in result && typeof result.observedAt === 'string'
            ? { observedAt: result.observedAt }
            : {}),
        }
      : {
          kind: 'unavailable',
          thrown: false,
          ...(result.reason ? { reason: result.reason } : {}),
        };
  } catch {
    return { kind: 'unavailable', thrown: true };
  }
}
