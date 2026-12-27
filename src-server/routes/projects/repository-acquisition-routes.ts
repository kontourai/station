import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import {
  type GitHubSignInManager,
  gitHubSignIn,
} from '../../services/projects/github-sign-in.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import {
  RepositoryAcquisitionConflict,
  RepositoryAcquisitionInputError,
  type RepositoryAcquisitionService,
  repositoryAcquisitionRequestSchema,
} from '../../services/projects/repository-acquisition-service.js';
import {
  RepositoryProviderCatalog,
  RepositoryProviderUnavailable,
} from '../../services/projects/repository-provider-catalog.js';
import { getBody, param, validate } from '../schemas/schemas.js';

/** A GitHub login, as the list names it. */
const githubSignOutSchema = z
  .object({ account: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/) })
  .strict();

/** Acquisition uses this host's Git credentials; only its operator may invoke it. */
export function createRepositoryAcquisitionRoutes(
  service: RepositoryAcquisitionService,
  mayOperate: (request: Request) => boolean = isOperatorInPersonNotAgent,
  catalog = new RepositoryProviderCatalog(),
  signIn: () => GitHubSignInManager = gitHubSignIn,
) {
  const app = new Hono();
  // Signs this computer's `gh` in, so only the operator in person may start,
  // read or end it: the answer carries the code to approve.
  const githubSignIn =
    (press?: (manager: GitHubSignInManager, current: () => boolean) => void) =>
    async (c: Context) => {
      const mayOperateNow = () => mayOperate(c.req.raw);
      if (!mayOperateNow()) return denied(c);
      const manager = signIn();
      press?.(manager, mayOperateNow);
      return guardProjectResponse(
        c.json({ success: true, data: await manager.view() }),
        async () => mayOperateNow() && !c.req.raw.signal.aborted,
      );
    };
  app.get('/repository-providers/github/sign-in', githubSignIn());
  app.post(
    '/repository-providers/github/sign-in',
    githubSignIn((manager, current) => manager.start(current)),
  );
  app.delete(
    '/repository-providers/github/sign-in',
    githubSignIn((manager) => manager.cancel()),
  );
  app.get('/repository-providers/github/account', async (c) => {
    const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
    if (!current()) return denied(c);
    const login = await catalog.gitHubAccount();
    if (!current()) return denied(c);
    return guardProjectResponse(
      login === undefined
        ? c.json(
            {
              success: false,
              code: 'github_account_unavailable',
              error: 'Station could not ask GitHub who is signed in.',
            },
            503,
          )
        : c.json({ success: true, data: { login } }),
      async () => current(),
    );
  });
  app.post(
    '/repository-providers/github/sign-out',
    validate(githubSignOutSchema),
    async (c) => {
      const mayOperateNow = () => mayOperate(c.req.raw);
      if (!mayOperateNow()) return denied(c);
      const { account } = getBody(c) as z.infer<typeof githubSignOutSchema>;
      const manager = signIn();
      const result = await manager
        .signOut(account, mayOperateNow)
        .catch(() => 'failed' as const);
      if (result === 'not-allowed' || !mayOperateNow()) return denied(c);
      if (result === 'signed-out')
        return guardProjectResponse(
          c.json({ success: true, data: await manager.view() }),
          async () => mayOperateNow() && !c.req.raw.signal.aborted,
        );
      return result === 'account-changed'
        ? c.json(
            {
              success: false,
              code: 'github_account_changed',
              error: 'Another GitHub account is active now.',
            },
            409,
          )
        : c.json(
            {
              success: false,
              code: 'github_sign_out_failed',
              error:
                "GitHub's tool couldn't sign out. Check the Station computer's internet connection, then try again.",
            },
            503,
          );
    },
  );
  app.get('/repository-providers/:provider', async (c) => {
    if (!mayOperate(c.req.raw)) return denied(c);
    const provider = z
      .enum(['github', 'gitlab'])
      .safeParse(c.req.param('provider'));
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .safeParse(c.req.query('page') ?? '1');
    if (!provider.success || !page.success)
      return c.json(
        { success: false, error: 'Choose GitHub or GitLab and a valid page.' },
        400,
      );
    try {
      const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
      const data = await catalog.list(provider.data, page.data, () => {
        if (!current())
          throw new Error('Repository discovery authority ended.');
      });
      if (!current()) return denied(c);
      return guardProjectResponse(c.json({ success: true, data }), async () =>
        current(),
      );
    } catch (error) {
      if (!mayOperate(c.req.raw) || c.req.raw.signal.aborted) return denied(c);
      const code =
        error instanceof RepositoryProviderUnavailable
          ? error.code
          : 'repository_catalog_unavailable';
      return c.json(
        {
          success: false,
          code,
          error:
            code === 'repository_cli_missing'
              ? 'The provider CLI is missing on this Station.'
              : code === 'repository_sign_in_required'
                ? 'Sign in to the provider on this Station.'
                : 'Station could not list repositories. Retry or use a Git URL.',
        },
        503,
      );
    }
  });
  app.use('/repository-acquisitions', async (c, next) => {
    if (!mayOperate(c.req.raw) || c.req.raw.signal.aborted) return denied(c);
    return next();
  });
  app.use('/repository-acquisitions/*', async (c, next) => {
    if (!mayOperate(c.req.raw) || c.req.raw.signal.aborted) return denied(c);
    return next();
  });
  app.get('/repository-acquisitions', async (c) => {
    const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
    try {
      const data = await service.findReusable(
        {
          sourceUrl: c.req.query('sourceUrl'),
          ...(c.req.query('sourceRef')
            ? { sourceRef: c.req.query('sourceRef') }
            : {}),
          ...(c.req.query('subdirectory')
            ? { subdirectory: c.req.query('subdirectory') }
            : {}),
        },
        () => {
          if (!current())
            throw new Error('Repository discovery authority ended.');
        },
      );
      if (!current()) return denied(c);
      return guardProjectResponse(c.json({ success: true, data }), async () =>
        current(),
      );
    } catch (error) {
      if (!current()) return denied(c);
      return failure(c, error);
    }
  });
  app.post('/repository-acquisitions/:id/reuse', async (c) => {
    const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
    try {
      const data = await service.reuse(param(c, 'id'), () => {
        if (!current()) throw new Error('Repository reuse authority ended.');
      });
      if (!current()) return denied(c);
      return guardProjectResponse(c.json({ success: true, data }), async () =>
        current(),
      );
    } catch (error) {
      if (!current()) return denied(c);
      return failure(c, error);
    }
  });
  app.post(
    '/repository-acquisitions',
    validate(repositoryAcquisitionRequestSchema),
    async (c) => {
      const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
      if (!current()) return denied(c);
      try {
        // The window may lose its response after asking Station to clone.
        // Keep checking operator authority while settling the saved operation.
        const data = await service.acquire(getBody(c), false, () => {
          if (!mayOperate(c.req.raw))
            throw new Error('Repository acquisition authority ended.');
        });
        if (!current()) return denied(c);
        return guardProjectResponse(c.json({ success: true, data }), async () =>
          current(),
        );
      } catch (error) {
        if (!current()) return denied(c);
        return failure(c, error);
      }
    },
  );
  app.get('/repository-acquisitions/:id', async (c) => {
    const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
    if (!current()) return denied(c);
    try {
      const data = service.get(param(c, 'id'));
      return data
        ? guardProjectResponse(
            c.json({ success: true, data }),
            async () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted,
          )
        : c.json(
            { success: false, error: 'Repository acquisition was not found.' },
            404,
          );
    } catch (error) {
      if (!mayOperate(c.req.raw) || c.req.raw.signal.aborted) return denied(c);
      return failure(c, error);
    }
  });
  app.post('/repository-acquisitions/:id/cancel', async (c) => {
    try {
      const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
      const data = await service.cancel(param(c, 'id'), () => {
        if (!current())
          throw new Error('Repository cancellation authority ended.');
      });
      if (!current()) return denied(c);
      return data
        ? guardProjectResponse(
            c.json({ success: true, data }),
            async () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted,
          )
        : c.json(
            { success: false, error: 'Repository acquisition was not found.' },
            404,
          );
    } catch (error) {
      if (!mayOperate(c.req.raw) || c.req.raw.signal.aborted) return denied(c);
      return failure(c, error);
    }
  });
  app.post('/repository-acquisitions/:id/retry', async (c) => {
    const current = () => mayOperate(c.req.raw) && !c.req.raw.signal.aborted;
    if (!current()) return denied(c);
    try {
      const saved = service.get(param(c, 'id'));
      if (!saved)
        return c.json(
          { success: false, error: 'Repository acquisition was not found.' },
          404,
        );
      const data = await service.acquire(saved.request, true, () => {
        if (!mayOperate(c.req.raw))
          throw new Error('Repository acquisition authority ended.');
      });
      if (!current()) return denied(c);
      return guardProjectResponse(c.json({ success: true, data }), async () =>
        current(),
      );
    } catch (error) {
      if (!mayOperate(c.req.raw) || c.req.raw.signal.aborted) return denied(c);
      return failure(c, error);
    }
  });
  return app;
}

