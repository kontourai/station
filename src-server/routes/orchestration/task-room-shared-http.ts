import {
  parseSharedAnswerReviewAppend,
  parseSharedAnswerReviewCreate,
} from '@kontourai/station-contracts/task-review';
import {
  isSharedAgentRequest,
  isSharedResultRef,
  isSharedWithdrawalCommand,
  type SharedResultRef,
} from '@kontourai/station-contracts/task-room-work';
import { type Context, Hono } from 'hono';
import { z } from 'zod/v3';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import type { TaskReviewModule } from '../../services/projects/task-review-module.js';
import type { createSharedTaskHost } from '../../services/projects/task-room-shared-host.js';

type Host = Pick<ReturnType<typeof createSharedTaskHost>, 'enabled' | 'open'>;
type Reader = NonNullable<ReturnType<Host['open']>>;

async function command(request: Request) {
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
    'application/json'
  )
    return;
  const value = await readBoundedRequestBody(request, 128 * 1024);
  if (value.status !== 'ok') return;
  return JSON.parse(value.body) as unknown;
}

const acceptance = z
  .object({
    expectedActorId: z.string().min(1).max(256),
    reference: z.custom<SharedResultRef>(isSharedResultRef),
  })
  .strict();

function selectedAnswer(c: Context, reader: Reader) {
  return reader
    .publications()
    ?.find(
      ({ reference: ref }) =>
        ref.sessionId === c.req.param('sessionId') &&
        ref.turnId === c.req.param('turnId') &&
        String(ref.sequence) === c.req.query('sequence') &&
        ref.proposalDigest === c.req.query('proposalDigest') &&
        ref.contentDigest === c.req.query('contentDigest'),
    )?.reference;
}

export function sharedTaskHttp(
  host: () => Host | undefined,
  review: {
    module: Pick<
      TaskReviewModule,
      'readSharedAnswer' | 'createSharedAnswer' | 'appendSharedAnswer'
    >;
    enabled(): boolean;
    generation(): number;
  },
) {
  const app = new Hono();
  async function handle(
    c: Context,
    run: (reader: Reader) => Promise<unknown> | unknown,
    result = false,
    previewCurrent: () => boolean = () => true,
  ) {
    c.header('Cache-Control', 'no-store');
    const unavailable = () =>
      c.json({ success: false, error: 'Shared request unavailable.' }, 404);
    try {
      const runtime = host();
      if (!runtime) return unavailable();
      if (!runtime.enabled())
        return c.json(
          {
            success: false,
            error:
              'Enable Shared Task agents in Settings → Advanced → Feature previews.',
            code: 'feature_preview_disabled',
            previewId: 'shared-task-agents',
            settingsPath:
              '/settings?view=feature-previews&highlight=feature-previews',
          },
          404,
        );
      const query = new URL(c.req.url).searchParams;
      const keys = result
        ? ['share', 'sequence', 'proposalDigest', 'contentDigest']
        : ['share'];
      const share = query.get('share');
      if (
        !share ||
        query.size !== keys.length ||
        keys.some((key) => !query.get(key))
      )
        return unavailable();
      const reader = runtime.open(
        c.req.raw,
        c.req.param('taskId') ?? '',
        share,
      );
      if (!reader) return unavailable();
      const data = await run(reader);
      if (data === undefined || !reader.current()) return unavailable();
      return await guardProjectResponse(
        c.json({ success: true, data }),
        async () => previewCurrent() && reader.current(),
      );
    } catch {
      // A failed delivery cannot attest that no request was accepted.
      return unavailable();
    }
  }
  app.get('/:taskId/room/agent-requests/shared-capabilities', (c) =>
    handle(c, (reader) => reader.capabilities()),
  );
  app.get('/:taskId/room/agent-requests/shared', (c) =>
    handle(c, (reader) => reader.list()),
  );
  app.post('/:taskId/room/agent-requests/shared', (c) =>
    handle(c, async (reader) => {
      const value = await command(c.req.raw);
      if (isSharedAgentRequest(value)) return reader.submit(value);
    }),
  );
  app.delete('/:taskId/room/agent-requests/shared/:operationId', (c) =>
    handle(c, async (reader) => {
      const value = await command(c.req.raw);
      if (isSharedWithdrawalCommand(value))
        return reader.withdraw(c.req.param('operationId'), value);
    }),
  );
  function reviewGuard() {
    const generation = review.generation();
    return () => review.generation() === generation && review.enabled();
  }
  app.get('/:taskId/room/agent-decisions/shared', (c) =>
    handle(c, (reader) => reader.decisions(), false, reviewGuard()),
  );
  app.post('/:taskId/room/agent-decisions/shared', (c) =>
    handle(
      c,
      async (reader) => {
        const parsed = acceptance.safeParse(await command(c.req.raw));
        if (parsed.success)
          return reader.acceptAnswer(
            parsed.data.expectedActorId,
            parsed.data.reference,
          );
      },
      false,
      reviewGuard(),
    ),
  );
  app.get('/:taskId/room/agent-results/shared', (c) =>
    handle(c, (reader) => reader.publications()),
  );
  app.get('/:taskId/room/agent-results/:sessionId/:turnId', (c) =>
    handle(
      c,
      (reader) => {
        const reference = selectedAnswer(c, reader);
        if (reference) return reader.result(reference);
      },
      true,
    ),
  );
  async function comments(c: Context) {
    c.header('Cache-Control', 'no-store');
    if (!review.enabled())
      return c.json(
        {
          success: false,
          code: 'feature_preview_disabled',
          previewId: 'task-review',
          error:
            'Enable Task review in Settings → Advanced → Feature previews.',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        },
        404,
      );
    const previewCurrent = reviewGuard();
    return handle(
      c,
      async (reader) => {
        if (
          c.req.header('X-Station-Review-Actor') !==
          encodeURIComponent(reader.actorId)
        )
          return;
        const reference = selectedAnswer(c, reader);
        if (!reference) return;
        const current = () => previewCurrent() && reader.current();
        const access = {
          reference,
          actorId: reader.actorId,
          shareId: reader.shareId,
          current,
          read: () => reader.result(reference),
        };
        if (c.req.method === 'GET') {
          const threads = reader.reviewedThreads(
            reference,
            await review.module.readSharedAnswer(access),
          );
          return threads && current() ? { reference, threads } : undefined;
        }
        if (c.req.method !== 'POST') return;
        const value = await command(c.req.raw);
        const id = c.req.param('threadId');
        if (id !== undefined) {
          const event = parseSharedAnswerReviewAppend(value);
          if (!event) return;
          const thread = await review.module.appendSharedAnswer(
            access,
            id,
            event,
          );
          return current() ? { reference, thread } : undefined;
        }
        const input = parseSharedAnswerReviewCreate(value);
        if (!input) return;
        const thread = await review.module.createSharedAnswer(access, input);
        return current() ? { reference, thread } : undefined;
      },
      true,
      previewCurrent,
    );
  }
  app.get('/:taskId/room/agent-results/:sessionId/:turnId/review', comments);
  app.post('/:taskId/room/agent-results/:sessionId/:turnId/review', comments);
  app.post(
    '/:taskId/room/agent-results/:sessionId/:turnId/review/:threadId',
    comments,
  );
  return app;
}
