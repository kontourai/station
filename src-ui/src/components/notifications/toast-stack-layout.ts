/**
 * Keep transient cards readable: two on a desktop and one on a phone, where a
 * second card would sit over the composer. The rest are linked to the
 * notification history.
 */
const TOAST_STACK_CAP = { desktop: 2, phone: 1 } as const;

export function selectToastStackItems<T>(
  items: readonly T[],
  phone: boolean,
): T[] {
  return items.slice(
    0,
    phone ? TOAST_STACK_CAP.phone : TOAST_STACK_CAP.desktop,
  );
}
