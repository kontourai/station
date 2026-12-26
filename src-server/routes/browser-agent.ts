/**
 * The browser tools' REST side (#90 #122/#123), mounted at
 * `/api/browser-agent` on personal hosts only (the same gate as
 * `/api/browser`).
 *
 * Only Station's own station-control tool code calls this. A request the
 * runtime boundary did not accept as Station's internal principal gets a
 * 404: a paired device or operator credential learns nothing here. Every
 * request re-derives the VERIFIED caller from the credential the tool
 * forwarded (`resolveStationControlCallerForRequest`), then runs the full
 * authority chain (`authorizeBrowserAgentCaller`: bound credential, recorded
 * owner, recorded Project, and D5 standing in that Project). A
 * `browserSessionId` in the body is only a selector (`BrowserAutomation`).
 *
 * Answers are always a typed `{ ok, ... }` envelope the tool hands to the
 * model, refusals included.
 */
import { randomUUID } from 'node:crypto';
import { parseTaskReviewCreateCaptureRequest } from '@kontourai/station-contracts/task-review';
import { Hono } from 'hono';
import { readBoundedRequestBody } from '../security/bounded-request-body.js';
import {
  authorizeBrowserAgentCaller,
  type BrowserPrincipalAuthorizer,
  browserAgentMayUse,
} from '../services/browser/browser-agent-authority.js';
import {
  type BrowserActionTarget,
  type BrowserAutomation,
  capUrl,
} from '../services/browser/browser-automation.js';
import type { BrowserViewport } from '../services/browser/browser-host.js';
import type { BrowserProjectSettingsStore } from '../services/browser/browser-project-settings.js';
import type { BrowserSessionRecord } from '../services/browser/browser-session-registry.js';
import type { ProjectTaskRoomRuntime } from '../services/orchestration/project-task-room-runtime.js';
import {
  browserOperationReadsPage,
  markNativeWebRead,
} from '../services/plugins/native-web-read-marks.js';
import {
  type TaskBrowserCapture,
  TaskBrowserCaptureError,
  type TaskCaptureBrowserRegistry,
} from '../services/projects/task-browser-capture.js';
import type { TaskBrowserRecording } from '../services/projects/task-browser-recording.js';
import { TaskBrowserRecordingError } from '../services/projects/task-recording-errors.js';
import {
  BROWSER_RECORD_MAX_DURATION_MS,
  BROWSER_RECORD_MAX_ENCODED_BYTES,
} from '../tools/station-browser-policy.js';
import type { StationControlCaller } from '../tools/station-control-shared.js';

const MAX_BODY_BYTES = 40 * 1024;

export interface BrowserAgentRoutesDeps {
  /** True only for Station's own internal principal. */
  isInternalRequest(request: Request): boolean;
  /** The verified station-control caller the request's credential names. */
  resolveCaller(request: Request): StationControlCaller | null;
  authorizePrincipal: BrowserPrincipalAuthorizer;
  automation: Pick<
    BrowserAutomation,
    | 'status'
    | 'open'
    | 'close'
    | 'navigate'
    | 'resize'
    | 'snapshot'
    | 'network'
    | 'hover'
    | 'drag'
    | 'selectOption'
    | 'colorScheme'
    | 'click'
    | 'type'
    | 'press'
    | 'scroll'
    | 'waitFor'
    | 'evaluate'
  >;
  taskCapture?: {
    logger: { warn(message: string, meta?: Record<string, unknown>): void };
    localProjectIdFor(identity: string): string | undefined;
    registry: TaskCaptureBrowserRegistry;
    captures: TaskBrowserCapture;
    recordings?: TaskBrowserRecording;
    runtime: Pick<ProjectTaskRoomRuntime, 'sessionTaskReviewAccess'>;
  };
  settings: Pick<BrowserProjectSettingsStore, 'evaluateAllowed'>;
  /** Whether a Chromium is set up (found on the system or downloaded). */
  browserReady(): boolean;
  /** The current slug of a Project, by canonical id. */
  projectSlug(projectId: string): string | undefined;
  surfaceIdFor(browserSessionId: string): string | undefined;
  /**
   * #4828: records that the caller's conversation read a page; marks the
   * shared untrusted-content ledger by default.
   */
  markPageRead?(conversationIds: readonly (string | undefined)[]): void;
}

