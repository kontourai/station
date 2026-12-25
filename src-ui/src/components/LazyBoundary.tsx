import {
  Component,
  type ComponentProps,
  type ComponentType,
  createContext,
  createElement,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
  useState,
} from 'react';
import { useOwnFailure } from '../hooks/useOwnFailure';
import { reloadForStart, sayWaiting } from '../lib/startup-wait';
import { ActionOverflowMenu } from './ActionOverflowMenu';
import { Button } from './Button';
import { markTranscriptPhase } from './chat/transcriptLayoutTrace';
import { CloseGlyph, WarningGlyph } from './icons/Glyph';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from './state/AttachedNotice';
import { ErrorState } from './state/ErrorState';
import './LazyBoundary.css';

type AnyLoad = () => Promise<{ default: ComponentType<any> }>;
export type LazyBoundaryLoad = AnyLoad;
type AnyLazy = LazyExoticComponent<ComponentType<any>>;

/**
 * One lazy component per loader, for boundaries that opt in with
 * `shareAcrossMounts`: a surface whose chunk has loaded then renders without
 * suspending when another instance mounts (a list of icons would otherwise
 * blank each new row for a tick).
 *
 * Opt-in, not the default: sharing moves a later mount's child into the same
 * commit as its parent, so the child's effects run BEFORE the parent's instead
 * of after them. Existing callers were written against the deferred mount —
 * turning it on for all of them broke five tests in four suites, including a
 * pairing reconciler whose decline no longer withdrew the waiting banner.
 */
const sharedLazy = new WeakMap<AnyLoad, AnyLazy>();

/**
 * The boundaries on screen whose code did not arrive. A Station that was down
 * serves it again once it is back, so `recoverLazyBoundaries` retries these.
 */
export const failedLazyBoundaries = new Set<{
  readonly props: {
    load: LazyBoundaryLoad;
    retry: () => void;
    /** The start waits for it (`untilHere`), which can load the page anew. */
    start?: true;
  };
}>();

/**
 * A file that is gone for good, which an update of the Station explains. The
 * build's import helper marks it (`scripts/vite-station-parts.mjs`); only a
 * reload brings the new version's files.
 */
export function isGone(error: unknown): boolean {
  return (error as { gone?: boolean } | null)?.gone === true;
}

/** How long to wait before each try for what is missing; the last repeats. */
export const RECOVERY_WAITS_MS = [5_000, 15_000, 30_000, 60_000] as const;
let tries = 0;
let nextTry: ReturnType<typeof setTimeout> | undefined;

/**
 * One clock for everything that is missing, so an outage never makes each part
 * ask on its own. It rests while the window is hidden and stops when nothing
 * is missing. A Station that returns starts a pass at once as well
 * (`useQueryCacheReconnectSync`); this is for what nobody announces: one lost
 * file, or an outage too short to be noticed.
 */
function planRecovery() {
  if (nextTry || !failedLazyBoundaries.size) return;
  nextTry = setTimeout(
    recoverNow,
    RECOVERY_WAITS_MS[Math.min(tries, RECOVERY_WAITS_MS.length - 1)],
  );
  tries += 1;
}

function recoverNow() {
  clearTimeout(nextTry);
  nextTry = undefined;
  if (!failedLazyBoundaries.size || document.visibilityState === 'hidden')
    return;
  void import('./recoverLazyBoundaries')
    .then(({ recoverLazyBoundaries }) => recoverLazyBoundaries())
    .catch(() => {})
    .finally(planRecovery);
}

globalThis.window?.addEventListener('online', () => {
  tries = 0;
  recoverNow();
});
globalThis.document?.addEventListener('visibilitychange', recoverNow);

/** Remembers a part whose code did not arrive, and asks for it again. */
export function addFailedPart(
  part: Parameters<(typeof failedLazyBoundaries)['add']>[0],
  error: unknown,
) {
  if (isGone(error)) return;
  // The first one after everything was here: the waits start over.
  if (!failedLazyBoundaries.size) {
    tries = 0;
    clearTimeout(nextTry);
    nextTry = undefined;
  }
  failedLazyBoundaries.add(part);
  planRecovery();
}

