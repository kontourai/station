import { type RefObject, useEffect, useRef, useState } from 'react';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import type { MobileActivityGroup } from './mobile-activity-groups';

/**
 * Whether somebody is in the list: a mouse over it, a finger on it, or the
 * keyboard in it. A row clicked with the mouse keeps the focus long after the
 * person has left, so only focus the browser shows counts.
 */
export function useListInUse(
  list: RefObject<HTMLElement | null> | undefined,
  shown: boolean,
): boolean {
  const [inUse, setInUse] = useState(false);
  useEffect(() => {
    const element = list?.current;
    if (!element || !shown) return;
    const now = { mouse: false, touch: false, keyboard: false };
    const set = (change: Partial<typeof now>) => {
      Object.assign(now, change);
      setInUse(now.mouse || now.touch || now.keyboard);
    };
    const lifetime = new AbortController();
    const on = (
      type: keyof HTMLElementEventMap,
      change: (event: Event) => Partial<typeof now> | undefined,
    ) =>
      element.addEventListener(
        type,
        (event) => {
          const next = change(event);
          if (next) set(next);
        },
        { signal: lifetime.signal, passive: true },
      );
    const mouse = (over: boolean) => (event: Event) =>
      (event as PointerEvent).pointerType === 'mouse'
        ? { mouse: over }
        : undefined;
    on('pointerenter', mouse(true));
    // A list that opens under a resting mouse hears of it by its first move.
    on('pointermove', (event) => (now.mouse ? undefined : mouse(true)(event)));
    on('pointerleave', mouse(false));
    // Not the pointer's own events: they end as soon as a finger scrolls.
    on('touchstart', () => ({ touch: true }));
    for (const type of ['touchend', 'touchcancel'] as const)
      on(type, (event) => ({
        touch: (event as TouchEvent).touches.length > 0,
      }));
    on('focusin', (event) => ({
      keyboard: (event.target as Element).matches(':focus-visible'),
    }));
    on('focusout', (event) => ({
      keyboard:
        now.keyboard &&
        element.contains((event as FocusEvent).relatedTarget as Node | null),
    }));
    return () => {
      lifetime.abort();
      setInUse(false);
    };
  }, [list, shown]);
  return inUse;
}

/**
 * The groups with the rows that would move into or out of Needs you still
 * where the person last saw them, while they are in the list: nothing jumps
 * under a finger. The row's own mark changes at once. What the person does
 * themselves, snoozing it or waking it, takes effect at once too. `leaving`
 * finds a row that belongs in no section any more once it is answered. `last`
 * is what the list showed before, and is brought up to date here.
 */
function holdPlaces(
  groups: MobileActivityGroup[],
  last: { current: MobileActivityGroup[] },
  inUse: boolean,
  leaving: (id: string) => HomeWorkItem | undefined = () => undefined,
): MobileActivityGroup[] {
  const before = last.current;
  if (!inUse || !before.length) {
    last.current = groups;
    return groups;
  }
  const wasIn = new Map(
    before.flatMap((group) =>
      group.items.map(({ id }) => [id, group] as const),
    ),
  );
  const moving = groups.flatMap((group) =>
    group.items.flatMap((item) => {
      const from = wasIn.get(item.id);
      return from &&
        from.id !== group.id &&
        from.id !== 'snoozed' &&
        group.id !== 'snoozed' &&
        (from.id === 'needsYou' || group.id === 'needsYou')
        ? [{ item, from }]
        : [];
    }),
  );
  const listed = new Set(
    groups.flatMap((group) => [
      ...group.items.map(({ id }) => id),
      ...[...(group.childrenById?.values() ?? [])].flat().map(({ id }) => id),
    ]),
  );
  for (const from of before)
    if (from.id === 'needsYou')
      for (const { id } of from.items) {
        const item = listed.has(id) ? undefined : leaving(id);
        if (item) moving.push({ item, from });
      }
  if (!moving.length) {
    last.current = groups;
    return groups;
  }
  const moved = new Set(moving.map(({ item }) => item.id));
  const result = groups.map((group) => ({
    ...group,
    items: group.items.filter(({ id }) => !moved.has(id)),
  }));
  const priorOrders = new Map<MobileActivityGroup, Map<string, number>>();
  for (const { item, from } of moving) {
    let group = result.find(({ id }) => id === from.id);
    if (!group) {
      // Its section has gone with it: it stands until the person leaves.
      group = { ...from, items: [], older: undefined };
      const next = before
        .slice(before.indexOf(from) + 1)
        .map(({ id }) => result.findIndex((other) => other.id === id))
        .find((index) => index >= 0);
      result.splice(next ?? result.length, 0, group);
    }
    let order = priorOrders.get(from);
    if (!order) {
      order = new Map();
      // Walk backwards so a repeated ID keeps its first position.
      for (let i = from.items.length - 1; i >= 0; i--)
        order.set(from.items[i].id, i);
      priorOrders.set(from, order);
    }
    const at = order.get(item.id) ?? -1;
    const place = group.items.findIndex(({ id }) => (order.get(id) ?? -1) > at);
    group.items.splice(place < 0 ? group.items.length : place, 0, item);
  }
  last.current = result;
  return result;
}

export function useHeldPlaces(
  groups: MobileActivityGroup[],
  inUse: boolean,
  leaving?: (id: string) => HomeWorkItem | undefined,
): MobileActivityGroup[] {
  const last = useRef<MobileActivityGroup[]>([]);
  return holdPlaces(groups, last, inUse, leaving);
}
