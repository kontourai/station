import {
  type ComponentProps,
  type ComponentType,
  createElement,
  type ReactNode,
  useMemo,
  useState,
} from 'react';
import {
  forgetLazy,
  type LazyBoundaryLoad,
  LazyImportErrorBoundary,
  lazyFor,
} from './LazyBoundary';
import { AttachedNotice } from './state';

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
 * Keep a `Suspense` around it for the wait, as for `React.lazy`.
 */
export function latePart<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  missing: (props: ComponentProps<T>) => ReactNode = () => null,
): ComponentType<ComponentProps<T>> {
  const ask = load as LazyBoundaryLoad;
  return function LatePart(props: ComponentProps<T>) {
    const [attempt, setAttempt] = useState(0);
    // biome-ignore lint/correctness/useExhaustiveDependencies: each attempt looks up the component again, after a failed one was forgotten.
    const component = useMemo(() => lazyFor(ask), [attempt]);
    return (
      <LazyImportErrorBoundary
        key={attempt}
        load={ask}
        retry={() => setAttempt((current) => current + 1)}
        onError={() => forgetLazy(ask, component)}
        renderError={() => missing(props)}
      >
        {createElement(component, props)}
      </LazyImportErrorBoundary>
    );
  };
}

/** What a press gets while the code it needs is missing. */
export const PRESSED_PART_MISSING = "Couldn't load this. Trying again.";

/**
 * The wait for a part somebody opened, for the `Suspense` around it. A part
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
export function PressedPartMissing({ onClose }: { onClose?: () => void }) {
  return (
    <div className="late-part-missing">
      <AttachedNotice
        place="over"
        notice={{
          tone: 'warning',
          text: PRESSED_PART_MISSING,
          onDismiss: onClose,
        }}
      />
    </div>
  );
}
