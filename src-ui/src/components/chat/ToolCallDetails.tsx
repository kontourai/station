import { parseMcpToolRef } from '@kontourai/station-contracts/layout';
import type { StationControlRefusalView } from '@kontourai/station-contracts/station-control-refusal';
import {
  hasHiddenCharacters,
  revealHiddenCharacters,
} from '@kontourai/station-shared/display-reveal';
import { useMemo, useState } from 'react';
import { formatBytes } from '../../utils/formatBytes';
import {
  boundedToolResultText,
  fullToolResultText,
} from './bounded-tool-result';
import type { ToolCallData } from './ToolCallDisplay';
import { TOOL_CALL_OUTCOME_WORDS } from './tool-call-labels';

import './ToolCallDetails.css';

/**
 * A tool row's expanded details: the arguments as written, the response or
 * error, the truthful terminal status and the call's identity.
 */
export function ToolCallDetails({
  id,
  server,
  toolName,
  originalName,
  args,
  result,
  error,
  refusal,
  failed,
  cancelled,
  unresolved,
  approvalStatus,
  lastProgress,
}: {
  id: string;
  server?: string;
  toolName: string;
  originalName?: string;
  args: any;
  result?: any;
  error?: string;
  refusal?: StationControlRefusalView;
  /** The call reached a failure terminal (`state: 'error'`), which an engine
   * can report with its output and no separate error text. */
  failed?: boolean;
  cancelled?: boolean;
  /** station#1558 — the session ended with this call still open. */
  unresolved?: boolean;
  approvalStatus?: ToolCallData['approvalStatus'];
  /** The final tool.progress message of a settled call — historical record,
   * shown here rather than as a collapsed line that would read as live. */
  lastProgress?: string;
}) {
  const mcpRef = parseMcpToolRef(
    toolName.replace(/^mcp__([^/]+?)__(?=[^/]+$)/, '$1/'),
  );
  const detailServer = server || mcpRef?.serverId;
  const detailTool =
    mcpRef && mcpRef.serverId === detailServer ? mcpRef.toolName : toolName;
  const [showFullResult, setShowFullResult] = useState(false);
  // A shell-style `command` argument renders as its own readable, wrapped
  // monospace block instead of going through the generic JSON dump — inside
  // `JSON.stringify`, a command containing quotes (`git commit -m "fix"`)
  // becomes an unreadable escaped string (`"git commit -m \"fix\""`). The
  // raw string, printed as-is, keeps its quotes literal.
  const isArgsObject = args && typeof args === 'object';
  const commandValue =
    isArgsObject && typeof args.command === 'string' ? args.command : undefined;
  // The same holds for any multi-line text argument (a file body, a patch,
  // a loaded spilled value): inside JSON its line breaks read as `\n`. Each
  // shows as its own block under its own name; the rest stays JSON.
  const textArgs: Array<[string, string]> =
    isArgsObject && !Array.isArray(args)
      ? Object.entries(args).filter(
          (entry): entry is [string, string] =>
            entry[0] !== 'command' &&
            typeof entry[1] === 'string' &&
            entry[1].includes('\n'),
        )
      : [];
  const blockKeys = new Set(textArgs.map(([key]) => key));
  if (commandValue !== undefined) blockKeys.add('command');
  const remainingArgs =
    blockKeys.size === 0 || !isArgsObject
      ? args
      : Object.fromEntries(
          Object.entries(args).filter(([key]) => !blockKeys.has(key)),
        );
  const hasRemainingArgs =
    remainingArgs && typeof remainingArgs === 'object'
      ? Object.keys(remainingArgs).length > 0
      : Boolean(remainingArgs);
  // archive#3507: `remainingArgs` can already be a string, the
  // same way `result` below can — `ToolStartedEvent.arguments` is `unknown`,
  // `runtime-event-projection.ts` passes it through unchanged (`args:
  // ev.arguments`), and an ACP-connected engine's `resolveToolArguments` can
  // hand back a raw, unstringified string (`stringifyRawValue`'s own
  // docblock: "Strings pass through."). `isArgsObject` is false for a
  // string, so it reaches here as `remainingArgs` untouched — the same
  // double-encode the `command` special case above this function exists to
  // avoid, just on the generic path that special case doesn't cover.
  // `buildToolInputDisplay` (`event-entry/utils.ts`) already guards this
  // exact shape for the monitoring surface's args display.
  const argsJson = useMemo(
    () =>
      typeof remainingArgs === 'string'
        ? remainingArgs
        : JSON.stringify(remainingArgs, null, 2),
    [remainingArgs],
  );
  // Restored results are already strings while the live path can carry raw
  // objects (archive#3507). The bounded collector preserves that distinction
  // without eagerly allocating a complete JSON rendering for the live shape.
  const boundedResult = useMemo(() => boundedToolResultText(result), [result]);
  const fullResult = useMemo(
    () => (showFullResult ? fullToolResultText(result) : undefined),
    [result, showFullResult],
  );

  // The truthful terminal status — claimed only when a terminal outcome was
  // actually observed (a result or an error); an unresolved call gets no
  // status line rather than an invented one.
  const status =
    error || failed
      ? TOOL_CALL_OUTCOME_WORDS.failed
      : cancelled
        ? approvalStatus === 'expired'
          ? TOOL_CALL_OUTCOME_WORDS.expired
          : TOOL_CALL_OUTCOME_WORDS.cancelled
        : // station#1558: checked BEFORE the `result` arm — the unresolved
          // row's `result` is the sentence explaining that there is no
          // result, and reading it as one would print "Success".
          unresolved
          ? TOOL_CALL_OUTCOME_WORDS.noResult
          : result !== undefined
            ? TOOL_CALL_OUTCOME_WORDS.success
            : null;

  const showArgs = blockKeys.size === 0 || hasRemainingArgs;
  // #3382: the raw views are what an approval is decided from, so a bidi
  // override or zero-width character in them is shown, never applied.
  const hiddenWarning =
    commandValue !== undefined && hasHiddenCharacters(commandValue)
      ? 'This command contains hidden characters, shown below as «U+…».'
      : textArgs.some(
            ([key, text]) =>
              hasHiddenCharacters(key) || hasHiddenCharacters(text),
          ) ||
          (showArgs &&
            typeof argsJson === 'string' &&
            hasHiddenCharacters(argsJson))
        ? 'These arguments contain hidden characters, shown below as «U+…».'
        : undefined;

  // A station-control refusal's sentence is written for a person, so that
  // is what the row shows first.
  const rawOutcome = (
    <>
      {result !== undefined && (
        <div className="tool-call__section">
          <strong>Response:</strong>
          <pre
            className="tool-call__code tool-call__code--scrollable"
            // Citable as the tool's output; the message it belongs to is
            // the enclosing bubble's citation scope.
            data-citation-source={id ? 'tool' : undefined}
            data-citation-tool-call={id || undefined}
          >
            {fullResult ?? boundedResult.head}
            {!showFullResult && boundedResult.truncated && (
              <>
                <span className="tool-call__preview-note">
                  {/* Names its subject: a row can also carry the upstream
                      "Output truncated" badge, which says the engine withheld
                      data before it ever arrived. This one says only that the
                      preview is showing part of what DID arrive. */}
                  {'\n'}… {formatBytes(boundedResult.withheldBytes)}
                  {' not shown in this preview — '}
                  <button
                    type="button"
                    className="tool-call__approve-btn tool-call__approve-btn--secondary"
                    onClick={() => setShowFullResult(true)}
                  >
                    Show full result
                  </button>
                  {'\n'}
                </span>
                {boundedResult.tail}
              </>
            )}
          </pre>
        </div>
      )}
      {error && (
        <div className="tool-call__section tool-call__section--error">
          <strong>Tool error</strong>
          <pre className="tool-call__code tool-call__code--error">{error}</pre>
        </div>
      )}
    </>
  );

  return (
    <div className="tool-call__details">
      {hiddenWarning && (
        <p className="tool-call__hidden-warning" role="note">
          {hiddenWarning}
        </p>
      )}
      {commandValue !== undefined && (
        <div className="tool-call__section">
          <strong>Command:</strong>
          <pre className="tool-call__code tool-call__code--command" dir="ltr">
            <RevealedText text={commandValue} />
          </pre>
        </div>
      )}
      {showArgs && (
        <div className="tool-call__section">
          <strong>Arguments:</strong>
          <pre className="tool-call__code" dir="ltr">
            {typeof argsJson === 'string' ? (
              <RevealedText text={argsJson} />
            ) : (
              argsJson
            )}
          </pre>
        </div>
      )}
      {/* The short arguments (a path) come first; long text after. */}
      {textArgs.map(([key, text]) => (
        <div className="tool-call__section" key={key}>
          <strong dir="ltr">
            <RevealedText text={key} />:
          </strong>
          <pre className="tool-call__code tool-call__code--text" dir="ltr">
            <RevealedText text={text} />
          </pre>
        </div>
      ))}
      {refusal ? (
        <>
          <div className="tool-call__section tool-call__section--error">
            <strong>Refused:</strong>
            <p className="tool-call__refusal">{refusal.message}</p>
          </div>
          {/* The envelope the agent received stays one click away. */}
          <details className="tool-call__raw">
            <summary>Raw response</summary>
            {rawOutcome}
          </details>
        </>
      ) : (
        rawOutcome
      )}
      {status && (
        <div
          className={`tool-call__status-footer${
            status === 'Failed' ? ' tool-call__status-footer--error' : ''
          }`}
        >
          {status === 'Success' ? '✓ ' : status === 'Failed' ? '✕ ' : ''}
          {status}
        </div>
      )}
      <div className="tool-call__meta">
        <span>
          <strong>ID:</strong> <code>{id}</code>
        </span>
        {detailServer && (
          <span>
            <strong>Server:</strong>{' '}
            <code dir="ltr">{isolateRightToLeft(detailServer, 0)}</code>
          </span>
        )}
        {detailTool && (
          <span>
            <strong>Tool:</strong>{' '}
            <code dir="ltr">{isolateRightToLeft(detailTool, 0)}</code>
          </span>
        )}
        {originalName && originalName !== `${server}_${toolName}` && (
          <span>
            <strong>Original Name:</strong> <code>{originalName}</code>
          </span>
        )}
        {approvalStatus === 'auto-approved' && (
          <span>
            <strong>Approval:</strong> Auto-approved
          </span>
        )}
        {approvalStatus === 'user-approved' && (
          <span>
            <strong>Approval:</strong> Allowed
          </span>
        )}
        {lastProgress && (
          <em className="tool-call__last-progress">{lastProgress}</em>
        )}
      </div>
    </div>
  );
}

