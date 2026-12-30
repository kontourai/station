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
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useOwnFailure, useStationReachable } from '../hooks/useOwnFailure';
import { offerReload, reloadStation, whyReload } from '../lib/reload-station';
import {
  missingFile,
  type NeedsReload,
  needsReload,
} from '../lib/startup-wait';
import { ActionOverflowMenu } from './ActionOverflowMenu';
import { Button } from './Button';
import { markTranscriptPhase } from './chat/transcriptLayoutTrace';
import { Dialog } from './Dialog';
import { CloseGlyph, WarningGlyph } from './icons/Glyph';
import {
  DialogOpener,
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from './ResponsiveDialogSurface';
import { SkeletonBlock, SkeletonList } from './Skeleton';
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
  };
  /** Only a reload helps, as it turned out: say so, and offer it. */
  readonly onNeedsReload: (needs: NeedsReload) => void;
}>();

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
  if (missingFile(error) === 'gone') return offerReload();
  // The first one after everything was here: the waits start over.
  if (!failedLazyBoundaries.size) {
    tries = 0;
    clearTimeout(nextTry);
    nextTry = undefined;
  }
  failedLazyBoundaries.add(part);
  planRecovery();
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
  if (error instanceof Error) importErrors.set(error, { load, renew });
  throw error;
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
        load().catch((error: unknown) => rejected(load, error, renew)),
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
 * What the message of a missing part offers. The boundary decides, so that no
 * message can go on offering Retry where only a reload helps.
 */
export interface PartAction {
  label: 'Retry' | 'Reload Station';
  onClick: () => void;
  /** Whether only a reload helps, and why (`whyReload`). */
  needs: NeedsReload;
  /** Asks for the file once more without a word: for a press on something else. */
  again: () => void;
}

const partAction = (needs: NeedsReload, again: () => void): PartAction =>
  needs
    ? { label: 'Reload Station', onClick: reloadStation, needs, again }
    : { label: 'Retry', onClick: again, needs, again };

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

/**
 * Whether nobody answered when the failed part around this asked for its file.
 * It then comes with the Station. After any other failure a press may help: a
 * sign-in page that answered instead needs the reload, for example.
 */
const LostPartContext = createContext(false);

