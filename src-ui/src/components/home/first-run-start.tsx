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
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { reserveNewChatDefault } from '../../hooks/useRecordNewChatDefault';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { EngineAccountSignInSheet } from '../engine-sign-in/EngineAccountSignInSheet';
import { EngineSignInPanel } from '../engine-sign-in/EngineSignInPanel';
import type { useFoundEngines } from './FoundEngines';
import type { FoundEngine } from './found-engines';

/**
 * What the person asked for when they pressed "Sign in and start", and what
 * the sign-in then reported. The message is sent only if all of it still holds
 * once the engine is signed in: the same connection, the same Station to run on,
 * and the default account (the one just signed in) being the one chats run on.
 */
interface PendingStart {
  connectionId: string;
  agentSlug: string;
  /** Where the message was to run when it was asked for ('current' or a Station id). */
  station: string;
  /** The saved account chats run on once the engine is signed in; `null` is the default account. */
  activeProfileRef: string | null;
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
  signIn: (
    row: FoundEngine,
    thenStart?: { agentSlug: string; station: string },
  ) => void;
  /** The composer has a message waiting: sign-in says it is kept. */
  messageKept: boolean;
  setMessageKept: (kept: boolean) => void;
  pendingStart: PendingStart | null;
  finishPendingStart: (token: number, sent?: boolean) => void;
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
  enabled,
  children,
}: {
  found: ReturnType<typeof useFoundEngines>;
  /**
   * First run is still on. The wrapper stays mounted either way, so the
   * composer and an open sign-in are not remounted when first run ends; when it
   * ends, an open sign-in is closed (which stops the login it started) and the
   * rows and composer go back to behaving as they do outside first run.
   */
  enabled: boolean;
  children: ReactNode;
}) {
  const [signing, setSigning] = useState<{
    row: FoundEngine;
    agentSlug?: string;
    station?: string;
  } | null>(null);
  useEffect(() => {
    if (!enabled) {
      reserveNewChatDefault(undefined);
      setSigning(null);
    }
  }, [enabled]);
  const [messageKept, setMessageKept] = useState(false);
  const [pendingStart, setPendingStart] = useState<PendingStart | null>(null);
  const [chosen, setChosen] = useState<EngineChoice | null>(null);
  const tokens = useRef(0);
  const { refetch } = found;

  const signIn = useCallback(
    (row: FoundEngine, thenStart?: { agentSlug: string; station: string }) => {
      // The default recorded for new chats is the engine being signed in to.
      reserveNewChatDefault(thenStart?.agentSlug);
      setSigning({ row, ...(thenStart ?? {}) });
    },
    [],
  );
  const closeSignIn = useCallback(() => {
    reserveNewChatDefault(undefined);
    setSigning(null);
  }, []);
  const finishPendingStart = useCallback((token: number, sent = true) => {
    // A start that did not go to the engine signed in to gives the reservation
    // back; one that did leaves it for the record to be made.
    if (!sent) reserveNewChatDefault(undefined);
    setPendingStart((current) => (current?.token === token ? null : current));
  }, []);
  const chooseEngine = useCallback((row: FoundEngine) => {
    tokens.current += 1;
    setChosen({ connectionId: row.id, token: tokens.current });
  }, []);
  const signedIn = useCallback(
    (account: { activeProfileRef: string | null }) => {
      if (!signing) return;
      refetch();
      if (signing.agentSlug && signing.station) {
        tokens.current += 1;
        setPendingStart({
          connectionId: signing.row.id,
          agentSlug: signing.agentSlug,
          station: signing.station,
          activeProfileRef: account.activeProfileRef,
          token: tokens.current,
        });
      }
      setSigning(null);
    },
    [signing, refetch],
  );

  const value = useMemo<FirstRunStart | null>(
    () =>
      enabled
        ? {
            found,
            signIn,
            messageKept,
            setMessageKept,
            pendingStart,
            finishPendingStart,
            chosen,
            chooseEngine,
          }
        : null,
    [
      enabled,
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
          onClose={closeSignIn}
          onSignedIn={signedIn}
        />
      )}
      {row?.signIn?.kind === 'panel' && (
        <Dialog
          title={`Sign in to ${row.name}`}
          closeLabel={`Close sign in to ${row.name}`}
          onClose={closeSignIn}
          // The same phone sheet as the engine's default-account sign-in beside it.
          overlayClassName="engine-sign-in-sheet__overlay"
          footer={
            <>
              {messageKept && (
                <span className="engine-sign-in-sheet__kept">
                  Your message is kept.
                </span>
              )}
              <Button onClick={closeSignIn}>Cancel</Button>
            </>
          }
        >
          <EngineSignInPanel
            connectionId={row.id}
            onSignedIn={() => signedIn({ activeProfileRef: null })}
          />
        </Dialog>
      )}
    </FirstRunStartContext.Provider>
  );
}
