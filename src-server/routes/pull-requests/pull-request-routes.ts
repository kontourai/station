import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import {
  type IPullRequestProvider,
  narrowMergeMethods,
  narrowToOffered,
  PULL_REQUEST_REVIEW_PARTS,
  type PullRequestResult,
} from '@kontourai/station-contracts/pull-request-provider';
import { Hono } from 'hono';
import { z } from 'zod/v3';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  PULL_REQUEST_REFERENCE_SEARCH_MAX,
  type PullRequestReferenceReads,
} from '../../services/pull-requests/pull-request-reference-reads.js';
import type { PullRequestReviewGuideService } from '../../services/pull-requests/pull-request-review-guide.js';
import { reviewGuideFailureDetail } from '../../services/pull-requests/pull-request-review-guide-errors.js';
import { pullRequestOps } from '../../telemetry/metrics.js';
import { boundedIntQuery } from '../../utils/bounded-int-query.js';
import { getBody, param, validate } from '../schemas/schemas.js';

const openInputSchema = z
  .object({
    title: z.string().trim().min(1),
    body: z.string().optional(),
    base: z.string().min(1).optional(),
    head: z.string().min(1).optional(),
  })
  .strict();

const mergeInputSchema = z
  .object({
    method: z.enum(['merge', 'squash', 'rebase']),
    autoMerge: z.boolean().optional(),
    expectedHeadSha: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/i)
      .optional(),
  })
  .strict();

const reviewInputSchema = z
  .object({
    action: z.enum(['comment', 'approve']),
    expectedHeadSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
    body: z.string().max(16_384).optional(),
  })
  .strict()
  .refine(
    (value) => value.action !== 'comment' || Boolean(value.body?.trim()),
    { message: 'A comment needs text.' },
  );

type Identity = (c: any) => string | undefined;
/**
 * What a route needs of the checkout. Only `/open` acts on the current branch;
 * every other route addresses a pull request by number (#2474). `repository`
 * is the one the URL names, so an umbrella project can find its checkout.
 */
export interface PullRequestContextRequest {
  requireBranchState: boolean;
  repository?: { host: string; owner: string; name: string };
}

