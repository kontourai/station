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
import { ActionOverflowMenu } from './ActionOverflowMenu';
import { Button } from './Button';
import { markTranscriptPhase } from './chat/transcriptLayoutTrace';
import { CloseGlyph, WarningGlyph } from './icons/Glyph';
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
  readonly props: { load: LazyBoundaryLoad; retry: () => void };
}>();

/** Station's own stylesheets that did not download. */
export const failedStylesheets = new Set<HTMLLinkElement>();
// A failed resource reports to its element only, so this listens on the way
// down. The build asks for a stylesheet once: without this, a retried surface
// loads its code and draws unstyled.
globalThis.document?.addEventListener(
  'error',
  ({ target }) => {
    if (
      target instanceof HTMLLinkElement &&
      target.rel === 'stylesheet' &&
      target.getAttribute('href')?.startsWith('/assets/')
    )
      failedStylesheets.add(target);
  },
  true,
);

/** Loaders whose import has failed; only these can be missing a stylesheet. */
const failedLoads = new WeakSet<AnyLoad>();

/**
 * Runs a surface's loader. One that failed before first gets back any
 * stylesheet that failed. One that did not just loads: code that is already
 * here must appear during an outage, whatever else is missing.
 */
export function loadSurface(load: LazyBoundaryLoad): ReturnType<AnyLoad> {
  if (!failedStylesheets.size || !failedLoads.has(load)) return load();
  return import('./recoverLazyBoundaries')
    .then(({ restoreStylesheets }) => restoreStylesheets())
    .then(() => load());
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

/** Remembers why `load` rejected, for the boundary that catches it. */
function rejected(load: AnyLoad, error: unknown, renew?: () => void): never {
  failedLoads.add(load);
  if (error instanceof Error) importErrors.set(error, { load, renew });
  throw error;
}

/**
 * React gets the tracing promise, even when a loader reuses its own native
 * promise. Passing the loader promise through can hang a later lazy mount.
 */
function traced(load: AnyLoad, onReject?: () => void): AnyLazy {
  return lazy(() =>
    loadSurface(load).then(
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
        return rejected(load, error);
      },
    ),
  );
}

/** A module-level lazy component whose failed import can be asked for again. */
export function renewableLazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  /** The module when it is already here, as a thenable that settles at once. */
  ready?: () => Promise<{ default: T }> | undefined,
): ComponentType<ComponentProps<T>> {
  let page: AnyLazy;
  const renew = () => {
    page = lazy(
      () =>
        ready?.() ??
        loadSurface(load).catch((error: unknown) =>
          rejected(load, error, renew),
        ),
    );
  };
  renew();
  return (props: ComponentProps<T>) => createElement(page, props);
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
}: {
  onRetry: () => void;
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
      </span>
      <button type="button" onClick={onRetry}>
        Retry
      </button>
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
    renderError: () => ReactNode;
    retry: () => void;
  },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    this.props.onError();
    if (importErrors.has(error)) failedLazyBoundaries.add(this);
  }

  componentWillUnmount() {
    failedLazyBoundaries.delete(this);
  }

  render() {
    return this.state.failed ? this.props.renderError() : this.props.children;
  }
}

/**
 * For a part that shows nothing of its own: whoever uses the page cannot miss
 * it, so its failure is no news. It loads again with the others.
 */
export const noCard = () => null;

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
  /** Rendered when the import rejects, with a retry that re-runs it. */
  unavailable?: (onRetry: () => void) => ReactNode;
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
      renderError={() =>
        unavailable ? (
          unavailable(retry)
        ) : (
          <LazyBoundaryError onRetry={retry} surface={surface} />
        )
      }
    >
      <Suspense fallback={pending}>
        {createElement(component as ComponentType<Props>, componentProps)}
      </Suspense>
    </LazyImportErrorBoundary>
  );
}