/**
 * For code Station cannot start without: a file that did not arrive is waited
 * for, on the shared clock, and never reported as a failure. Where only a new
 * document helps, the start loads itself anew. Code that arrived and failed
 * rejects as before.
 */
export async function untilHere<T>(load: () => Promise<T>): Promise<T> {
  let arrived: (() => void) | undefined;
  try {
    for (;;) {
      try {
        return await load();
      } catch (error) {
        if (await reloadForStart(error)) return new Promise(() => {});
        if ((error as { lost?: boolean }).lost !== true) throw error;
        arrived ??= sayWaiting();
        await new Promise<void>((resolve) => {
          const part = {
            props: {
              load: load as LazyBoundaryLoad,
              start: true as const,
              retry: () => {
                failedLazyBoundaries.delete(part);
                resolve();
              },
            },
          };
          addFailedPart(part, error);
        });
      }
    }
  } finally {
    arrived?.();
  }
}

interface FailedImport {
  load: LazyBoundaryLoad;
  /** Replaces a lazy component that would replay this rejection. */
  renew?: () => void;
}

/** Tells an import that failed from a loaded surface that threw. */
const importErrors = new WeakMap<object, FailedImport>();

export function failedImport(error: unknown): FailedImport | undefined {
  return importErrors.get(error as object);
}

/**
 * React gets the tracing promise, even when a loader reuses its own native
 * promise. Passing the loader promise through can hang a later lazy mount.
 */
function traced(load: AnyLoad, onReject?: () => void): AnyLazy {
  return lazy(() =>
    load().then(
      (module) => {
        // A production build minifies `load.name`; it names the loader only
        // in development.
        markTranscriptPhase('lazy-chunk-resolved', {
          loader: load.name || 'anonymous',
        });
        return module;
      },
      (error: unknown) => {
        onReject?.();
        if (error instanceof Error) importErrors.set(error, { load });
        throw error;
      },
    ),
  );
}

/** A module-level lazy component whose failed import can be asked for again. */
export function renewableLazy(
  load: AnyLoad,
  /** The module when it is already here, as a thenable that settles at once. */
  ready?: () => ReturnType<AnyLoad> | undefined,
): { current: AnyLazy } {
  const page = {} as { current: AnyLazy };
  const renew = () => {
    page.current = lazy(
      () =>
        ready?.() ??
        load().catch((error: unknown) => {
          if (error instanceof Error) importErrors.set(error, { load, renew });
          throw error;
        }),
    );
  };
  renew();
  return page;
}

function createSharedLazy(load: AnyLoad): AnyLazy {
  const component = traced(load, () => forgetLazy(load, component));
  return component;
}

function lazyFor(load: AnyLoad): AnyLazy {
  let component = sharedLazy.get(load);
  if (!component) {
    component = createSharedLazy(load);
    sharedLazy.set(load, component);
  }
  return component;
}

/**
 * React caches a lazy component's rejection for good, so a failed one is
 * dropped: the next retry or mount, in this boundary or any other, imports
 * again instead of replaying the cached failure.
 */
function forgetLazy(load: AnyLoad, component: AnyLazy) {
  if (sharedLazy.get(load) === component) sharedLazy.delete(load);
}

/**
 * The chunk-failure row the boundary renders by default. Exported so a
 * consumer with its own chrome around a lazy surface (the conversation
 * history's header and close button) renders the same row in its
 * `unavailable` slot instead of copying the markup — one place changes when
 * this block's UX does.
 */
type LazySurface = { id: string; label: string };

/**
 * Where a failed chunk is drawn. A page or pane has room for the bordered
 * card; the sidebar's list has none, so it draws the state family's one
 * compact row ("Couldn't load {surface}" and Retry, with Reload behind the
 * row's overflow), and the icon rail draws its mark alone, as the projects
 * list does. `ProjectSidebar` provides `row` or `rail` for everything inside it.
 */
type LazyBoundaryPlacement = 'page' | 'row' | 'rail';

const LazyBoundaryPlacementContext =
  createContext<LazyBoundaryPlacement>('page');

export const LazyBoundaryPlacementProvider =
  LazyBoundaryPlacementContext.Provider;