export function createPullRequestRoutes(
  providers: () => IPullRequestProvider[],
  context: (c: any, request: PullRequestContextRequest) => Promise<any>,
  options: {
    guideWriterIdentityForRequest?: Identity;
    guides?: PullRequestReviewGuideService;
    operatorIdentityForRequest: Identity;
    workspaceEnabled?: () => boolean;
    linkOpened?: (
      request: Request,
      thread: string,
      identity: PullRequestLinkIdentity,
      actor: string,
    ) => Promise<void>;
    isRequestPrincipalCurrent?: (request: Request) => boolean;
    /**
     * The composer's `#` menu (Pull request references preview). Absent:
     * the route is not offered.
     */
    references?: {
      preview: FeaturePreviewSelector;
      reads: PullRequestReferenceReads;
    };
  },
) {
  const app = new Hono();
  // A refusal carries WHY: the panel shows it, and "Provider unavailable"
  // for a checkout the resolver refused sent the reader to a Refresh that
  // could never fix it.
  const resolve = async (
    c: any,
    // Explicit at every call site: a new route must decide whether it acts on
    // the current branch, not inherit either answer by default.
    requireBranchState: boolean,
  ): Promise<
    { refused: string } | { provider: IPullRequestProvider; context: any }
  > => {
    const resolution = await context(c, {
      requireBranchState,
      repository: {
        host: c.req.param('host'),
        owner: c.req.param('owner'),
        name: c.req.param('repo'),
      },
    });
    if (!resolution?.available)
      return {
        refused: resolution?.reason ?? 'Pull request context is unavailable',
      };
    const provider = providers().find(
      (x) =>
        x.id === c.req.param('provider') &&
        x.canServeHost(c.req.param('host')) &&
        x.getHost(resolution.context) === c.req.param('host'),
    );
    if (!provider)
      return {
        refused: "No provider serves this pull request's host for the project",
      };
    const { owner, repo } = c.req.param();
    // Forges treat owner and repository names case-insensitively, so a link
    // written `Kontourai/Station` names this checkout's `kontourai/station`.
    if (
      owner.toLowerCase() !==
        resolution.context.repository.owner.toLowerCase() ||
      repo.toLowerCase() !== resolution.context.repository.name.toLowerCase()
    ) {
      return {
        refused:
          "This pull request belongs to a different repository than the project's checkout",
      };
    }
    return { provider, context: resolution.context };
  };
  const operator = (c: any) => options.operatorIdentityForRequest(c);
  const current = (c: any) =>
    options.isRequestPrincipalCurrent?.(c.req.raw) ?? true;
  const narrow = <T>(
    provider: IPullRequestProvider,
    result: PullRequestResult<T>,
  ): PullRequestResult<T> => ({
    ...result,
    effectiveCapabilities: narrowToOffered(
      provider.offeredCapabilities,
      result.effectiveCapabilities,
    ),
    effectiveMergeMethods: narrowMergeMethods(
      provider.offeredMergeMethods,
      result.effectiveMergeMethods,
    ),
  });
  const list = async (
    provider: IPullRequestProvider,
    checkout: Parameters<IPullRequestProvider['listPullRequests']>[0],
    state: string | undefined,
    limit?: number,
  ) => {
    pullRequestOps.add(1, {
      operation: 'list',
      repo: `${checkout.repository.owner}/${checkout.repository.name}`,
    });
    return narrow(
      provider,
      await provider.listPullRequests(checkout, { state, limit }),
    );
  };
  const checkoutList = async (
    provider: IPullRequestProvider,
    checkout: Parameters<IPullRequestProvider['listPullRequests']>[0],
    state: string,
    cursor: string | undefined,
  ) => {
    if (!provider.listPullRequestPage)
      return list(provider, checkout, state, 30);
    pullRequestOps.add(1, {
      operation: 'list',
      repo: `${checkout.repository.owner}/${checkout.repository.name}`,
    });
    const { data, ...availability } = await provider.listPullRequestPage(
      checkout,
      {
        state,
        cursor,
        limit: 30,
      },
    );
    return {
      ...narrow(provider, { ...availability, data: data?.items }),
      ...(data?.nextCursor ? { nextCursor: data.nextCursor } : {}),
    };
  };
  app.get('/context', async (c) => {
    const resolution = await context(c, { requireBranchState: false });
    if (!resolution?.available) {
      return c.json({
        success: true,
        data: {
          available: false,
          reason: resolution?.reason ?? 'Pull request context is unavailable',
          // #1536 G5: carried through so the panel can tell the ordinary
          // local repository from a forge that refused.
          ...(resolution?.cause ? { cause: resolution.cause } : {}),
        },
      });
    }
    const provider = providers().find((candidate) => {
      const host = candidate.getHost(resolution.context);
      return candidate.canServeHost(host);
    });
    if (!provider) {
      return c.json({
        success: true,
        data: { available: false, reason: 'Provider unavailable' },
      });
    }
    const state = c.req.query('list');
    if (
      state !== undefined &&
      !['OPEN', 'MERGED', 'CLOSED', 'ALL'].includes(state)
    ) {
      return c.json(
        { success: false, error: 'Invalid pull request state' },
        400,
      );
    }
    const cursor = c.req.query('cursor');
    if (
      cursor !== undefined &&
      (!state ||
        !provider.listPullRequestPage ||
        !cursor ||
        cursor.length > 512)
    ) {
      return c.json(
        { success: false, error: 'Invalid pull request page cursor' },
        400,
      );
    }
    const pullRequests =
      state === undefined
        ? undefined
        : await checkoutList(provider, resolution.context, state, cursor);
    return c.json({
      success: true,
      data: {
        available: true,
        ...(pullRequests ? { pullRequests } : {}),
        provider: provider.id,
        providerLabel: provider.displayName,
        automation: {
          feedback: typeof provider.getFeedbackObservation === 'function',
          taskBranchDiscovery:
            typeof provider.findOpenPullRequestsByHead === 'function',
        },
        host: provider.getHost(resolution.context),
        repository: {
          owner: resolution.context.repository.owner,
          name: resolution.context.repository.name,
        },
        ...(resolution.context.pushTargetOwner
          ? { pushTargetOwner: resolution.context.pushTargetOwner }
          : {}),
        ...(resolution.context.branch
          ? { branch: resolution.context.branch }
          : {}),
      },
    });
  });
  const references = options.references;
  if (references)
    app.get('/references', async (c) => {
      const enabled = references.preview.select({
        enabled: () => true,
        disabled: () => false,
      });
      if (!enabled)
        return c.json(
          {
            success: false,
            error:
              'Enable Pull request references in Settings → Advanced → Feature previews.',
            code: 'feature_preview_disabled',
            previewId: 'pull-request-references',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          },
          404,
        );
      if (!current(c))
        return c.json({ success: false, error: 'Station access changed' }, 403);
      const ref = c.req.query('ref');
      const search = c.req.query('q')?.trim();
      if (ref !== undefined && !/^[1-9]\d{0,9}$/.test(ref))
        return c.json(
          { success: false, error: 'Invalid pull request number' },
          400,
        );
      if (
        search !== undefined &&
        (!search || search.length > PULL_REQUEST_REFERENCE_SEARCH_MAX)
      )
        return c.json({ success: false, error: 'Invalid search' }, 400);
      if (ref !== undefined && search !== undefined)
        return c.json(
          { success: false, error: 'Search by number or by text, not both' },
          400,
        );
      const resolution = await context(c, { requireBranchState: false });
      if (!resolution?.available)
        return c.json({
          success: true,
          data: {
            available: false,
            reason: resolution?.reason ?? 'Pull request context is unavailable',
            ...(resolution?.cause ? { cause: resolution.cause } : {}),
          },
        });
      const provider = providers().find((candidate) =>
        candidate.canServeHost(candidate.getHost(resolution.context)),
      );
      if (!provider)
        return c.json({
          success: true,
          data: {
            available: false,
            reason: 'No pull request provider serves this repository',
            cause: 'no-provider',
          },
        });
      pullRequestOps.add(1, {
        operation: 'references',
        repo: `${resolution.context.repository.owner}/${resolution.context.repository.name}`,
      });
      const searched =
        search === undefined
          ? undefined
          : references.reads.search(provider, resolution.context, search);
      const read = await (ref !== undefined
        ? references.reads.exact(provider, resolution.context, ref)
        : (searched ?? references.reads.recent(provider, resolution.context)));
      // Access may have changed while the forge answered.
      if (!current(c))
        return c.json({ success: false, error: 'Station access changed' }, 403);
      if (!read.available)
        return c.json({
          success: true,
          data: { available: false, reason: read.reason },
        });
      return c.json({
        success: true,
        data: {
          available: true,
          provider: provider.id,
          providerLabel: provider.displayName,
          host: provider.getHost(resolution.context).toLowerCase(),
          repository: {
            owner: resolution.context.repository.owner,
            name: resolution.context.repository.name,
          },
          pullRequests: read.pullRequests,
          ...(search !== undefined && !searched
            ? { searchUnsupported: true }
            : {}),
        },
      });
    });
  app.get('/:provider/:host/:owner/:repo', async (c) => {
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    return c.json({
      success: true,
      data: await list(
        x.provider,
        x.context,
        c.req.query('state'),
        boundedIntQuery(c.req.query('limit'), { min: 0, max: 100 }) ||
          undefined,
      ),
    });
  });
  // Registered before `/:ref`, which would otherwise claim this path. A
  // conflict indicator's read (#2937): branch mergeability only, never the
  // review list's bodies, commits, reviews and comments.
  app.get('/:provider/:host/:owner/:repo/mergeability', async (c) => {
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    if (!x.provider.listOpenPullRequestMergeability)
      return c.json(
        {
          success: false,
          error: 'This provider does not report branch mergeability',
        },
        404,
      );
    pullRequestOps.add(1, {
      operation: 'mergeability',
      repo: `${x.context.repository.owner}/${x.context.repository.name}`,
    });
    return c.json({
      success: true,
      data: narrow(
        x.provider,
        await x.provider.listOpenPullRequestMergeability(x.context),
      ),
    });
  });
  app.get('/:provider/:host/:owner/:repo/:ref', async (c) => {
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    return c.json({
      success: true,
      data: narrow(
        x.provider,
        await x.provider.getPullRequest(x.context, c.req.param('ref')),
      ),
    });
  });
  app.get('/:provider/:host/:owner/:repo/:ref/review', async (c) => {
    if (!current(c))
      return c.json({ success: false, error: 'Station access changed' }, 403);
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    if (!/^[1-9]\d*$/.test(param(c, 'ref')))
      return c.json(
        { success: false, error: 'An exact pull request number is required' },
        400,
      );
    c.header('Cache-Control', 'private, no-store');
    if (c.req.query('job') !== undefined) {
      const actor = operator(c);
      const allowed = () =>
        !!actor &&
        current(c) &&
        operator(c) === actor &&
        options.workspaceEnabled?.();
      if (!allowed())
        return c.json(
          {
            success: false,
            error: 'Job details require the workspace operator',
          },
          403,
        );
      const query = z
        .object({
          jobId: z.string().regex(/^[1-9]\d{0,19}$/),
          headSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
          page: z.coerce.number().int().min(0).max(700).default(0),
        })
        .safeParse({
          jobId: c.req.query('job'),
          headSha: c.req.query('head'),
          page: c.req.query('page'),
        });
      if (!query.success || c.req.query('part') !== 'checks')
        return c.json(
          { success: false, error: 'An exact check and commit are required' },
          400,
        );
      if (!x.provider.getCheckDetails)
        return c.json(
          { success: false, error: 'Job details unavailable' },
          409,
        );
      const details = await x.provider.getCheckDetails(
        x.context,
        param(c, 'ref'),
        query.data,
      );
      if (!allowed())
        return c.json({ success: false, error: 'Station access changed' }, 403);
      return c.json({ success: true, data: narrow(x.provider, details) });
    }
    if (!x.provider.getReviewSnapshot) {
      const availability = await x.provider.getAvailability(x.context);
      return c.json({
        success: true,
        data: narrow(x.provider, {
          ...availability,
          available: false,
          reason: 'This provider does not support in-app review snapshots.',
        }),
      });
    }
    const part = z
      .enum(PULL_REQUEST_REVIEW_PARTS)
      .optional()
      .safeParse(c.req.query('part'));
    if (!part.success)
      return c.json({ success: false, error: 'Unknown review section' }, 400);
    const canReadLogs = () => !!operator(c) && !!options.workspaceEnabled?.();
    const result = part.data
      ? await x.provider.getReviewSnapshot(
          x.context,
          param(c, 'ref'),
          part.data,
        )
      : await x.provider.getReviewSnapshot(x.context, param(c, 'ref'));
    if (!current(c))
      return c.json({ success: false, error: 'Station access changed' }, 403);
    const checks = result.data?.checks;
    if (
      result.data &&
      checks?.state === 'available' &&
      checks.checks.some((check) => check.jobId) &&
      !canReadLogs()
    ) {
      return c.json({
        success: true,
        data: narrow(x.provider, {
          ...result,
          data: {
            ...result.data,
            checks: {
              ...checks,
              checks: checks.checks.map(({ jobId, ...check }) => check),
            },
          },
        }),
      });
    }
    return c.json({ success: true, data: narrow(x.provider, result) });
  });
  const guidePath = '/:provider/:host/:owner/:repo/:ref/guide';
  app.on(['GET', 'POST'], guidePath, async (c) => {
    if (!current(c))
      return c.json({ success: false, error: 'Station access changed' }, 403);
    if (!options.guides?.enabled())
      return c.json({ success: true, data: { enabled: false } });
    if (!/^[1-9]\d*$/.test(param(c, 'ref')))
      return c.json(
        { success: false, error: 'An exact pull request number is required' },
        400,
      );
    const guideWriter = () =>
      options.guideWriterIdentityForRequest?.(c) ?? operator(c);
    const actor = guideWriter();
    if (c.req.method === 'POST' && !actor)
      return c.json(
        { success: false, error: 'Operator authentication required' },
        403,
      );
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    const identity = {
      provider: param(c, 'provider'),
      host: param(c, 'host'),
      repository: { owner: param(c, 'owner'), name: param(c, 'repo') },
      ref: param(c, 'ref'),
    };
    c.header('Cache-Control', 'private, no-store');
    if (c.req.method === 'GET' && c.req.query('status') === '1') {
      if (!current(c))
        return c.json({ success: false, error: 'Station access changed' }, 403);
      return c.json({
        success: true,
        data: { enabled: true, ...options.guides.status(identity) },
      });
    }
    let force = false;
    if (c.req.method === 'POST') {
      const parsed = z
        .object({ force: z.boolean().optional() })
        .strict()
        .safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success)
        return c.json(
          { success: false, error: 'Expected an optional force boolean.' },
          400,
        );
      force = parsed.data.force === true;
      try {
        options.guides.assertCapacity(identity);
      } catch (error) {
        return c.json(
          {
            success: false,
            error: reviewGuideFailureDetail(error, 'request'),
          },
          409,
        );
      }
    }
    if (!x.provider.getReviewSnapshot)
      return c.json(
        { success: false, error: 'Provider review snapshots are unavailable' },
        409,
      );
    const observed = await x.provider.getReviewSnapshot(
      x.context,
      param(c, 'ref'),
    );
    if (!current(c))
      return c.json({ success: false, error: 'Station access changed' }, 403);
    if (!observed.available || !observed.data)
      return c.json(
        { success: false, error: observed.reason ?? 'Review unavailable' },
        409,
      );
    try {
      const result =
        c.req.method === 'POST'
          ? options.guides.start(
              { identity, context: x.context, snapshot: observed.data },
              () => current(c) && guideWriter() === actor,
              force,
            )
          : options.guides.read(
              identity,
              observed.data.headSha,
              observed.data.diff.state === 'available'
                ? observed.data.diff.patch
                : undefined,
            );
      return c.json({ success: true, data: { enabled: true, ...result } });
    } catch (error) {
      return c.json(
        {
          success: false,
          error: reviewGuideFailureDetail(
            error,
            c.req.method === 'GET' ? 'read' : 'request',
          ),
        },
        409,
      );
    }
  });
  app.post(
    '/:provider/:host/:owner/:repo/:ref/review',
    validate(reviewInputSchema),
    async (c) => {
      const actor = operator(c);
      if (!actor)
        return c.json(
          { success: false, error: 'Operator authentication required' },
          403,
        );
      const x = await resolve(c, false);
      if ('refused' in x)
        return c.json({ success: false, error: x.refused }, 404);
      if (!/^[1-9]\d*$/.test(param(c, 'ref')))
        return c.json(
          { success: false, error: 'An exact pull request number is required' },
          400,
        );
      const input: z.infer<typeof reviewInputSchema> = getBody(c);
      const availability = await x.provider.getAvailability(x.context);
      const capabilities = narrowToOffered(
        x.provider.offeredCapabilities,
        availability.effectiveCapabilities,
      );
      if (
        !availability.available ||
        !capabilities[input.action] ||
        !x.provider.submitReview
      )
        return c.json(
          {
            success: false,
            error: 'This provider review capability is unavailable',
          },
          409,
        );
      if (operator(c) !== actor || !current(c))
        return c.json(
          { success: false, error: 'Operator authentication changed' },
          403,
        );
      return c.json({
        success: true,
        data: narrow(
          x.provider,
          await x.provider.submitReview(x.context, param(c, 'ref'), input, {
            isCurrent: () => current(c) && operator(c) === actor,
          }),
        ),
      });
    },
  );
  app.post(
    '/:provider/:host/:owner/:repo/open',
    async (c, next) => {
      if (!operator(c) || !current(c))
        return c.json(
          { success: false, error: 'Operator authentication required' },
          403,
        );
      await next();
    },
    validate(openInputSchema, { maxBodyBytes: 128 * 1024 }),
    async (c) => {
      const actor = operator(c);
      const x = await resolve(c, true);
      if ('refused' in x)
        return c.json({ success: false, error: x.refused }, 404);
      if (!actor || operator(c) !== actor || !current(c))
        return c.json(
          { success: false, error: 'Operator authentication changed' },
          403,
        );
      const thread = c.req.query('thread');
      const link = thread && options.workspaceEnabled?.() && options.linkOpened;
      pullRequestOps.add(1, {
        operation: 'open',
        repo: `${x.context.repository.owner}/${x.context.repository.name}`,
      });
      const result = narrow(
        x.provider,
        await x.provider.openPullRequest(x.context, getBody(c)),
      );
      // Creation already happened. An unavailable read-back or link must never
      // make a caller think it should submit the same create again.
      if (!thread || !link || !result.available)
        return c.json({ success: true, data: result });
      const pr = result.data;
      const { owner, name } = x.context.repository;
      if (
        pr &&
        pr.provider === x.provider.id &&
        pr.host === x.provider.getHost(x.context) &&
        pr.repository.owner === owner &&
        pr.repository.name === name &&
        /^[1-9]\d*$/.test(pr.ref) &&
        current(c) &&
        operator(c) === actor &&
        options.workspaceEnabled?.()
      ) {
        try {
          await link(
            c.req.raw,
            thread,
            {
              provider: pr.provider,
              host: pr.host,
              repository: { owner, name },
              ref: pr.ref,
            },
            actor,
          );
          return c.json({
            success: true,
            data: { ...result, linkStatus: 'linked' },
          });
        } catch {
          // The link store rechecks authority under its write lock.
        }
      }
      return c.json({
        success: true,
        data: { ...result, linkStatus: 'unlinked' },
      });
    },
  );
  app.post('/:provider/:host/:owner/:repo/:ref/comments', async (c) => {
    if (!operator(c))
      return c.json(
        { success: false, error: 'Operator authentication required' },
        403,
      );
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    pullRequestOps.add(1, {
      operation: 'comment',
      repo: `${x.context.repository.owner}/${x.context.repository.name}`,
    });
    return c.json({
      success: true,
      data: narrow(
        x.provider,
        await x.provider.createComment(
          x.context,
          c.req.param('ref'),
          getBody(c) as any,
        ),
      ),
    });
  });
  app.post('/:provider/:host/:owner/:repo/:ref/approve', async (c) => {
    if (!operator(c))
      return c.json(
        { success: false, error: 'Operator authentication required' },
        403,
      );
    const x = await resolve(c, false);
    if ('refused' in x)
      return c.json({ success: false, error: x.refused }, 404);
    pullRequestOps.add(1, {
      operation: 'approve',
      repo: `${x.context.repository.owner}/${x.context.repository.name}`,
    });
    return c.json({
      success: true,
      data: narrow(
        x.provider,
        await x.provider.approvePullRequest(
          x.context,
          c.req.param('ref'),
          getBody(c) as any,
        ),
      ),
    });
  });
  app.post(
    '/:provider/:host/:owner/:repo/:ref/merge',
    validate(mergeInputSchema),
    async (c) => {
      const actor = operator(c);
      if (!actor)
        return c.json(
          { success: false, error: 'Operator authentication required' },
          403,
        );
      const x = await resolve(c, false);
      if ('refused' in x)
        return c.json({ success: false, error: x.refused }, 404);
      const input = getBody(c);
      const availability = await x.provider.getAvailability(x.context);
      const capability = input.autoMerge ? 'autoMerge' : 'merge';
      const effective = narrowToOffered(
        x.provider.offeredCapabilities,
        availability.effectiveCapabilities,
      );
      if (!effective[capability])
        return c.json(
          {
            success: false,
            error: `Pull request capability unavailable: ${capability}`,
          },
          409,
        );
      pullRequestOps.add(1, {
        operation: capability,
        repo: `${x.context.repository.owner}/${x.context.repository.name}`,
      });
      return c.json({
        success: true,
        data: narrow(
          x.provider,
          input.expectedHeadSha
            ? await x.provider.mergePullRequest(
                x.context,
                param(c, 'ref'),
                input,
                { isCurrent: () => current(c) && operator(c) === actor },
              )
            : await x.provider.mergePullRequest(
                x.context,
                param(c, 'ref'),
                input,
              ),
        ),
      });
    },
  );
  return app;
}