/**
 * #3382: raw text exactly as written, except that each hidden character (a
 * bidi control, a zero-width character, a control other than LF and tab) is
 * shown as its own muted «U+XXXX» token instead of being applied. The DOM
 * text is then the value in logical order.
 */
function RevealedText({ text }: { text: string }) {
  const segments = useMemo(() => revealHiddenCharacters(text), [text]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          isolateRightToLeft(segment.text, index)
        ) : (
          <span
            // Segments are positions in one string and never reorder.
            key={index}
            className="tool-call__hidden-char"
            title={`Hidden character: ${segment.name}. Shown here instead of being applied.`}
          >
            {segment.token}
          </span>
        ),
      )}
    </>
  );
}

/** A maximal run of right-to-left letters (Hebrew, Arabic, Syriac, Thaana,
 * N'Ko, …), with their combining marks. Nothing else: no spaces, digits,
 * punctuation or Latin. */
const RIGHT_TO_LEFT_RUN =
  /([\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]+)/u;

/**
 * #3382: each run of right-to-left letters in its own `<bdi>`, inside a
 * left-to-right block, so the run reads right to left inside itself and
 * nothing else moves. Only the letters are isolated: wrapping a whole word
 * moved its Latin part too, so `echo שלום;rm` read as "echo rm;…" and
 * `שלום/../../etc/passwd` as "etc/passwd/../../…". Unisolated, the runs
 * reorder their neighbours (`cp שלום עולם` shows its arguments swapped).
 */
export function isolateRightToLeft(text: string, key: number): React.ReactNode {
  const parts = text.split(RIGHT_TO_LEFT_RUN);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    // `split` with a capture puts every run at an odd index.
    index % 2 === 1 ? (
      // Parts are positions in one string and never reorder.
      <bdi key={`${key}:${index}`}>{part}</bdi>
    ) : (
      part
    ),
  );
}