function reloadStation() {
  window.location.reload();
}

export function LazyBoundaryError({
  onRetry,
  onClose,
  surface,
  gone = false,
}: {
  onRetry: () => void;
  /** The file belongs to an older version, so only a reload helps. */
  gone?: boolean;
  /** For a message that floats over the page. */
  onClose?: () => void;
  surface?: LazySurface;
}) {
  const placement = useContext(LazyBoundaryPlacementContext);
  // The sidebar's parts load by themselves, so nobody is waiting on one.
  const quiet = placement !== 'page';
  const own = useOwnFailure(quiet);
  if (quiet && !own) return null;
  const thing = surface?.label ?? 'this part of Station';
  if (placement === 'rail') {
    return (
      <Button
        variant="ghost"
        size="sm"
        // The rail's one failed-read mark, shared with the Projects list.
        className="sidebar__projects-failed-rail"
        data-lazy-surface={surface?.id}
        aria-label={`Couldn't load ${thing}. Retry`}
        title={`Couldn't load ${thing} · Retry`}
        onClick={onRetry}
      >
        <WarningGlyph />
      </Button>
    );
  }
  if (placement === 'row') {
    return (
      <div
        className="lazy-boundary__row"
        data-lazy-surface={surface?.id}
        data-placement="row"
      >
        <ErrorState
          variant="compact"
          mark="glyph"
          title={`Couldn't load ${thing}`}
          // The family's own action slot holds both: Retry, then the overflow
          // with Reload behind it.
          action={
            <>
              <Button variant="ghost" tone="link" size="sm" onClick={onRetry}>
                Retry
              </Button>
              <ActionOverflowMenu
                label={`More options for ${thing}`}
                actions={[
                  {
                    key: 'reload',
                    label: 'Reload Station',
                    onSelect: reloadStation,
                  },
                ]}
              />
            </>
          }
        />
      </div>
    );
  }
  return (
    <div
      className="lazy-boundary__error"
      data-lazy-surface={surface?.id}
      role="alert"
    >
      <span className={onClose && 'lazy-boundary__closable'}>
        Couldn't load {thing}.
        {gone && ' Station was updated since you opened it.'}
      </span>
      {!gone && (
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      )}
      <button type="button" onClick={reloadStation}>
        Reload Station
      </button>
      {onClose && (
        <button
          type="button"
          className="lazy-boundary__close"
          aria-label="Close"
          onClick={onClose}
        >
          <CloseGlyph />
        </button>
      )}
    </div>
  );
}

class LazyImportErrorBoundary extends Component<
  {
    children: ReactNode;
    load: LazyBoundaryLoad;
    onError: () => void;
    renderError: (gone: boolean) => ReactNode;
    retry: () => void;
  },
  { failed: boolean; gone: boolean }
> {
  state = { failed: false, gone: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, gone: isGone(error) };
  }

  componentDidCatch(error: Error) {
    this.props.onError();
    if (importErrors.has(error)) addFailedPart(this, error);
  }

  componentWillUnmount() {
    failedLazyBoundaries.delete(this);
  }

  render() {
    return this.state.failed
      ? this.props.renderError(this.state.gone)
      : this.props.children;
  }
}

export interface LazyBoundaryProps<Props extends object> {
  load: () => Promise<{ default: ComponentType<Props> }>;
  componentProps: Props;
  /** Stable identity and user-facing name of the surface that owns failure. */
  surface?: LazySurface;
  /**
   * Rendered while the chunk is in flight. Named `pending`, not `fallback`:
   * nothing here substitutes for the real surface, it reports that the real
   * surface is loading. (This repo reserves "fallback" for the degraded
   * alternate implementations it does not allow.)
   */
  pending: ReactNode;
  /**
   * Rendered when the import rejects, with a retry that re-runs it. `gone`
   * tells that the file belongs to an older version: only a reload helps.
   */
  unavailable?: (onRetry: () => void, gone: boolean) => ReactNode;
  /**
   * Share one lazy component with every boundary on the same (module-level)
   * `load`, so a mount after the chunk has loaded renders in the same commit.
   * Only for leaf content whose parent does not depend on the child mounting
   * after its own effects; see `sharedLazy`.
   */
  shareAcrossMounts?: boolean;
}