type Body = Record<string, unknown>;

const invalid = (message: string) => ({
  ok: false,
  code: 'invalid-request',
  message,
});

function sessionView(
  session: BrowserSessionRecord,
  surfaceIdFor: (id: string) => string | undefined,
) {
  const surfaceId =
    session.state === 'live'
      ? surfaceIdFor(session.browserSessionId)
      : undefined;
  return {
    browserSessionId: session.browserSessionId,
    hostId: session.hostId,
    ...(session.threadId ? { threadId: session.threadId } : {}),
    state: session.state,
    url: capUrl(session.url),
    viewport: session.viewport,
    generation: session.generation,
    ...(surfaceId ? { surfaceId } : {}),
  };
}

function targetFrom(value: unknown): BrowserActionTarget | undefined {
  return typeof value === 'object' && value !== null
    ? (value as BrowserActionTarget)
    : undefined;
}

export function createBrowserAgentRoutes(deps: BrowserAgentRoutesDeps) {
  const app = new Hono();

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!deps.isInternalRequest(c.req.raw))
      return c.json({ error: { code: 'not_found' } }, 404);
    await next();
  });

  // A failure nothing mapped still answers in the envelope the tool reads.
  app.onError((_error, c) =>
    c.json({
      ok: false,
      code: 'browser-error',
      message: 'The browser tool failed unexpectedly.',
    }),
  );

  app.post('/:operation', async (c) => {
    const read = await readBoundedRequestBody(c.req.raw, MAX_BODY_BYTES);
    let body: Body;
    try {
      const parsed: unknown =
        read.status === 'ok'
          ? JSON.parse(read.body === '' ? '{}' : read.body)
          : undefined;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return c.json(invalid('The request body is not a JSON object.'));
      body = parsed as Body;
    } catch {
      return c.json(invalid('The request body is not JSON.'));
    }

    const caller = deps.resolveCaller(c.req.raw);
    const isCurrent = () => {
      const next = deps.resolveCaller(c.req.raw);
      return (
        !!caller &&
        !!next &&
        caller.sessionId === next.sessionId &&
        caller.assurance === next.assurance &&
        caller.principal?.id === next.principal?.id &&
        caller.principal?.source === next.principal?.source &&
        caller.principal?.elevationEligible ===
          next.principal?.elevationEligible &&
        caller.localProjectId === next.localProjectId &&
        caller.projectIdSource === next.projectIdSource &&
        caller.conversationId === next.conversationId
      );
    };
    const decided = await authorizeBrowserAgentCaller(
      caller,
      deps.authorizePrincipal,
      isCurrent,
    );
    if (!decided.ok) return c.json({ ok: false, ...decided.refusal });
    const authority = decided.authority;
    // #4828: what a page returns, and what driving it shows, is written by
    // others. An authorized call that reads or drives a page marks the
    // caller's conversation before it runs, so a failed read still counts.
    if (browserOperationReadsPage(c.req.param('operation')))
      (deps.markPageRead ?? markNativeWebRead)([
        caller?.conversationId,
        caller?.sessionId,
      ]);
    const automation = deps.automation;
    const id = body.browserSessionId;

    switch (c.req.param('operation')) {
      case 'status': {
        if (body.limit !== undefined && typeof body.limit !== 'number')
          return c.json(invalid('limit must be a number.'));
        if (body.cursor !== undefined && typeof body.cursor !== 'string')
          return c.json(invalid('cursor must be a string.'));
        const page = await automation.status(authority, {
          ...(body.limit !== undefined ? { limit: body.limit as number } : {}),
          ...(body.cursor !== undefined
            ? { cursor: body.cursor as string }
            : {}),
        });
        if (!page.ok) return c.json(page);
        return c.json({
          ok: true,
          browser: deps.browserReady() ? 'ready' : 'not-ready',
          evaluateAllowed: deps.settings.evaluateAllowed(authority.projectId),
          sessions: page.sessions,
          nextCursor: page.nextCursor,
        });
      }
      case 'open': {
        if (!deps.browserReady())
          return c.json({
            ok: false,
            code: 'browser-unavailable',
            message:
              'No browser is set up on this Station yet. The Station operator can set one up from the Browser pane; ask them.',
          });
        if (body.url !== undefined && typeof body.url !== 'string')
          return c.json(invalid('url must be a string.'));
        const result = await automation.open(authority, {
          ...(typeof body.url === 'string' ? { url: body.url } : {}),
          ...(typeof id === 'string' ? { browserSessionId: id } : {}),
          ...(body.viewport !== undefined
            ? { viewport: body.viewport as BrowserViewport }
            : {}),
          projectSlug:
            deps.projectSlug(authority.projectId) ?? authority.projectId,
        });
        if (!result.ok) return c.json(result);
        return c.json({
          ok: true,
          reused: result.reused,
          // `visible` is accepted but not yet acted on: nothing here can
          // bring a pane forward (the float-over-chat lane owns that). Every
          // session is listed in the Browser pane with its history (D6)
          // either way, so no answer here claims it was shown.
          session: sessionView(result.session, deps.surfaceIdFor),
        });
      }
      case 'close': {
        const result = await automation.close(authority, id);
        if (!result.ok) return c.json(result);
        return c.json({
          ok: true,
          session: sessionView(result.session, deps.surfaceIdFor),
        });
      }
      case 'navigate': {
        const hasUrl = typeof body.url === 'string';
        const action = body.action;
        if (
          hasUrl === (action !== undefined) ||
          (action !== undefined &&
            action !== 'back' &&
            action !== 'forward' &&
            action !== 'reload')
        )
          return c.json(
            invalid('Give either url or action (back, forward or reload).'),
          );
        return c.json(
          await automation.navigate(
            authority,
            id,
            hasUrl
              ? { url: body.url as string }
              : { action: action as 'back' | 'forward' | 'reload' },
          ),
        );
      }
      case 'resize':
        return c.json(
          await automation.resize(
            authority,
            id,
            body.fit === true ? 'fit' : (body.viewport as BrowserViewport),
          ),
        );
      case 'capture-to-task': {
        if (
          Object.keys(body).some(
            (key) => key !== 'browserSessionId' && key !== 'label',
          ) ||
          (id !== undefined && (typeof id !== 'string' || id.length > 80))
        )
          return c.json(invalid('Give only browserSessionId and label.'));
        const input = parseTaskReviewCreateCaptureRequest({
          sourceKind: 'browser',
          sourceSessionId: id ?? 'selected',
          label: body.label,
          operationId: randomUUID(),
        });
        if (!input)
          return c.json(invalid('Invalid capture label or browser session.'));
        const capture = deps.taskCapture;
        if (!capture)
          return c.json({
            ok: false,
            code: 'capture-unavailable',
            message: 'Task captures are unavailable.',
          });
        const access = await capture.runtime.sessionTaskReviewAccess(
          authority.sessionId,
        );
        if (
          access.kind !== 'granted' ||
          capture.localProjectIdFor(access.write.projectId) !==
            authority.projectId
        )
          return c.json({
            ok: false,
            code: 'no_task_binding',
            message: 'This Session has no current Task binding.',
          });
        try {
          const result = await capture.captures.capture(
            access,
            {
              ...input,
              sourceSessionId: typeof id === 'string' ? id : undefined,
            },
            capture.registry,
            (session) => browserAgentMayUse(authority, session),
          );
          return c.json({
            ok: true,
            captureId: result.capture.captureId,
            commit: result.capture.commit,
            digest: result.capture.digest,
            screenshot: result.screenshot,
          });
        } catch (error) {
          if (error instanceof TaskBrowserCaptureError) {
            if (error.cause !== undefined)
              capture.logger.warn('task review agent capture failed', {
                taskId: access.write.taskId,
                errorName:
                  error.cause instanceof Error
                    ? error.cause.name
                    : typeof error.cause,
              });
            return c.json({
              ok: false,
              code: error.code,
              message: error.response.error,
            });
          }
          throw error;
        }
      }
      case 'record-to-task': {
        if (
          Object.keys(body).some(
            (key) =>
              !['browserSessionId', 'label', 'durationMs', 'maxBytes'].includes(
                key,
              ),
          ) ||
          (id !== undefined &&
            (typeof id !== 'string' || id.length === 0 || id.length > 80)) ||
          !Number.isSafeInteger(body.durationMs) ||
          (body.durationMs as number) < 1 ||
          (body.durationMs as number) > BROWSER_RECORD_MAX_DURATION_MS ||
          (body.maxBytes !== undefined &&
            (!Number.isSafeInteger(body.maxBytes) ||
              (body.maxBytes as number) < 1 ||
              (body.maxBytes as number) > BROWSER_RECORD_MAX_ENCODED_BYTES))
        )
          return c.json(
            invalid('Recording duration or byte limit is out of bounds.'),
          );
        const parsed = parseTaskReviewCreateCaptureRequest({
          sourceKind: 'browser',
          sourceSessionId: id ?? 'selected',
          label: body.label,
          operationId: randomUUID(),
        });
        if (!parsed)
          return c.json(invalid('Invalid recording label or browser session.'));
        const capture = deps.taskCapture;
        if (!capture?.recordings)
          return c.json({
            ok: false,
            code: 'recording-unavailable',
            message: 'Task recordings are unavailable.',
          });
        const access = await capture.runtime.sessionTaskReviewAccess(
          authority.sessionId,
        );
        if (
          access.kind !== 'granted' ||
          capture.localProjectIdFor(access.write.projectId) !==
            authority.projectId
        )
          return c.json({
            ok: false,
            code: 'no_task_binding',
            message: 'This Session has no current Task binding.',
          });
        try {
          const manifest = await capture.recordings.record(access, authority, {
            signal: c.req.raw.signal,
            ...(typeof id === 'string' ? { browserSessionId: id } : {}),
            ...(parsed.label !== undefined ? { label: parsed.label } : {}),
            durationMs: body.durationMs as number,
            ...(body.maxBytes !== undefined
              ? { maxBytes: body.maxBytes as number }
              : {}),
            authorize: async () => {
              const again = await authorizeBrowserAgentCaller(
                deps.resolveCaller(c.req.raw),
                deps.authorizePrincipal,
              );
              return (
                again.ok &&
                again.authority.sessionId === authority.sessionId &&
                again.authority.projectId === authority.projectId &&
                again.authority.principalId === authority.principalId &&
                again.authority.profileKey === authority.profileKey
              );
            },
          });
          return c.json({
            ok: true,
            walkthroughId: manifest.id,
            commit: manifest.source.commit,
            recording: manifest.source.recording,
          });
        } catch (error) {
          if (
            error instanceof TaskBrowserRecordingError ||
            error instanceof TaskBrowserCaptureError
          ) {
            if (
              error instanceof TaskBrowserCaptureError &&
              error.cause !== undefined
            )
              capture.logger.warn('task review agent recording failed', {
                taskId: access.write.taskId,
                errorName:
                  error.cause instanceof Error
                    ? error.cause.name
                    : typeof error.cause,
              });
            return c.json({
              ok: false,
              code: error.code,
              message: error.response.error,
            });
          }
          capture.logger.warn('task review agent recording failed', {
            taskId: access.write.taskId,
            errorName: error instanceof Error ? error.name : typeof error,
          });
          return c.json({
            ok: false,
            code: 'recording-unavailable',
            message: 'The Browser recording is unavailable.',
          });
        }
      }
      case 'network':
        if (
          (body.after !== undefined &&
            (typeof body.after !== 'number' ||
              !Number.isSafeInteger(body.after) ||
              body.after < 0)) ||
          (body.limit !== undefined &&
            (typeof body.limit !== 'number' ||
              !Number.isSafeInteger(body.limit) ||
              body.limit < 1 ||
              body.limit > 100))
        )
          return c.json(invalid('Invalid network page bounds.'));
        return c.json(
          await automation.network(
            authority,
            id,
            body.after as number | undefined,
            body.limit as number | undefined,
          ),
        );
      case 'snapshot':
        return c.json(
          await automation.snapshot(authority, id, {
            screenshot: body.screenshot === true,
          }),
        );
      case 'click': {
        const target = targetFrom(body.target);
        if (!target) return c.json(invalid('Give a target.'));
        return c.json(
          await automation.click(authority, id, target, {
            ...(body.button !== undefined
              ? { button: body.button as 'left' }
              : {}),
            ...(body.clickCount !== undefined
              ? { clickCount: body.clickCount as number }
              : {}),
          }),
        );
      }
      case 'hover': {
        const target = targetFrom(body.target);
        if (!target) return c.json(invalid('Give a target.'));
        return c.json(await automation.hover(authority, id, target));
      }
      case 'drag': {
        const source = targetFrom(body.source);
        const target = targetFrom(body.target);
        if (!source || !target)
          return c.json(invalid('Give source and target.'));
        return c.json(await automation.drag(authority, id, source, target));
      }
      case 'select': {
        const target = targetFrom(body.target);
        if (!target || 'x' in target)
          return c.json(invalid('Give an element ref or locator.'));
        return c.json(
          await automation.selectOption(authority, id, target, {
            ...(body.value !== undefined
              ? { value: body.value as string }
              : {}),
            ...(body.label !== undefined
              ? { label: body.label as string }
              : {}),
          }),
        );
      }
      case 'color-scheme':
        return c.json(await automation.colorScheme(authority, id, body.scheme));
      case 'type':
        return c.json(
          await automation.type(authority, id, {
            text: body.text as string,
            ...(targetFrom(body.target)
              ? {
                  target: targetFrom(body.target) as
                    | { ref: string }
                    | { locator: string },
                }
              : {}),
            clear: body.clear === true,
            submit: body.submit === true,
          }),
        );
      case 'press':
        return c.json(
          await automation.press(authority, id, body.key as string),
        );
      case 'scroll':
        return c.json(
          await automation.scroll(authority, id, {
            ...(targetFrom(body.target)
              ? { target: targetFrom(body.target) }
              : {}),
            ...(typeof body.deltaX === 'number' ? { deltaX: body.deltaX } : {}),
            ...(typeof body.deltaY === 'number' ? { deltaY: body.deltaY } : {}),
          }),
        );
      case 'wait-for':
        return c.json(
          await automation.waitFor(authority, id, {
            ...(body.text !== undefined ? { text: body.text as string } : {}),
            ...(body.locator !== undefined
              ? { locator: body.locator as string }
              : {}),
            ...(body.url !== undefined ? { url: body.url as string } : {}),
            ...(typeof body.timeoutMs === 'number'
              ? { timeoutMs: body.timeoutMs }
              : {}),
          }),
        );
      case 'evaluate':
        return c.json(
          await automation.evaluate(authority, id, {
            expression: body.expression as string,
            ...(typeof body.timeoutMs === 'number'
              ? { timeoutMs: body.timeoutMs }
              : {}),
          }),
        );
      default:
        return c.json(invalid('Unknown browser operation.'));
    }
  });

  return app;
}
