/**
 * First run's one start, shared by the composer and the rows beside it.
 *
 * The composer's "Sign in and start", a row's "Sign in" and a row's "Use …" all
 * act on the same message: the one waiting in the composer. This holds what
 * they share (which sign-in is open, an engine chosen from a row, a start that
 * waits for its sign-in) so the message is never cleared, moved or asked about
 * by the rows. Outside Home's first run there is no provider and the composer
 * behaves as it always did.
 */

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { EngineAccountSignInSheet } from '../engine-sign-in/EngineAccountSignInSheet';
import { EngineSignInPanel } from '../engine-sign-in/EngineSignInPanel';
import type { useFoundEngines } from './FoundEngines';
import type { FoundEngine } from './found-engines';

/** A start waiting for its sign-in to finish: the engine's Agent, and a token per wait. */
interface PendingStart {
  connectionId: string;
  agentSlug: string;
  token: number;
}

/** An engine chosen from its row to start with, one token per click. */
interface EngineChoice {
  connectionId: string;
  token: number;
}

interface FirstRunStart {
  found: ReturnType<typeof useFoundEngines>;
  /**
   * Open the sign-in for a found engine. With `thenStart`, the message in the
   * composer is started on that engine's Agent once the engine says it is
   * signed in.
   */
  signIn: (row: FoundEngine, thenStart?: { agentSlug: string }) => void;
  /** The composer has a message waiting: sign-in says it is kept. */
  messageKept: boolean;
  setMessageKept: (kept: boolean) => void;
  pendingStart: PendingStart | null;
  finishPendingStart: (token: number) => void;
  chosen: EngineChoice | null;
  chooseEngine: (row: FoundEngine) => void;
}

const FirstRunStartContext = createContext<FirstRunStart | null>(null);

/** The first-run start Home shares, or `null` anywhere else. */
export function useFirstRunStart(): FirstRunStart | null {
  return useContext(FirstRunStartContext);
}

export function FirstRunStartProvider({
  found,
  children,
}: {
  found: ReturnType<typeof useFoundEngines>;
  children: ReactNode;
}) {
  const [signing, setSigning] = useState<{
    row: FoundEngine;
    agentSlug?: string;
  } | null>(null);
  const [messageKept, setMessageKept] = useState(false);
  const [pendingStart, setPendingStart] = useState<PendingStart | null>(null);
  const [chosen, setChosen] = useState<EngineChoice | null>(null);
  const tokens = useRef(0);
  const { refetch } = found;

  const signIn = useCallback(
    (row: FoundEngine, thenStart?: { agentSlug: string }) =>
      setSigning({ row, ...(thenStart ?? {}) }),
    [],
  );
  const finishPendingStart = useCallback(
    (token: number) =>
      setPendingStart((current) => (current?.token === token ? null : current)),
    [],
  );
  const chooseEngine = useCallback((row: FoundEngine) => {
    tokens.current += 1;
    setChosen({ connectionId: row.id, token: tokens.current });
  }, []);
  const signedIn = useCallback(() => {
    if (!signing) return;
    refetch();
    if (signing.agentSlug) {
      tokens.current += 1;
      setPendingStart({
        connectionId: signing.row.id,
        agentSlug: signing.agentSlug,
        token: tokens.current,
      });
    }
    setSigning(null);
  }, [signing, refetch]);

  const value = useMemo<FirstRunStart>(
    () => ({
      found,
      signIn,
      messageKept,
      setMessageKept,
      pendingStart,
      finishPendingStart,
      chosen,
      chooseEngine,
    }),
    [
      found,
      signIn,
      messageKept,
      pendingStart,
      finishPendingStart,
      chosen,
      chooseEngine,
    ],
  );
  const row = signing?.row;
  return (
    <FirstRunStartContext.Provider value={value}>
      {children}
      {row?.signIn?.kind === 'account' && (
        <EngineAccountSignInSheet
          engineId={row.id}
          engineName={row.name}
          command={row.signIn.command}
          hostName={found.hostName}
          messageKept={messageKept}
          onClose={() => setSigning(null)}
          onSignedIn={signedIn}
        />
      )}
      {row?.signIn?.kind === 'panel' && (
        <Dialog
          title={`Sign in to ${row.name}`}
          closeLabel={`Close sign in to ${row.name}`}
          onClose={() => setSigning(null)}
          footer={
            <>
              {messageKept && (
                <span className="engine-sign-in-sheet__kept">
                  Your message is kept.
                </span>
              )}
              <Button onClick={() => setSigning(null)}>Cancel</Button>
            </>
          }
        >
          <EngineSignInPanel connectionId={row.id} onSignedIn={signedIn} />
        </Dialog>
      )}
    </FirstRunStartContext.Provider>
  );
}
