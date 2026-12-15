import { boundedText, isRecord, onlyKeys } from './contract-validation.js';
import type {
  SharedAnswerReviewAppend,
  SharedAnswerReviewCreate,
  TaskReviewAnchor,
  TaskReviewReopenRequest,
  TaskReviewReplyRequest,
  TaskReviewResolveRequest,
} from './task-review.js';
import { TASK_REVIEW_LIMITS } from './task-review-limits.js';

/** Normalize before creating offsets, selecting block lines, or relocating. Quotes must already use LF. */
export function normalizeTaskReviewText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function safeInteger(value: unknown, min: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min
  );
}

function finiteNumber(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min;
}

/** Strict object parser; refuses extra keys, invalid geometry and max+1, without coercion. */
export function parseTaskReviewAnchor(value: unknown): TaskReviewAnchor | null {
  if (!isRecord(value)) return null;
  let anchor: TaskReviewAnchor;
  switch (value.kind) {
    case 'text-quote': {
      if (
        !onlyKeys(value, [
          'kind',
          'start',
          'end',
          'exact',
          'prefix',
          'suffix',
        ]) ||
        !safeInteger(value.start, 0) ||
        !safeInteger(value.end, 1) ||
        !boundedText(value.exact, TASK_REVIEW_LIMITS.quoteChars) ||
        value.end - value.start !== value.exact.length ||
        !boundedText(value.prefix, TASK_REVIEW_LIMITS.anchorJsonChars, 0) ||
        !boundedText(value.suffix, TASK_REVIEW_LIMITS.anchorJsonChars, 0) ||
        /\r/.test(value.exact + value.prefix + value.suffix)
      )
        return null;
      anchor = {
        kind: 'text-quote',
        start: value.start,
        end: value.end,
        exact: value.exact,
        prefix: value.prefix,
        suffix: value.suffix,
      };
      break;
    }
    case 'block': {
      if (
        !onlyKeys(value, ['kind', 'startLine', 'endLine']) ||
        !safeInteger(value.startLine, 1) ||
        !safeInteger(value.endLine, value.startLine)
      )
        return null;
      anchor = {
        kind: 'block',
        startLine: value.startLine,
        endLine: value.endLine,
      };
      break;
    }
    case 'region': {
      if (
        !onlyKeys(value, ['kind', 'x', 'y', 'w', 'h']) ||
        !finiteNumber(value.x, 0) ||
        !finiteNumber(value.y, 0) ||
        !finiteNumber(value.w, 0) ||
        value.w === 0 ||
        !finiteNumber(value.h, 0) ||
        value.h === 0 ||
        value.x + value.w > 1 ||
        value.y + value.h > 1
      )
        return null;
      anchor = {
        kind: 'region',
        x: value.x,
        y: value.y,
        w: value.w,
        h: value.h,
      };
      break;
    }
    case 'whole': {
      if (!onlyKeys(value, ['kind'])) return null;
      anchor = { kind: 'whole' };
      break;
    }
    default:
      return null;
  }
  return JSON.stringify(anchor).length <= TASK_REVIEW_LIMITS.anchorJsonChars
    ? anchor
    : null;
}

export function identity(value: unknown): value is string {
  return boundedText(value, TASK_REVIEW_LIMITS.artifactIdChars);
}

export function parseTaskReviewReplyRequest(
  value: unknown,
): TaskReviewReplyRequest | null {
  return isRecord(value) &&
    onlyKeys(value, ['body', 'operationId']) &&
    boundedText(value.body, TASK_REVIEW_LIMITS.bodyChars) &&
    identity(value.operationId)
    ? { body: value.body, operationId: value.operationId }
    : null;
}
export function parseTaskReviewResolveRequest(
  value: unknown,
): TaskReviewResolveRequest | null {
  if (
    !isRecord(value) ||
    !onlyKeys(value, ['reason', 'operationId']) ||
    !identity(value.operationId) ||
    (value.reason !== undefined &&
      !boundedText(value.reason, TASK_REVIEW_LIMITS.reasonChars))
  )
    return null;
  return {
    operationId: value.operationId,
    ...(value.reason !== undefined ? { reason: value.reason } : {}),
  };
}
export function parseTaskReviewReopenRequest(
  value: unknown,
): TaskReviewReopenRequest | null {
  return parseTaskReviewResolveRequest(value);
}
export function parseSharedAnswerReviewCreate(
  value: unknown,
): SharedAnswerReviewCreate | null {
  if (!isRecord(value) || !onlyKeys(value, ['anchor', 'body', 'operationId']))
    return null;
  const anchor = parseTaskReviewAnchor(value.anchor);
  const reply = parseTaskReviewReplyRequest({
    body: value.body,
    operationId: value.operationId,
  });
  return reply && (anchor?.kind === 'whole' || anchor?.kind === 'text-quote')
    ? { ...reply, anchor }
    : null;
}

export function parseSharedAnswerReviewAppend(
  value: unknown,
): SharedAnswerReviewAppend | null {
  if (!isRecord(value)) return null;
  const { kind, ...payload } = value;
  if (kind === 'reply') {
    const reply = parseTaskReviewReplyRequest(payload);
    return reply ? { kind, ...reply } : null;
  }
  if (kind === 'resolved') {
    const resolved = parseTaskReviewResolveRequest(payload);
    return resolved?.reason
      ? { kind, operationId: resolved.operationId, reason: resolved.reason }
      : null;
  }
  if (kind === 'reopened') {
    const reopened = parseTaskReviewReopenRequest(payload);
    return reopened ? { kind, ...reopened } : null;
  }
  return null;
}
