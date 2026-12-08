import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';

type SidebarSlot =
  | { kind: 'tools' }
  | { kind: 'project' | 'start'; slug: string }
  | { kind: 'ungrouped' };

export function createChatSidebarSlots() {
  let slots: ReadonlyMap<string, SidebarSlot & { element: HTMLElement }> =
    new Map();
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => slots,
    set(key: string, slot: SidebarSlot & { element: HTMLElement }) {
      slots = new Map(slots).set(key, slot);
      for (const listener of listeners) listener();
      return () => {
        if (slots.get(key) !== slot) return;
        const next = new Map(slots);
        next.delete(key);
        slots = next;
        for (const listener of listeners) listener();
      };
    },
  };
}

export const ChatSidebarSlotsContext = createContext<ReturnType<
  typeof createChatSidebarSlots
> | null>(null);

const emptySlots = new Map<string, SidebarSlot & { element: HTMLElement }>();
const emptySnapshot = () => emptySlots;
const emptySubscribe = () => () => {};

export function useChatSidebarSlots() {
  const registry = useContext(ChatSidebarSlotsContext);
  return useSyncExternalStore(
    registry?.subscribe ?? emptySubscribe,
    registry?.snapshot ?? emptySnapshot,
  );
}

export function ChatSidebarSlot(props: SidebarSlot) {
  const registry = useContext(ChatSidebarSlotsContext);
  const { kind } = props;
  const slug = 'slug' in props ? props.slug : undefined;
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !registry) return;
      if (kind === 'project' || kind === 'start') {
        if (slug !== undefined)
          return registry.set(`${kind}:${slug}`, { kind, slug, element });
        return;
      }
      return registry.set(kind, { kind, element });
    },
    [registry, kind, slug],
  );
  return <div ref={ref} />;
}
