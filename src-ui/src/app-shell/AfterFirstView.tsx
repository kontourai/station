import { type ReactNode, useEffect, useState } from 'react';
import { idleAfterFirstView } from './after-home-paint';

/** Set at the first idle period after first view; later mounts show at once. */
let passed = false;

/**
 * Mounts startup work that need not run before the person's first view, such
 * as the launch checks and focus reporting, in the first idle period after it
 * (`idleAfterFirstView`), so its chunks and reads are not among what Home's
 * first view waits on. `now`: the person is already waiting for it.
 */
export function AfterFirstView({
  now,
  children,
  before = null,
}: {
  now?: () => boolean;
  children: ReactNode;
  /** What holds the place until then. */
  before?: ReactNode;
}) {
  const [shown, setShown] = useState(() => passed || Boolean(now?.()));
  useEffect(() => {
    if (shown) return;
    return idleAfterFirstView(() => {
      passed = true;
      setShown(true);
    });
  }, [shown]);
  return shown ? children : before;
}