/**
 * Contains a code-split surface's pending and rejected states. Retrying uses a
 * newly-created lazy component, which invokes the import factory again rather
 * than reusing React's cached rejected promise.
 */
export function LazyBoundary<Props extends object>({
  load,
  componentProps,
  pending,
  unavailable,
  surface,
  shareAcrossMounts = false,
}: LazyBoundaryProps<Props>) {
  const [attempt, setAttempt] = useState(0);
  // `attempt` is a dependency on purpose: a retry must build (or, when
  // shared, look up again after forgetting the failed one) a new component.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  const component = useMemo(
    () => (shareAcrossMounts ? lazyFor(load) : traced(load)),
    [load, attempt, shareAcrossMounts],
  );

  const retry = () => setAttempt((current) => current + 1);
  return (
    <LazyImportErrorBoundary
      key={attempt}
      load={load}
      retry={retry}
      onError={() => forgetLazy(load, component)}
      renderError={(gone) =>
        unavailable ? (
          unavailable(retry, gone)
        ) : (
          <LazyBoundaryError onRetry={retry} surface={surface} gone={gone} />
        )
      }
    >
      <Suspense fallback={pending}>
        {createElement(component as ComponentType<Props>, componentProps)}
      </Suspense>
    </LazyImportErrorBoundary>
  );
}

/**
 * `React.lazy` for a part inside something people are using: a menu, a button,
 * a preview. While its code is missing only the part itself is: it never takes
 * the message box or the page around it away. It is asked for again at its
 * next use and by the shared clock (`planRecovery`), and then it is simply
 * there.
 *
 * `missing` says what stands in its place:
 * - nothing, which is the default, for a part nobody asked for;
 * - `PressedPartMissing` for one somebody opened: a press is never without an
 *   answer;
 * - a plain form of it (a file's name) for the person's own content.
 *
 * `pending` is what shows until then. The wait belongs here and not to a
 * `Suspense` around the part: React drops the state of what waits below one,
 * so a failed part would start over instead of being missing.
 */
export function latePart<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  {
    pending = nothing,
    missing = nothing,
  }: {
    pending?: (props: ComponentProps<T>) => ReactNode;
    missing?: (props: ComponentProps<T>, gone: boolean) => ReactNode;
  } = {},
): ComponentType<ComponentProps<T>> {
  return (props: ComponentProps<T>) => (
    <LazyBoundary
      load={load as LazyBoundaryProps<ComponentProps<T>>['load']}
      componentProps={props}
      shareAcrossMounts
      pending={pending(props)}
      unavailable={(_retry, gone) => missing(props, gone)}
    />
  );
}

const nothing = () => null;

/** What a press gets while the code it needs is missing, or gone for good. */
export const pressedPartNotice = (
  gone: boolean,
  onDismiss?: () => void,
): AttachedNoticeMessage =>
  gone
    ? {
        tone: 'info',
        text: 'Station was updated since you opened it.',
        action: {
          label: 'Reload Station',
          onClick: () => window.location.reload(),
        },
        onDismiss,
      }
    : {
        tone: 'warning',
        text: "Couldn't load this. Trying again.",
        onDismiss,
      };

/**
 * The wait for a part somebody opened. A part
 * that is nearly here draws nothing (LazyBoundary.css holds it back a moment);
 * one that is slow says so, because its first tries can take seconds.
 */
export function PressedPartPending() {
  return (
    <div className="late-part-missing late-part-missing--pending">
      <AttachedNotice
        place="over"
        notice={{ tone: 'info', text: 'Loading…' }}
      />
    </div>
  );
}

/**
 * For a part somebody opened: it says that it is on its way, and opens by
 * itself when it is here. Closing it, or going on elsewhere, ends the wait. It
 * hangs below what stands before it and takes no room of its own.
 */
export function PressedPartMissing({
  gone,
  onClose,
}: {
  gone: boolean;
  onClose?: () => void;
}) {
  return (
    <div className="late-part-missing">
      <AttachedNotice place="over" notice={pressedPartNotice(gone, onClose)} />
    </div>
  );
}
