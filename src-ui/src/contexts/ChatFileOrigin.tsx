import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';
import type { RegionModelValue } from './RegionModelContext';

interface FileOrigin {
  surfaceId: string;
  openerLabel?: string;
  stationId: string;
  projectId: string;
  projectSlug: string;
  /** The file, where the link opened one; a pull request names itself. */
  path?: string;
  thread?: string;
  trigger: HTMLElement;
  selection?: string | null;
  /** A link reports an unreadable file at the chip. Changed files keep the deletion diff. */
  refuse?: (reason: string) => void;
}

const Origin = createContext<FileOrigin | null>(null);
const Remember = createContext<((origin: FileOrigin) => void) | null>(null);
export const useChatFileOrigin = () => useContext(Origin);
export const useRememberChatFileOrigin = () => useContext(Remember);

/** The last chip that opened a pane in this window. The region owns visibility and Back. */
export function ChatFileOriginProvider({
  children,
  model,
  stationId,
}: {
  children: ReactNode;
  model: RegionModelValue | null;
  stationId: string | null;
}) {
  const [origin, remember] = useState<FileOrigin | null>(null);
  const showing =
    origin &&
    stationId === origin.stationId &&
    model &&
    Object.values(model.regions).some(
      (region) => region.visible && region.occupant === origin.surfaceId,
    );
  useLayoutEffect(() => {
    if (!origin || showing) return;
    remember(null);
    // A deliberate tab switch already has a focus target. Only recover
    // focus when removing the preview left the reader without one.
    if (
      origin.stationId === stationId &&
      origin.trigger.isConnected &&
      document.activeElement === document.body
    )
      origin.trigger.focus({ preventScroll: true });
  }, [origin, showing, stationId]);
  return (
    <Remember.Provider value={remember}>
      <Origin.Provider value={showing ? origin : null}>
        {children}
      </Origin.Provider>
    </Remember.Provider>
  );
}
