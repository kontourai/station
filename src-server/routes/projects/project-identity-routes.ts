import type {
  ProjectAttachResult,
  ProjectIdentityView,
} from '@kontourai/station-contracts/project-identity';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import {
  FileStorageConflictError,
  FileStorageNotFoundError,
  ProjectIdentityNotPreparedError,
  ProjectIdentityUnderivedError,
} from '../../domain/project-file-transactions.js';
import { ProjectIdentityValidationError } from '../../domain/project-identity-record.js';
import { InvalidPathSegmentError } from '../../knowledge-index/path-safety.js';
import { isOperatorInPersonNotAgent } from '../../security/coding-authority.js';
import type { ProjectIdentityService } from '../../services/projects/project-identity-service.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import { createLogger } from '../../utils/logger.js';
import { getBody, param, validate } from '../schemas/schemas.js';
import { refuseUngrantedWorkingDirectory } from '../working-directory-authority.js';

const logger = createLogger({ name: 'project-identity-routes' });
const attachSchema = z
  .object({
    name: z.string().trim().min(1),
    slug: z.string().trim().min(1),
    workingDirectory: z.string().optional(),
    identity: z.unknown(),
  })
  .strict();
const executionRootMutationSchema = z
  .object({
    expectedIdentity: z.record(z.string(), z.unknown()),
    expectedLocalProjectId: z.string().min(1),
    executionRoot: z
      .object({ repoId: z.string(), path: z.string() })
      .strict()
      .nullable(),
  })
  .strict();