export function LazyBoundaryError({
  action,
  onClose,
  surface,
}: {
  action: PartAction;
  /** For a message that floats over the page. */
  onClose?: () => void;
  surface?: LazySurface;
}) {
  const placement = useContext(LazyBoundaryPlacementContext);
  // The sidebar's parts load by themselves, so nobody is waiting on one.
  const quiet = placement !== 'page';
  const lost = useContext(LostPartContext) && !action.needs;
  const own = useOwnFailure(quiet || lost);
  const reachable = useStationReachable();
  if (quiet && !own) return null;
  if (lost && !reachable)
    return (
      <p
        className="lazy-boundary__waiting"
        data-lazy-surface={surface?.id}
        role="status"
      >
        {surface
          ? `Couldn't load ${surface.label}. Comes back with Station.`
          : 'This part comes back with Station.'}
      </p>
    );
  const thing = surface?.label ?? 'this part of Station';
  if (placement === 'rail') {
    return (
      <Button
        variant="ghost"
        size="sm"
        // The rail's one failed-read mark, shared with the Projects list.
        className="sidebar__projects-failed-rail"
        data-lazy-surface={surface?.id}
        aria-label={`Couldn't load ${thing}. ${action.label}`}
        title={`Couldn't load ${thing} · ${action.label}`}
        onClick={action.onClick}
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
          // with Reload behind it. Where only the reload helps, it is alone.
          action={
            <>
              <Button
                variant="ghost"
                tone="link"
                size="sm"
                onClick={action.onClick}
              >
                {action.label}
              </Button>
              {!action.needs && (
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
              )}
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
        Couldn't load {thing}.{action.needs && ` ${whyReload(action.needs)}`}
      </span>
      <button type="button" onClick={action.onClick}>
        {action.label}
      </button>
      {!action.needs && (
        <button type="button" onClick={reloadStation}>
          Reload Station
        </button>
      )}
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

/**
 * A part whose failure stands in a window of its own. The page's offer to
 * reload (`offerReload`) lies behind such a window, so the reload and its
 * reason have to be in it.
 */
export function MissingPart({
  title,
  description,
  retryLabel = 'Retry',
  variant,
  action,
}: Pick<ComponentProps<typeof ErrorState>, 'title' | 'variant'> & {
  description?: string;
  retryLabel?: string;
  action: PartAction;
}) {
  return (
    <ErrorState
      variant={variant}
      title={title}
      description={action.needs ? whyReload(action.needs) : description}
      action={
        <Button onClick={action.onClick}>
          {action.needs ? action.label : retryLabel}
        </Button>
      }
    />
  );
}

class LazyImportErrorBoundary extends Component<
  {
    children: ReactNode;
    load: LazyBoundaryLoad;
    onError: () => void;
    renderError: (action: PartAction, broken: boolean) => ReactNode;
    retry: () => void;
  },
  { failed: boolean; gone: NeedsReload; lost: boolean; broken: boolean }
> {
  state = {
    failed: false,
    gone: false as NeedsReload,
    lost: false,
    broken: false,
  };

  static getDerivedStateFromError(error: unknown) {
    return {
      failed: true,
      gone: needsReload(error),
      lost: missingFile(error) === 'lost',
      broken: !failedImport(error),
    };
  }

  componentDidCatch(error: Error) {
    this.props.onError();
    if (importErrors.has(error)) addFailedPart(this, error);
  }

  componentWillUnmount() {
    failedLazyBoundaries.delete(this);
  }

  onNeedsReload = (gone: NeedsReload) => this.setState({ gone });

  render() {
    const { failed, gone, lost, broken } = this.state;
    if (!failed) return this.props.children;
    return (
      <LostPartContext.Provider value={lost}>
        {this.props.renderError(partAction(gone, this.props.retry), broken)}
      </LostPartContext.Provider>
    );
  }
}

/**
 * For a part that shows nothing of its own: whoever uses the page cannot miss
 * it, so its failure is no news. It loads again with the others.
 */
export const noCard = () => null;

/**
 * Mount first inside Suspense. Menus and SDK dialogs capture the active
 * control in their own effects and cannot read the dialog's opener chain.
 * Only hand it back when the loading panel's removal left focus on body.
 */
function RestoreWindowOpener() {
  const opener = useContext(DialogOpener);
  useLayoutEffect(() => {
    const trigger = opener?.current?.[0];
    if (trigger?.isConnected && document.activeElement === document.body) {
      trigger.focus({ preventScroll: true });
    }
  }, [opener]);
  return null;
}

/** Only `onClose` is asked for when the part's own props don't have one. */
type OpenedWindow<Props> = Props extends { onClose: () => void }
  ? Omit<WaitingWindow, 'onClose'> & Partial<Pick<WaitingWindow, 'onClose'>>
  : WaitingWindow;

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
   *
   * A part that shows nothing here says what stands in its place when its
   * file does not arrive: `opens`, `surface`, `unavailable` or `quiet`.
   */
  pending?: ReactNode;
  /**
   * The window this part opens. A press is answered there, named as it will
   * be, while the code is on the way or missing. `null` while it is closed.
   */
  opens?: OpenedWindow<Props> | null;
  /** Nobody asked for this part: while its code is missing, only it is. */
  quiet?: boolean;
  /**
   * Rendered when the import rejects, with what it has to offer: Retry, or the
   * reload where only that helps.
   * `broken` tells that the part is here but failed: nothing asks again.
   */
  unavailable?: (action: PartAction, broken: boolean) => ReactNode;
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
  opens,
  pending = null,
  quiet,
  unavailable,
  surface,
  shareAcrossMounts = false,
}: LazyBoundaryProps<Props>) {
  const [attempt, setAttempt] = useState(0);
  const opener = useRef<HTMLElement[] | null>(null);
  // `attempt` is a dependency on purpose: a retry must build (or, when
  // shared, look up again after forgetting the failed one) a new component.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  const component = useMemo(
    () => (shareAcrossMounts ? lazyFor(load) : traced(load)),
    [load, attempt, shareAcrossMounts],
  );

  const retry = () => setAttempt((current) => current + 1);
  const opened =
    opens &&
    ({
      onClose: (componentProps as Partial<WaitingWindow>).onClose,
      ...(opens as object),
    } as WaitingWindow);
  const content = (
    <LazyImportErrorBoundary
      key={attempt}
      load={load}
      retry={retry}
      onError={() => forgetLazy(load, component)}
      renderError={(action, broken) =>
        opened ? (
          <LatePartWindow
            {...(opened as WaitingWindow)}
            action={action}
            broken={broken}
          />
        ) : (quiet && !broken) || opens === null ? null : unavailable ? (
          unavailable(action, broken)
        ) : (
          <LazyBoundaryError action={action} surface={surface} />
        )
      }
    >
      <Suspense
        fallback={
          opened ? <LatePartWindow {...(opened as WaitingWindow)} /> : pending
        }
      >
        {opened || pending ? <RestoreWindowOpener /> : null}
        {createElement(component as ComponentType<Props>, componentProps)}
      </Suspense>
    </LazyImportErrorBoundary>
  );
  return (
    <DialogOpener.Provider value={opener}>{content}</DialogOpener.Provider>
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
 * - `inItsWindow` for one somebody opened: a press is never without an answer;
 * - `inItsPlace` for one that fills a place on the page;
 * - a plain form of it (a file's name) for the person's own content.
 *
 * `pending` is what shows until then. The wait belongs here and not to a
 * `Suspense` around the part: React drops the state of what waits below one,
 * so a failed part would start over instead of being missing.
 */
export function latePart<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  {
    pending = noCard,
    missing = noCard,
  }: {
    pending?: (props: ComponentProps<T>) => ReactNode;
    missing?: (
      props: ComponentProps<T>,
      action: PartAction,
      broken: boolean,
    ) => ReactNode;
  } = {},
): ComponentType<ComponentProps<T>> {
  return (props: ComponentProps<T>) => (
    <LazyBoundary
      load={load as LazyBoundaryProps<ComponentProps<T>>['load']}
      componentProps={props}
      shareAcrossMounts
      pending={pending(props)}
      unavailable={(action, broken) => missing(props, action, broken)}
    />
  );
}

/**
 * How a `latePart` somebody needs says that it is missing:
 * - a lost file is asked for again by itself;
 * - one that belongs to an older version, or that the browser keeps refusing,
 *   comes with a reload;
 * - code that is here but failed runs again only when it is pressed.
 *
 * `what` names it where no title above does.
 */
export const missingNotice =
  (what = 'this') =>
  (_props: unknown, action: PartAction, broken: boolean) => {
    const notice: AttachedNoticeMessage = broken
      ? {
          tone: 'warning',
          text: `Couldn't open ${what}.`,
          action,
        }
      : action.needs
        ? {
            tone: 'info',
            text:
              action.needs === 'stuck'
                ? `Couldn't load ${what}. ${whyReload(action.needs)}`
                : whyReload(action.needs),
            action,
          }
        : { tone: 'warning', text: `Couldn't load ${what}. Trying again.` };
    return <AttachedNotice notice={notice} />;
  };

interface WaitingWindow
  extends Pick<
    ComponentProps<typeof Dialog>,
    'closeLabel' | 'size' | 'onClose'
  > {
  title: string;
  /**
   * Shown in a list's header (`anchor`), but not beside "Reload Station": what
   * it promises may not outlive a reload.
   */
  subtitle?: string;
  /** The control whose list it stands in for: it then opens there. */
  anchor?: HTMLElement | null;
  /** The list's own frame (`<frame>__panel`), so nothing jumps when it fills. */
  frame?: string;
}

/** Time for contents that are nearly here to open without a window before them. */
const NEARLY_HERE_MS = 400;

/** A window at the press, while its contents are on the way or missing. */
function LatePartWindow({
  anchor,
  frame = 'late-part',
  subtitle,
  action,
  broken = false,
  ...window
}: WaitingWindow & {
  /** Set once the contents are missing. */
  action?: PartAction;
  /** The contents are here but failed: nothing asks again. */
  broken?: boolean;
}) {
  const [shown, setShown] = useState(Boolean(action));
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), NEARLY_HERE_MS);
    return () => clearTimeout(timer);
  }, []);
  const anchorRef = useRef(anchor ?? null);
  if (!shown) return null;
  const notice = action ? (
    missingNotice()(window, action, broken)
  ) : (
    <SkeletonList count={3} withIcon={false} label="Loading" />
  );
  if (!anchor)
    return (
      <Dialog {...window} waitingForDialog>
        {notice}
      </Dialog>
    );
  return (
    <ResponsiveDialogSurface
      layer="popover"
      ariaLabel={window.title}
      onClose={window.onClose}
      anchorRef={anchorRef}
      returnFocusTarget={anchor}
      waitingForDialog
      initialFocusPolicy="desktop"
      overlayClassName={`composer-popover-overlay composer-popover-overlay--start ${frame}__overlay`}
      panelClassName={`composer-popover-panel late-part-window ${frame}__panel`}
    >
      <ResponsiveDialogHeader
        title={window.title}
        subtitle={action?.needs ? undefined : subtitle}
        closeLabel={window.closeLabel ?? 'Close'}
        onClose={window.onClose}
      />
      {notice}
    </ResponsiveDialogSurface>
  );
}

/**
 * How a `latePart` that opens a window waits: in that same window, named as it
 * will be. `null` while the part is closed.
 */
export function inItsWindow<Props>(
  open: (props: Props) => WaitingWindow | null,
) {
  const draw = (props: Props, action?: PartAction, broken?: boolean) => {
    const window = open(props);
    return (
      window && <LatePartWindow {...window} action={action} broken={broken} />
    );
  };
  return { pending: (props: Props) => draw(props), missing: draw };
}

/**
 * How a `latePart` with a place of its own on the page waits: a placeholder,
 * then what could not be loaded, by the name people know it by.
 */
export function inItsPlace(
  label: string,
  pending: ReactNode = <SkeletonBlock count={3} label={`Loading ${label}`} />,
) {
  return {
    pending: () => pending,
    missing: (_props: unknown, action: PartAction) => (
      <LazyBoundaryError
        action={action}
        surface={{ id: label.toLowerCase().replaceAll(' ', '-'), label }}
      />
    ),
  };
}
