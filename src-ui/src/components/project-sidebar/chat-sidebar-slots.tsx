import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useState,
} from 'react';

type SlotName = 'tools' | 'ungrouped' | `project:${string}` | `start:${string}`;
type SidebarSlot = { name: SlotName; element: HTMLElement };

const ChatSidebarSlotsContext = createContext<SidebarSlot[]>([]);
const RegisterSlotContext = createContext<
  ((update: (slots: SidebarSlot[]) => SidebarSlot[]) => void) | null
>(null);

export function ChatSidebarSlotsProvider({ children }: PropsWithChildren) {
  const [slots, setSlots] = useState<SidebarSlot[]>([]);
  return (
    <RegisterSlotContext.Provider value={setSlots}>
      <ChatSidebarSlotsContext.Provider value={slots}>
        {children}
      </ChatSidebarSlotsContext.Provider>
    </RegisterSlotContext.Provider>
  );
}

export function useChatSidebarSlots() {
  return useContext(ChatSidebarSlotsContext);
}

export function ChatSidebarSlot({
  name,
  hidden,
}: {
  name: SlotName;
  hidden?: boolean;
}) {
  const register = useContext(RegisterSlotContext);
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || !register) return;
      const slot = { name, element };
      register((slots) => [...slots, slot]);
      return () => register((slots) => slots.filter((entry) => entry !== slot));
    },
    [register, name],
  );
  return <div ref={ref} hidden={hidden} className="chat-sidebar-slot" />;
}
