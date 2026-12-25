import type { ComponentProps, ComponentType, ReactNode } from 'react';
import { LazyBoundary, type LazyBoundaryProps } from './LazyBoundary';
import { AttachedNotice, type AttachedNoticeMessage } from './state';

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
