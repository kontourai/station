import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { toastStore } from '../../contexts/ToastContext';
import type { Notice } from './toast-plan';

const reviewEvent = 'station:review-app-message';
export function reviewAppMessage(id: string) {
  window.dispatchEvent(new CustomEvent(reviewEvent, { detail: id }));
}

export function useToastActivity(
  items: Notice[],
  group: Notice[],
  quiet: Notice[],
  compact: Notice[],
  enabled: boolean,
  dismiss: (id: string) => void,
) {
  const [selection, setSelection] = useState<Notice[]>([]);
  // Freeze membership when review opens, but read each action and pending state live.
  const reviewing = items.filter((item) =>
    selection.some(
      (selected) =>
        selected.id === item.id && selected.stationScope === item.stationScope,
    ),
  );
  useLayoutEffect(() => {
    if (!enabled) return;
    toastStore.present(
      quiet.map((item) => item.id),
      'quiet',
    );
    toastStore.present(
      group.map((item) => item.id),
      'grouped',
    );
    toastStore.present(
      compact.map((item) => item.id),
      'compact',
    );
  }, [enabled, quiet, group, compact]);
  useEffect(() => {
    if (!reviewing.length && selection.length) setSelection([]);
  }, [reviewing.length, selection.length]);
  useEffect(() => {
    for (const item of selection) toastStore.pause(item.id, 'review', true);
    return () => {
      for (const item of selection) toastStore.pause(item.id, 'review', false);
    };
  }, [selection]);
  useEffect(() => {
    if (!enabled) return;
    const review = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const item = toastStore
        .getHistorySnapshot()
        .find(
          (item) =>
            item.id === event.detail &&
            !item.dismissed &&
            item.presentation === 'quiet',
        );
      if (item) setSelection([item]);
    };
    window.addEventListener(reviewEvent, review);
    return () => window.removeEventListener(reviewEvent, review);
  }, [enabled]);
  const hide = (id: string) => {
    if (
      enabled &&
      items.some((item) => item.id === id && item.undo && !item.actionError)
    ) {
      toastStore.present([id], 'compact');
    } else dismiss(id);
  };
  return { selection, setSelection, reviewing, hide };
}

export function useStackClearance() {
  const measureStack = useCallback((container: HTMLDivElement | null) => {
    if (!container) return;
    const { style } = container.ownerDocument.documentElement;
    const property = '--notification-stack-clearance';
    const update = () =>
      style.setProperty(
        property,
        `calc(${container.offsetHeight}px + var(--k-space-2))`,
      );
    update();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(update);
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      style.removeProperty(property);
    };
  }, []);
  return measureStack;
}
