/**
 * The REST side of `declare_pull_request` (#3161) and `declare_file`, mounted
 * under `/api/orchestration`. A leaf each: the tools never reach the commands
 * route, whose body decides what a request does.
 *
 * Only Station's own station-control tool code calls it. A request the
 * runtime boundary did not accept as Station's internal principal gets a 404.
 * The session is the VERIFIED caller's own, as the central authority guard
 * bound it to the request, and the turn is whichever turn that session is
 * running: the body names neither. What a body names is the pull request, in
 * exactly the shape the conversation link routes accept, parsed by the same
 * schema and checked by the same store rule; or a file in the session's folder.
 *
 * Answers `{ status }`, one of `declared`, `already-declared` or
 * `no-active-turn`. A declaration is only a candidate: it lands when the turn
 * completes, and a person keeps it onto a Task.
 */
import type { PullRequestLinkIdentity } from '@kontourai/station-contracts/conversation-pull-request-links';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import type { StationControlDispatchScope } from '../../runtime/mcp/station-control-dispatch-scope.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { stationControlRequestAuthority } from '../../security/station-control-request-authority.js';
import {
  type StationControlDeclarationOutcome,
  StationControlDeclarationUnavailableError,
  type StationControlDeclarationUnavailableReason,
  type StationControlPullRequestIdentity,
} from '../../services/orchestration/station-control-declarations.js';
import { assertPullRequestLinkIdentity } from '../../services/pull-requests/conversation-pull-request-link-store.js';
import {
  stationControlRefusal,
  stationControlRefusalBody,
} from '../../tools/station-control-policy.js';
import { pullRequestLinkIdentitySchema } from '../pull-requests/conversation-pull-request-links.js';
import { refuseOutOfScopeDispatch } from './dispatch-scope.js';

const MAX_BODY_BYTES = 4 * 1024;
const UNAVAILABLE_COPY: Record<
  StationControlDeclarationUnavailableReason,
  string
> = {
  unconfigured: 'Pull request declarations are unavailable on this Station.',
  'too-many-declarations':
    'This session has too many declared outputs to compare against.',
  'no-workspace': 'This session has no folder to read from.',
  'unreadable-identity':
    'The pull request could not be read at that exact identity in this session workspace.',
  'turn-closed': 'This turn can no longer declare an output.',
  'not-admitted': 'This could not be declared.',
  'outside-folder':
    "The file is outside this session's folder. Save it there and name it by its path in that folder.",
  'not-a-file':
    "There is no regular file at this path in this session's folder. A link isn't one: name the file itself.",
  'too-large': 'The file is larger than 5 MB.',
  changed:
    'The file changed while Station read it. Declare it once it is finished.',
};
const NO_STORE = { 'Cache-Control': 'no-store' };

/** The link identity plus the one optional word a person reads beside it. */
const declarePullRequestSchema = pullRequestLinkIdentitySchema
  .extend({ label: z.string().min(1).max(240).optional() })
  .strict();

const declareFileSchema = z
  .object({
    path: z.string().min(1).max(4096),
    mediaType: z.string().min(1).max(160).optional(),
    label: z.string().min(1).max(240).optional(),
  })
  .strict();

interface DeclareRoutesDeps {
  /** True only for Station's own internal principal. */
  isInternalRequest(request: Request): boolean;
  /** The scope rule's records; absent refuses every caller it constrains. */
  scope: StationControlDispatchScope | undefined;
  declare(input: {
    sessionId: string;
    pullRequest: StationControlPullRequestIdentity;
    label?: string;
  }): Promise<StationControlDeclarationOutcome>;
  declareFile(
    input: z.infer<typeof declareFileSchema> & { sessionId: string },
  ): Promise<StationControlDeclarationOutcome>;
}

type ParsedDeclaration =
  | { identity: PullRequestLinkIdentity; label?: string }
  | { error: string };

async function readBody(request: Request): Promise<unknown> {
  const read = await readBoundedRequestBody(request, MAX_BODY_BYTES);
  try {
    return read.status === 'ok' ? JSON.parse(read.body) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The body, as the link routes would read it: the link identity schema, the
 * host lowercased, then the link store's own identity rule.
 */
async function readDeclaration(request: Request): Promise<ParsedDeclaration> {
  const parsed = declarePullRequestSchema.safeParse(await readBody(request));
  if (!parsed.success)
    return {
      error:
        'declare_pull_request needs provider, host, repository {owner, name} and ref (a positive integer string), and optionally a label.',
    };
  const { label, ...named } = parsed.data;
  // The link route lowercases the host before it compares or stores it.
  const identity: PullRequestLinkIdentity = {
    ...named,
    host: named.host.toLowerCase(),
  };
  try {
    assertPullRequestLinkIdentity(identity);
  } catch {
    return { error: 'The pull request identity is invalid.' };
  }
  return { identity, ...(label === undefined ? {} : { label }) };
}

export function createDeclareRoutes(deps: DeclareRoutesDeps) {
  const app = new Hono();
  const refuse = (c: Context, error: string, status: 400 | 409) =>
    c.json({ success: false, error }, status, NO_STORE);

  /** The verified caller's own session, or the answer that refuses the call. */
  const callingSession = (c: Context): string | Response => {
    if (!deps.isInternalRequest(c.req.raw))
      return c.json({ error: { code: 'not_found' } }, 404, NO_STORE);
    const authority = stationControlRequestAuthority(c.req.raw);
    if (authority?.kind !== 'caller')
      return c.json(
        stationControlRefusalBody(
          stationControlRefusal('station_control_caller_required'),
        ),
        403,
        NO_STORE,
      );
    const { sessionId } = authority.caller;
    // The declaration changes only the caller's own session, but it still
    // answers the one scope rule every session-aimed call answers: a caller
    // that is not bound never reaches a session that runs `host`, nor one
    // whose Project Station cannot confirm.
    return (
      refuseOutOfScopeDispatch(c, deps.scope, () => ({
        kind: 'thread',
        threadId: sessionId,
        remote: false,
      })) ?? sessionId
    );
  };

  const answer = async (
    c: Context,
    declared: Promise<StationControlDeclarationOutcome>,
  ) => {
    try {
      return c.json({ status: await declared }, 200, NO_STORE);
    } catch (error) {
      if (error instanceof StationControlDeclarationUnavailableError)
        return refuse(c, UNAVAILABLE_COPY[error.reason], 409);
      throw error;
    }
  };

  app.post('/station-control/declare-pull-request', async (c) => {
    const sessionId = callingSession(c);
    if (typeof sessionId !== 'string') return sessionId;
    const declaration = await readDeclaration(c.req.raw);
    if ('error' in declaration) return refuse(c, declaration.error, 400);
    const { identity, label } = declaration;
    return answer(
      c,
      deps.declare({
        sessionId,
        pullRequest: {
          provider: identity.provider,
          host: identity.host,
          owner: identity.repository.owner,
          repository: identity.repository.name,
          ref: identity.ref,
        },
        ...(label === undefined ? {} : { label }),
      }),
    );
  });

  app.post('/station-control/declare-file', async (c) => {
    const sessionId = callingSession(c);
    if (typeof sessionId !== 'string') return sessionId;
    const parsed = declareFileSchema.safeParse(await readBody(c.req.raw));
    if (!parsed.success)
      return refuse(
        c,
        'declare_file needs the path of one file, and optionally a mediaType and a label.',
        400,
      );
    return answer(c, deps.declareFile({ ...parsed.data, sessionId }));
  });

  return app;
}
