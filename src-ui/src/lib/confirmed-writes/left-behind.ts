import { toastStore } from '../../contexts/ToastContext';

/**
 * A change turned out not to be saved after its screen was left. The place it
 * is about is gone, so it is a toast that stays until it is read.
 *
 * `what` names the change as the start of a sentence: "The new name for
 * Billing". Without proof it only says that the change is not there so far.
 */
export function reportLeftBehind(
  what = 'A change you made just now',
  {
    proven,
    verb = 'saved',
    reopen,
  }: {
    proven: boolean;
    verb?: string;
    /** Opens the form again, filled as it was sent. */
    reopen?: () => void;
  },
): void {
  toastStore.show(
    `${what} ${proven ? `wasn’t ${verb}` : `hasn’t been ${verb} so far`}.`,
    undefined,
    0,
    reopen && [{ label: 'Open it again', onClick: reopen }],
    undefined,
    proven ? 'error' : 'warning',
  );
}