/** Mounted under the existing Project read/write authorization boundary. */
export function createProjectIdentityRoutes(
  service: ProjectIdentityService | undefined,
  repositoryAttachment?: Omit<
    Parameters<ProjectIdentityService['attachRepository']>[2],
    'assertCurrent'
  > & { current: (request: Request) => boolean },
  mutationCurrent?: (request: Request, choosingDirectory: boolean) => boolean,
) {
  const app = new Hono();
  async function run(
    c: Context,
    action: (
      service: ProjectIdentityService,
    ) => Promise<ProjectIdentityView | ProjectAttachResult>,
  ): Promise<Response> {
    if (!service)
      return c.json(
        {
          success: false,
          error: 'Portable Project identity is unavailable on this server.',
        },
        501,
      );
    try {
      const data = await action(service);
      return c.json(
        { success: true, data },
        'outcome' in data && data.outcome === 'created' ? 201 : 200,
      );
    } catch (error) {
      if (error instanceof ProjectIdentityValidationError)
        return c.json(
          {
            success: false,
            error:
              'Project identity is invalid or uses unsupported resource fields.',
            code: error.code,
          },
          400,
        );
      if (error instanceof InvalidPathSegmentError)
        return c.json(
          {
            success: false,
            error: 'The local Project slug must be a single safe path segment.',
          },
          400,
        );
      if (error instanceof FileStorageConflictError)
        return c.json(
          {
            success: false,
            error:
              'Project state changed or conflicts with this attachment. Inspect the current Project before retrying.',
            code: error.code,
          },
          409,
        );
      // Subclass first: a VERIFIED not-prepared Project (found, no identity
      // record) carries the discriminated seam code, while a removed Project
      // falls through to the generic 404 below. Clients must only offer
      // prepare guidance on the discriminated code — never on a bare 404,
      // which also covers old servers without this endpoint and proxies.
      if (error instanceof ProjectIdentityNotPreparedError)
        return c.json(
          {
            success: false,
            error:
              'This Project has no prepared portable identity. Prepare it explicitly before placing it elsewhere.',
            code: error.code,
          },
          404,
        );
      if (error instanceof FileStorageNotFoundError)
        return c.json(
          {
            success: false,
            error: 'Project identity was not found.',
            code: error.code,
          },
          404,
        );
      if (error instanceof ProjectIdentityUnderivedError) {
        logger.warn('A Project could not be prepared', {
          reason: error.message,
        });
        return error.cause === 'no-origin'
          ? c.json(
              {
                success: false,
                error:
                  'This Project’s folder has several Git remotes and none is named origin. Name one of them origin, then try again.',
                code: 'project_origin_missing',
              },
              409,
            )
          : c.json(
              {
                success: false,
                error: 'Git didn’t answer for this Project’s folder.',
                code: 'project_folder_unreadable',
              },
              503,
            );
      }
      logger.error('Portable Project identity operation failed', { error });
      return c.json(
        {
          success: false,
          error: 'Project identity storage or verification is unavailable.',
        },
        503,
      );
    }
  }
  app.post(
    '/:slug/identity/repositories',
    validate(
      z
        .object({
          expectedIdentity: z.record(z.string(), z.unknown()),
          expectedLocalProjectId: z.string().min(1),
          acquisitionId: z.string().uuid(),
          useForCode: z.boolean(),
        })
        .strict(),
    ),
    async (c) => {
      if (!isOperatorInPersonNotAgent(c.req.raw))
        return c.json(
          {
            success: false,
            error:
              'Repository attachment requires the current Station operator.',
          },
          403,
        );
      if (!repositoryAttachment)
        return c.json(
          {
            success: false,
            error: 'Repository attachment is unavailable on this server.',
          },
          501,
        );
      const current = () =>
        isOperatorInPersonNotAgent(c.req.raw) &&
        repositoryAttachment?.current(c.req.raw) === true &&
        !c.req.raw.signal.aborted;
      if (!current())
        return c.json(
          {
            success: false,
            error:
              'Repository attachment requires the current Station operator.',
          },
          403,
        );
      const response = await run(c, (owner) =>
        owner.attachRepository(param(c, 'slug'), getBody(c), {
          acquisitions: repositoryAttachment!.acquisitions,
          bindings: repositoryAttachment!.bindings,
          assertCurrent: () => {
            if (!current())
              throw new Error('Repository attachment authority ended.');
          },
        }),
      );
      if (!current())
        return c.json(
          { success: false, error: 'Repository attachment authority ended.' },
          403,
        );
      return guardProjectResponse(response, async () => current());
    },
  );
  app.get('/:slug/identity', (c) =>
    run(c, (owner) => owner.read(param(c, 'slug'))),
  );
  app.post('/:slug/identity/prepare', (c) =>
    run(c, (owner) => owner.prepare(param(c, 'slug'))),
  );
  app.put(
    '/:slug/identity/execution-root',
    validate(executionRootMutationSchema),
    async (c): Promise<Response> => {
      const input: z.infer<typeof executionRootMutationSchema> = getBody(c);
      // Setting a path chooses a folder; clearing the root does not.
      const refused =
        input.executionRoot === null
          ? undefined
          : refuseUngrantedWorkingDirectory(c, 'saved');
      if (refused) return refused;
      const current = () => {
        if (
          c.req.raw.signal.aborted ||
          mutationCurrent?.(c.req.raw, input.executionRoot !== null) === false
        )
          throw new FileStorageConflictError(
            'Workspace selection authority ended.',
          );
      };
      const response = await run(c, async (owner) => {
        current();
        const result = await owner.updateExecutionRoot(
          param(c, 'slug'),
          input,
          current,
        );
        current();
        return result;
      });
      return guardProjectResponse(response, async () => {
        try {
          current();
          return true;
        } catch {
          return false;
        }
      });
    },
  );
  app.post('/attach', validate(attachSchema), (c) => {
    const input: z.infer<typeof attachSchema> = getBody(c);
    // Naming a checkout folder chooses one; omitting it takes the default.
    // Presence check only: the path itself is expanded where the service reads it.
    const refused =
      input.workingDirectory === undefined
        ? undefined
        : refuseUngrantedWorkingDirectory(c, 'saved');
    if (refused) return refused;
    return run(c, (owner) =>
      owner.attach({ ...input, identity: input.identity }),
    );
  });
  return app;
}
