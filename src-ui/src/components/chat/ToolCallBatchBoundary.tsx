import {
  type ComponentType,
  createElement,
  type ReactNode,
  useEffect,
  useState,
} from 'react';
import { BrainGlyph, PlugGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import type { ToolCallBatchProps } from './ToolCallBatch';
import {
  isToolCallActive,
  isToolCallAwaitingApproval,
} from './tool-call-labels';
import type { ToolCallLike, ToolCallRun } from './tool-call-runs';
import { useRunWithObservedRunningCalls } from './useObservedRunningToolCalls';

/** The batch's own limit (`ToolCallBatch`'s `MAX_LIVE_CALL_ROWS`). */
const MAX_RUNNING_ROWS = 2;

type AnyToolCallBatch = ComponentType<ToolCallBatchProps<ToolCallLike>>;

/**
 * The batch chunk, once it has loaded. A lazy boundary suspends for at least
 * one commit on every NEW mount, even with the chunk long since loaded, and
 * its `pending` rows are every call of the run laid out standalone — so each
 * batch that formed (a second call arriving, the streaming shell handing the
 * turn to the transcript) flashed its rows one by one before snapping into
 * the collapsed line. Holding the resolved component lets every later mount
 * render the batch in its first commit.
 */
let loadedToolCallBatch: AnyToolCallBatch | undefined;
let toolCallBatchLoad: Promise<{ default: AnyToolCallBatch }> | undefined;

const loadToolCallBatch = (): Promise<{ default: AnyToolCallBatch }> => {
  toolCallBatchLoad ??= import('./ToolCallBatch').then(
    (module) => {
      loadedToolCallBatch = module.ToolCallBatch as AnyToolCallBatch;
      return { default: loadedToolCallBatch };
    },
    (error: unknown) => {
      // A failed import is retried on the next attempt, not replayed.
      toolCallBatchLoad = undefined;
      throw error;
    },
  );
  return toolCallBatchLoad;
};

/**
 * Warm the batch chunk as soon as a transcript shows a tool call, so the run
 * it may grow into has its final shape the moment the next call arrives.
 * Best effort: a failure here is the boundary's to report when it mounts.
 */
export function usePreloadToolCallBatch(hasToolCalls: boolean) {
  useEffect(() => {
    if (!hasToolCalls || loadedToolCallBatch) return;
    loadToolCallBatch().catch(() => undefined);
  }, [hasToolCalls]);
}

/** Resolves once the batch chunk is loaded (tests, and a warm-up caller). */
export function preloadToolCallBatch(): Promise<unknown> {
  return loadToolCallBatch();
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** The run's parts in reading order, each drawn by its caller's renderer. */
function runRows<P extends ToolCallLike>(
  run: ToolCallRun<P>,
  renderCall: (part: P, index: number, expanded?: boolean) => ReactNode,
  renderInterlude: ((part: P, index: number) => ReactNode) | undefined,
): ReactNode[] {
  return [
    ...run.calls.map(({ part, index }) => ({
      index,
      node: renderCall(part, index),
    })),
    ...(run.interludes ?? []).map(({ part, index }) => ({
      index,
      node: renderInterlude?.(part, index) ?? null,
    })),
  ]
    .sort((a, b) => a.index - b.index)
    .map((row) => row.node);
}

/**
 * The run as ONE line while the batch chunk is loading or could not load.
 *
 * It used to be every call and reasoning step as its own row, so a turn whose
 * chunk never arrived (a stale or failed import) read as a long uncondensed
 * list instead of the one-line summary the batch draws. Same anatomy and
 * classes as the batch's summary row; the counts need nothing from the chunk.
 * As in the batch, a call waiting on a grant (its Allow/Deny) and the calls
 * running now (at most two, then "+N more") stay drawn below it. Opening the
 * line shows every row (and retries a failed load).
 */
function CondensedRun<P extends ToolCallLike>({
  run,
  renderCall,
  renderInterlude,
  open,
  onToggle,
}: {
  run: ToolCallRun<P>;
  renderCall: (part: P, index: number, expanded?: boolean) => ReactNode;
  renderInterlude?: (part: P, index: number) => ReactNode;
  /** Held by the boundary: a retry remounts this row. */
  open: boolean;
  onToggle: () => void;
}) {
  // The live record, as the batch reads it: a settled call still running.
  const observed = useRunWithObservedRunningCalls(run);
  const running = observed.calls.filter(({ part }) => isToolCallActive(part));
  const reasoning = (run.interludes ?? []).filter(
    ({ part }) => part.type === 'reasoning',
  ).length;
  const active = running.length > 0;
  const label = [
    plural(run.calls.length, 'tool call', 'tool calls'),
    ...(reasoning > 0
      ? [plural(reasoning, 'reasoning step', 'reasoning steps')]
      : []),
  ].join(' · ');
  const Glyph = reasoning > 0 ? BrainGlyph : PlugGlyph;
  return (
    <div className="tool-call-batch" data-condensed-run="true">
      <button
        type="button"
        className="tool-call-batch__summary"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="tool-call__glyph" aria-hidden="true">
          <Glyph />
        </span>
        <span className="tool-call-batch__label">
          {active ? `Working · ${label}` : label}
        </span>
        <span className="tool-call-batch__chevron" aria-hidden="true">
          ›
        </span>
      </button>
      {open ? (
        runRows(observed, renderCall, renderInterlude)
      ) : (
        <>
          {observed.calls
            .filter(({ part }) => isToolCallAwaitingApproval(part))
            .map(({ part, index }) => (
              <div
                key={part.toolCallId ?? `awaiting:${index}`}
                className="tool-call-batch__pending-grant"
              >
                {renderCall(part, index, true)}
              </div>
            ))}
          {running
            .slice(0, MAX_RUNNING_ROWS)
            .map(({ part, index }) => renderCall(part, index))}
          {running.length > MAX_RUNNING_ROWS && (
            <div className="tool-call-batch__child tool-call-batch__child--more">
              {`+${running.length - MAX_RUNNING_ROWS} more`}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Shared retry-capable mount for the generic ToolCallBatch chunk. Keeping the
 * one generic cast here preserves both message renderers' exact part types and
 * prevents either eager caller from rebuilding its own lazy/import boundary.
 * Until the chunk loads, and if it cannot, the run is {@link CondensedRun}.
 */
export function ToolCallBatchBoundary<P extends ToolCallLike>({
  run,
  renderCall,
  renderInterlude,
}: {
  run: ToolCallRun<P>;
  renderCall: (part: P, index: number, expanded?: boolean) => ReactNode;
  renderInterlude?: (part: P, index: number) => ReactNode;
}) {
  // Read once per mount: a boundary that mounted before the chunk loaded
  // keeps its lazy path, so it is not unmounted and remounted (losing an open
  // disclosure) the moment the chunk lands.
  const [loaded] = useState(
    () =>
      loadedToolCallBatch as ComponentType<ToolCallBatchProps<P>> | undefined,
  );
  const [open, setOpen] = useState(false);
  const disclosure = { open, toggle: () => setOpen((current) => !current) };
  if (loaded)
    return createElement(loaded, {
      run,
      renderCall,
      renderInterlude,
      disclosure,
    });
  const load = loadToolCallBatch as unknown as () => Promise<{
    default: ComponentType<ToolCallBatchProps<P>>;
  }>;
  const condensed = (onRetry?: () => void) => (
    <CondensedRun
      run={run}
      renderCall={renderCall}
      renderInterlude={renderInterlude}
      open={open}
      onToggle={() => {
        disclosure.toggle();
        onRetry?.();
      }}
    />
  );

  return (
    <LazyBoundary
      load={load}
      componentProps={{ run, renderCall, renderInterlude, disclosure }}
      pending={condensed()}
      // A chunk that cannot load keeps the run on one line; opening it shows
      // every call and retries the import.
      unavailable={(retry) => condensed(retry)}
    />
  );
}
