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
  LOCAL_OPERATOR_PROVIDER,
  LOCAL_OPERATOR_SUBJECT,
} from '@kontourai/station-contracts/principal';
import { fetchEngineAccounts } from '@kontourai/station-sdk/engine-accounts';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  commitNewChatDefault,
  declineNewChatDefault,
  releaseNewChatDefault,
  reserveNewChatDefault,
} from '../../hooks/useRecordNewChatDefault';
import {
  accountBindingRefusal,
  type NewChatStartBinding,
  stationIdentityKey,
} from '../../lib/newChatIntent';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import '../engine-sign-in/EngineAccountSignInSheet.css';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { useFoundEngines } from './FoundEngines';
import type { FoundEngine } from './found-engines';

const loadAccountSignIn = () =>
  import('../engine-sign-in/EngineAccountSignInSheet').then((module) => ({
    default: module.EngineAccountSignInSheet,
  }));

// Keep the dialog and Cancel available while the engine's sign-in methods load.
const loadEngineSignInPanel = () =>
  import('../engine-sign-in/EngineSignInPanel').then((module) => ({
    default: module.EngineSignInPanel,
  }));

/**
 * What the person asked for when they pressed "Sign in and start", fixed at that
 * moment: the Station this page was connected to, where the message was to run,
 * the connection and Agent, and the default account. Whatever the sign-in
 * reports later, the message is sent only if the same still holds, checked here
 * once the engine is signed in and again by the dock that starts it.
 */
interface PendingStart {
  binding: NewChatStartBinding;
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
   * signed in; `station` is where the message was to run.
   */
  signIn: (
    row: FoundEngine,
    thenStart?: { agentSlug: string; station: string },
  ) => void;
  /** The composer has a message waiting: sign-in says it is kept. */
  messageKept: boolean;
  setMessageKept: (kept: boolean) => void;
  pendingStart: PendingStart | null;
  /**
   * Counts up while a held start waits for its engine to be ready, so the
   * composer re-reads its own readiness on each beat (the provider owns the
   * timer; the composer owns the readiness it reads).
   */
  pendingBeat: number;
  /** The Station this page is connected to now, as the binding names it. */
  stationKey: string | undefined;
  finishPendingStart: (token: number) => void;
  /**
   * Read the engine's accounts again and say why the start must not go ahead,
   * or `undefined` when the default account is signed in and is the account
   * chats run on. A read that fails is a refusal.
   */
  verifyAccount: (binding: NewChatStartBinding) => Promise<string | undefined>;
  /**
   * The dock has checked the start against its binding and is about to start
   * the chat: the engine becomes the default for new chats now, not before.
   */
  commitDefault: (binding: NewChatStartBinding) => void;
  /** The hold ends with nothing decided (the wait ran out, the message was emptied). */
  releaseDefault: () => void;
  /** The start did not go to the engine signed in to: no default is recorded for it. */
  declineDefault: () => void;
  chosen: EngineChoice | null;
  chooseEngine: (row: FoundEngine) => void;
  /** Station has added this engine: on to its sign-in, or ready to start. */
  engineAdded: (engineId: string, name: string) => void;
  /** The engine Station is adding right now, named for the person. */
  setAdding: (name: string | undefined) => void;
  /** The engine that is on its way: Start waits for it. */
  preparing: string | undefined;
}

const FirstRunStartContext = createContext<FirstRunStart | null>(null);
const HomeAutopilotStationContext = createContext<string | undefined>(
  undefined,
);

