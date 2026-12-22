import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from 'react';

/**
 * Which rows of a list are arriving rather than being shown (motion.md:
 * newly mounted inbox rows have a short entrance). A list's first rows are
 * shown, not arriving: they open with their panel, route or Home, which
 * already moves. Only a row that mounts into a list that has drawn rows
 * before enters: a new chat, a lane change, an Undo restore.
 */
interface ArrivalScope {
  drawn: boolean;
}

const RowArrivalContext = createContext<ArrivalScope | null>(null);

export function RowArrivalScope({ children }: { children: ReactNode }) {
  const [scope] = useState<ArrivalScope>(() => ({ drawn: false }));
  return (
    <RowArrivalContext.Provider value={scope}>
      {children}
    </RowArrivalContext.Provider>
  );
}

/** True for a row mounting into a list that already drew rows. */
export function useRowArrival(): boolean {
  const scope = useContext(RowArrivalContext);
  const [arriving] = useState(() => scope?.drawn === true);
  useLayoutEffect(() => {
    if (scope) scope.drawn = true;
  }, [scope]);
  return arriving;
}
