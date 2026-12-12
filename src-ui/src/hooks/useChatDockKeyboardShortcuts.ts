import { useCallback } from 'react';
import { useActiveChatActions } from '../contexts/ActiveChatsContext';
import { isTurnInFlight } from '../contexts/active-chats-state';
import { getShortcutContext } from '../contexts/KeyboardShortcutsContext';
import { describeStopTurnOutcome } from './useActiveChatSessionMessaging';
import { useCancelMessage } from './useActiveChatSessions';
import { useKeyboardShortcut } from './useKeyboardShortcut';

const DOCK_WHEN = { not: 'composerFocused' } as const;
const NEW_CHAT_WHEN = { not: 'browserFocused' } as const;

function useDockShortcut(
  id: string,
  key: string,
  modifiers: ('cmd' | 'ctrl' | 'shift' | 'alt')[],
  description: string,
  handler: () => void,
) {
  useKeyboardShortcut(
    id,
    key,
    modifiers,
    description,
    handler,
    true,
    0,
    DOCK_WHEN,
  );
}

interface DerivedSession {
  id: string;
  abortController?: AbortController;
}

interface UseChatDockKeyboardShortcutsOptions {
  onCloseCurrent?: () => void;
  sessions: DerivedSession[];
  activeSessionId: string | null;
  activeSession: DerivedSession | null;
  onNewChat: () => void;
  setShowSessionPicker: (v: boolean) => void;
  onOpenChatPalette?: () => void;
  focusSession: (id: string) => void;
}

/**
 * Chat's OWN keyboard shortcuts — new chat, open conversation, close tab,
 * session switching, cancel. `dock.toggle` / `dock.maximize` moved to
 * `useDockShellChrome` (archive#4460): they are dock CHROME, not a Chat
 * behavior, and Home/Activity need them working too.
 *
 * That hook's `registersDockShortcuts` flag, not mount
 * exclusivity, is what keeps those two ids single-registered: the ambient
 * `DockShell` and a full-screen `ChatWorkspacePane` are NOT mutually
 * exclusive (a `workspace-pane` route can render its own full-screen Chat
 * pane while the ambient dock stays mounted, docked to any occupant,
 * alongside it) — each legitimately registers when it is the active
 * instance, and a DOCKED Chat's own local `useDockShellChrome` call passes
 * `registersDockShortcuts: false` so it never fights `DockShell`'s.
 */
export function useChatDockKeyboardShortcuts({
  sessions,
  onCloseCurrent,
  activeSessionId,
  activeSession,
  onNewChat,
  setShowSessionPicker,
  onOpenChatPalette,
  focusSession,
}: UseChatDockKeyboardShortcutsOptions) {
  const { removeChat, addEphemeralMessage } = useActiveChatActions();
  const cancelMessage = useCancelMessage();

  useKeyboardShortcut(
    'dock.newChat',
    't',
    ['cmd'],
    'New chat',
    () => {
      if (getShortcutContext('composerFocused')) return false;
      onNewChat();
    },
    true,
    0,
    NEW_CHAT_WHEN,
  );

  useKeyboardShortcut(
    'dock.openConversation',
    'o',
    ['cmd'],
    onOpenChatPalette ? 'Search chats' : 'Open conversation',
    () => {
      if (onOpenChatPalette) onOpenChatPalette();
      else setShowSessionPicker(true);
    },
    true,
    0,
    onOpenChatPalette ? undefined : DOCK_WHEN,
  );

  useDockShortcut(
    'dock.closeTab',
    'x',
    ['cmd'],
    'Close tab',
    useCallback(() => {
      if (onCloseCurrent) {
        onCloseCurrent();
        return;
      }
      if (activeSessionId && sessions.length > 1) {
        const currentIndex = sessions.findIndex(
          (s) => s.id === activeSessionId,
        );
        const nextSession =
          sessions[currentIndex + 1] || sessions[currentIndex - 1];
        if (nextSession) focusSession(nextSession.id);
        removeChat(activeSessionId);
      }
    }, [activeSessionId, sessions, focusSession, removeChat, onCloseCurrent]),
  );

  // Session switching shortcuts (⌘1-9)
  useDockShortcut(
    'dock.session1',
    '1',
    ['cmd'],
    'Switch to session 1',
    useCallback(() => {
      if (sessions[0]) focusSession(sessions[0].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session2',
    '2',
    ['cmd'],
    'Switch to session 2',
    useCallback(() => {
      if (sessions[1]) focusSession(sessions[1].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session3',
    '3',
    ['cmd'],
    'Switch to session 3',
    useCallback(() => {
      if (sessions[2]) focusSession(sessions[2].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session4',
    '4',
    ['cmd'],
    'Switch to session 4',
    useCallback(() => {
      if (sessions[3]) focusSession(sessions[3].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session5',
    '5',
    ['cmd'],
    'Switch to session 5',
    useCallback(() => {
      if (sessions[4]) focusSession(sessions[4].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session6',
    '6',
    ['cmd'],
    'Switch to session 6',
    useCallback(() => {
      if (sessions[5]) focusSession(sessions[5].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session7',
    '7',
    ['cmd'],
    'Switch to session 7',
    useCallback(() => {
      if (sessions[6]) focusSession(sessions[6].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session8',
    '8',
    ['cmd'],
    'Switch to session 8',
    useCallback(() => {
      if (sessions[7]) focusSession(sessions[7].id);
    }, [sessions, focusSession]),
  );
  useDockShortcut(
    'dock.session9',
    '9',
    ['cmd'],
    'Switch to session 9',
    useCallback(() => {
      if (sessions[8]) focusSession(sessions[8].id);
    }, [sessions, focusSession]),
  );

  useDockShortcut(
    'dock.cancel',
    'c',
    ['ctrl'],
    'Cancel request',
    useCallback(() => {
      // The same one derivation the composer's Stop control reads.
      if (!activeSession || !isTurnInFlight(activeSession)) return;
      const sessionId = activeSession.id;
      // Same derivation as the composer's Stop button: report
      // what the stop settled as, never the intent that started it.
      void cancelMessage(sessionId).then((outcome) => {
        if (outcome.kind === 'not-running') return;
        addEphemeralMessage(sessionId, {
          role: 'system',
          endsWhen: 'next-send',
          content: describeStopTurnOutcome(outcome),
        });
      });
    }, [activeSession, cancelMessage, addEphemeralMessage]),
  );
}