function denied(c: Context) {
  return c.json(
    {
      success: false,
      // Clients tell this refusal from the runtime's own 403s (origin, device
      // scope, sign-in) by this code, not by status.
      code: 'repository_operator_required',
      error:
        "Repository acquisition uses this Station's Git credentials and requires its operator.",
    },
    403,
  );
}

function failure(c: Context, error: unknown) {
  if (error instanceof RepositoryAcquisitionConflict) {
    return c.json(
      {
        success: false,
        error:
          'This operation already names a different repository or ref. Inspect it before starting a new operation.',
      },
      409,
    );
  }
  if (error instanceof RepositoryAcquisitionInputError) {
    // The service's input messages are written for the person who typed the
    // source; `details` uses the validation-reasons shape clients already show.
    return c.json(
      {
        success: false,
        error: error.message,
        details: { formErrors: [error.message], fieldErrors: {} },
      },
      400,
    );
  }
  if (error instanceof z.ZodError) {
    return c.json(
      {
        success: false,
        error:
          'Repository source or request ID is invalid. Use an HTTPS or SSH URL without embedded credentials, or an absolute path to a local mirror.',
        details: error.flatten(),
      },
      400,
    );
  }
  return c.json(
    {
      success: false,
      error:
        'Repository acquisition could not be completed. Inspect the operation before retrying.',
    },
    503,
  );
}