export function useHomeAutopilotStation() {
  return useContext(HomeAutopilotStationContext);
}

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
  const scope = useHostRequestAuthorityScope();
  const { observation } = useAuthorityPersistence();
  const ownsStation =
    observation?.grant.kind === 'operator' ||
    observation?.principal.id ===
      `human:${LOCAL_OPERATOR_PROVIDER}:${LOCAL_OPERATOR_SUBJECT}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const stationKey = scope ? stationIdentityKey(scope) : undefined;
  const [signing, setSigning] = useState<{
    row: FoundEngine;
    stationKey: string | undefined;
    binding?: NewChatStartBinding;
  } | null>(null);
  // This provider's hold on the default for new chats. It is its own, so a
  // release that arrives late never clears another one, and it ends with the
  // provider: nothing is left reserved behind a page that is gone.
  const owner = useRef({}).current;
  const release = useCallback(() => releaseNewChatDefault(owner), [owner]);
  const [pendingStart, setPendingStart] = useState<PendingStart | null>(null);
  const [pendingBeat, setPendingBeat] = useState(0);
  // The provider going away, or first run ending, with the reservation still
  // standing means its start was never decided: the message did not go to the
  // engine, whichever step it was waiting on (the engine's readiness, or the
  // read just before the send). That is the same outcome as a refusal, and a
  // reservation already committed or released is left as it is.
  useEffect(() => () => declineNewChatDefault(owner), [owner]);
  useEffect(() => {
    if (!enabled) {
      declineNewChatDefault(owner);
      setSigning(null);
    }
  }, [enabled, owner]);
  const [messageKept, setMessageKept] = useState(false);
  const { refetch } = found;
  // The wait for a held start's engine: one beat every 2.5 seconds, each beat
  // re-reading the connection inventory here and prompting the composer to
  // re-read its own readiness.
  const heldToken = pendingStart?.token;
  useEffect(() => {
    if (heldToken === undefined) return;
    refetch();
    const beat = setInterval(() => {
      refetch();
      setPendingBeat((count) => count + 1);
    }, 2500);
    return () => clearInterval(beat);
  }, [heldToken, refetch]);
  const [chosen, setChosen] = useState<EngineChoice | null>(null);
  /** The engine that goes on once it is there, or once its sign-in shows. */
  const [added, setAdded] = useState<{
    id: string;
    name: string;
    stationKey: string | undefined;
    signedIn?: true;
  }>();
  const [adding, setAdding] = useState<string>();
  const tokens = useRef(0);

  const signIn = useCallback(
    (row: FoundEngine, thenStart?: { agentSlug: string; station: string }) => {
      const current = scopeRef.current;
      const binding: NewChatStartBinding | undefined =
        thenStart && current
          ? {
              stationKey: stationIdentityKey(current),
              station: thenStart.station,
              connectionId: row.id,
              agentSlug: thenStart.agentSlug,
              account: 'default',
            }
          : undefined;
      // The default recorded for new chats is held for the engine being signed
      // in to: nothing is recorded until the start has been checked.
      if (binding)
        reserveNewChatDefault(owner, {
          agentSlug: binding.agentSlug,
          connectionId: binding.connectionId,
          stationKey: binding.stationKey,
        });
      else release();
      setSigning({
        row,
        stationKey: current ? stationIdentityKey(current) : undefined,
        binding,
      });
    },
    [owner, release],
  );
  const closeSignIn = useCallback(() => {
    release();
    setSigning(null);
  }, [release]);
  const finishPendingStart = useCallback((token: number) => {
    setPendingStart((current) => (current?.token === token ? null : current));
  }, []);
  const releaseDefault = useCallback(() => release(), [release]);
  // The held start did not go to the engine: nothing is recorded as the default.
  const declineDefault = useCallback(
    () => declineNewChatDefault(owner),
    [owner],
  );
  const commitDefault = useCallback(
    (binding: NewChatStartBinding) => {
      // The engine is recorded as the default only for the Station the
      // reservation was made on; the record itself is written by the hook that
      // owns it, for exactly the engine and connection reserved.
      const live = scopeRef.current;
      if (live && stationIdentityKey(live) === binding.stationKey)
        commitNewChatDefault(owner, {
          agentSlug: binding.agentSlug,
          connectionId: binding.connectionId,
          stationKey: binding.stationKey,
        });
      else declineNewChatDefault(owner);
    },
    [owner],
  );
  const verifyAccount = useCallback(async (binding: NewChatStartBinding) => {
    const current = scopeRef.current;
    if (!current || stationIdentityKey(current) !== binding.stationKey)
      return 'this page is connected to a different Station than the one you signed in on';
    try {
      const accounts = await fetchEngineAccounts(binding.connectionId, current);
      const live = scopeRef.current;
      if (!live || stationIdentityKey(live) !== binding.stationKey)
        return 'this page is connected to a different Station than the one you signed in on';
      return accountBindingRefusal(binding, accounts);
    } catch {
      return 'Station could not confirm the sign-in';
    }
  }, []);
  const chooseEngine = useCallback((row: FoundEngine) => {
    tokens.current += 1;
    setChosen({ connectionId: row.id, token: tokens.current });
  }, []);
  // The sign-in finished: the held message is queued against what it was bound
  // to when the button was pressed. Nothing the sheet reports (an account, a
  // profile) is taken from it; the account is read again before the send.
  const signedIn = useCallback(
    (account?: { namespace?: string }) => {
      if (!signing) return;
      refetch();
      if (signing.binding) {
        // The reservation is for the complete binding: the credential namespace
        // the sheet read before signing in is part of it from here on.
        const binding: NewChatStartBinding = {
          ...signing.binding,
          ...(account?.namespace !== undefined
            ? { namespace: account.namespace }
            : {}),
        };
        tokens.current += 1;
        setPendingStart({ binding, token: tokens.current });
      } else
        setAdded({
          id: signing.row.id,
          name: signing.row.name,
          stationKey: signing.stationKey,
          signedIn: true,
        });
      setSigning(null);
    },
    [signing, refetch],
  );

  // An engine that was just added or signed in goes on by itself: its sign-in
  // opens when it needs one, and the message in the composer is for it. A
  // connected engine is there a moment after its sign-in, so this looks again.
  // A saved connection may still be waiting for its first check. Keep the
  // choice until that check can tell us whether to open the sign-in.
  const addedRow =
    added &&
    enabled &&
    added.stationKey === stationKey &&
    found.rows.find(
      (entry) =>
        entry.id === added.id &&
        entry.step !== 'add' &&
        entry.step !== 'waiting' &&
        !(added.signedIn && entry.step === 'sign-in-needed'),
    );
  // Inventory updates replace refetch. Keep the deadline tied to the choice.
  const refreshAdded = useEffectEvent(refetch);
  useEffect(() => {
    if (!added || addedRow) return;
    if (!enabled || added.stationKey !== stationKey) {
      setAdded(undefined);
      return;
    }
    const beat = setInterval(refreshAdded, 2500);
    const giveUp = setTimeout(() => setAdded(undefined), 60_000);
    return () => {
      clearInterval(beat);
      clearTimeout(giveUp);
    };
  }, [added, addedRow, enabled, stationKey]);
  useEffect(() => {
    if (!addedRow) return;
    setAdded(undefined);
    chooseEngine(addedRow);
    if (addedRow.step === 'sign-in-needed' && addedRow.signIn) signIn(addedRow);
  }, [addedRow, chooseEngine, signIn]);
  const engineAdded = useCallback(
    (id: string, name: string) => setAdded({ id, name, stationKey }),
    [stationKey],
  );
  const preparing = adding ?? added?.name;
  const value = useMemo<FirstRunStart | null>(
    () =>
      enabled
        ? {
            found,
            signIn,
            messageKept,
            setMessageKept,
            pendingStart,
            pendingBeat,
            stationKey,
            finishPendingStart,
            verifyAccount,
            commitDefault,
            releaseDefault,
            declineDefault,
            chosen,
            chooseEngine,
            engineAdded,
            setAdding,
            preparing,
          }
        : null,
    [
      enabled,
      found,
      signIn,
      messageKept,
      pendingStart,
      pendingBeat,
      stationKey,
      finishPendingStart,
      verifyAccount,
      commitDefault,
      releaseDefault,
      declineDefault,
      chosen,
      chooseEngine,
      engineAdded,
      preparing,
    ],
  );
  // A switch during the import must never start a login on the new Station.
  const switched = signing !== null && signing.stationKey !== stationKey;
  useEffect(() => {
    if (switched) closeSignIn();
  }, [switched, closeSignIn]);
  const row = switched ? undefined : signing?.row;
  // The row as the inventory shows it now: a connection that keeps its sign-in
  // in a folder of its own is seen to be signed in here.
  const liveRow = row ? found.rows.find((entry) => entry.id === row.id) : row;
  const signInDialog = (title: string, content: ReactNode) => (
    <Dialog
      title={title}
      closeLabel={`Close sign in to ${row?.name}`}
      onClose={closeSignIn}
      overlayClassName="engine-sign-in-sheet__overlay responsive-sheet"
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
      {content}
    </Dialog>
  );
  const loading = <SkeletonBlock count={2} label="Loading sign-in" />;
  return (
    <FirstRunStartContext.Provider value={value}>
      <HomeAutopilotStationContext.Provider
        value={ownsStation && scope?.isCurrent() ? stationKey : undefined}
      >
        {children}
      </HomeAutopilotStationContext.Provider>
      {row?.signIn?.kind === 'account' && (
        <LazyBoundary
          load={loadAccountSignIn}
          pending={signInDialog(`Loading sign-in for ${row.name}`, loading)}
          unavailable={(action) =>
            signInDialog(
              `Sign in to ${row.name}`,
              <LazyBoundaryError
                action={action}
                surface={{
                  id: 'home-account-sign-in',
                  label: 'sign-in options',
                }}
              />,
            )
          }
          componentProps={{
            engineId: row.id,
            engineName: row.name,
            command: row.signIn.command,
            hostName: found.hostName,
            messageKept,
            signedInElsewhere:
              liveRow?.step === 'signed-in' || liveRow?.step === 'ready',
            recheck: found.refetch,
            onClose: closeSignIn,
            onSignedIn: signedIn,
          }}
        />
      )}
      {row?.signIn?.kind === 'panel' &&
        signInDialog(
          `Sign in to ${row.name}`,
          <LazyBoundary
            load={loadEngineSignInPanel}
            surface={{ id: 'home-engine-sign-in', label: 'sign-in options' }}
            pending={loading}
            componentProps={{ connectionId: row.id, onSignedIn: signedIn }}
          />,
        )}
    </FirstRunStartContext.Provider>
  );
}
