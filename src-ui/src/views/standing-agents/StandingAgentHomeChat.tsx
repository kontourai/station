import type {
  OrbitDashboard as Layout,
  StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import {
  attachDockCompanion,
  type CompanionChat,
} from '../../components/chat/ChatInteractionContexts';
import { inItsPlace, latePart } from '../../components/LazyBoundary';
import { PageFrameActions } from '../../components/page-frame';
import { SkeletonBlock } from '../../components/state';
import { useContextualChat } from '../../contexts/useContextualChat';
import { useIsMobile } from '../../hooks/useIsMobile';
import { OrbitDashboard } from './OrbitDashboard';
import { OrbitDashboardEditor } from './OrbitDashboardEditor';
import { lastReply, type OrbitScope } from './orbitDashboardLayout';
import './orbit-dashboard.css';

const ChatWorkspacePane = latePart(
  () =>
    import('../../components/chat-dock/ChatDock').then((module) => ({
      default: module.ChatWorkspacePane,
    })),
  inItsPlace('the chat', <SkeletonBlock label="Loading the chat" />),
);

// Register only the settled home conversation. A cold opening can finish after
// the person changed agents, closed the sheet or switched Stations.
function HomeChatTarget({
  chat,
  register,
}: {
  chat: CompanionChat;
  register: (chat: CompanionChat) => () => void;
}) {
  useLayoutEffect(() => register(chat), [chat, register]);
  return null;
}

export function StandingAgentHomeChat({
  scope,
  agent,
  supportsDashboard,
  startOpen,
  onDirty,
  guard,
  setup,
}: {
  scope: OrbitScope;
  agent: StandingAgentRecord;
  supportsDashboard?: boolean;
  startOpen: boolean;
  onDirty: (dirty: boolean) => void;
  guard: (action: () => void) => void;
  setup: () => void;
}) {
  const conversationId = agent.home.conversationId;
  const mobile = useIsMobile();
  const { visible, open, hide } = useContextualChat(
    conversationId,
    !!supportsDashboard,
    startOpen,
  );
  const [editor, setEditor] = useState<{ suggestion?: Layout }>();
  const [reply, setReply] = useState<string>();
  const [notice, setNotice] = useState('');
  const [waiting, setWaiting] = useState(false);
  const slot = useRef<HTMLElement>(null);
  const target = useRef<CompanionChat | null>(null);
  const pending = useRef<string | null>(null);
  const clearPending = useCallback(() => {
    pending.current = null;
    setWaiting(false);
  }, []);
  const register = useCallback(
    (chat: CompanionChat) => {
      target.current = chat;
      if (chat.messages) setReply(lastReply(chat.messages) ?? '');
      // The dock can mount before its composer. Only consume a pending click
      // after this exact chat has committed a writable input.
      const frame =
        pending.current && chat.appendDraft
          ? requestAnimationFrame(() => {
              if (
                target.current !== chat ||
                !scope.isCurrent() ||
                !pending.current
              )
                return;
              if (chat.appendDraft?.(pending.current)) clearPending();
            })
          : undefined;
      return () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        target.current = null;
      };
    },
    [scope, clearPending],
  );
  useLayoutEffect(() => {
    if (!supportsDashboard || !visible) return;
    return attachDockCompanion((chat) =>
      chat.conversationId === conversationId &&
      chat.apiBase === scope.apiBase &&
      chat.authorityKey === scope.authorityKey &&
      scope.isCurrent() ? (
        <HomeChatTarget chat={chat} register={register} />
      ) : null,
    );
  }, [supportsDashboard, visible, conversationId, scope, register]);
  useEffect(() => {
    if (!waiting) return;
    if (!visible || !scope.isCurrent()) {
      clearPending();
      return;
    }
    const timeout = setTimeout(() => {
      clearPending();
      setNotice('Chat was not ready. Try the action again.');
    }, 15000);
    return () => clearTimeout(timeout);
  }, [waiting, visible, scope, clearPending]);
  const draft = (text: string) => {
    if (!scope.isCurrent() || pending.current) return false;
    setNotice('');
    // The transcript can register while the dock is still opening. Wait for
    // its composer, but never retry an explicit refusal from a mounted one.
    if (visible && target.current?.appendDraft) {
      if (target.current.appendDraft(text)) return true;
      setNotice('Chat cannot accept a draft right now.');
      return false;
    }
    if (!visible && !open()) {
      setNotice('Open the home chat to add a draft.');
      return false;
    }
    pending.current = text;
    setWaiting(true);
    return true;
  };
  if (!supportsDashboard)
    return (
      <div className="orbit-chat-workspace">
        <div className="standing-agent-conversation">
          <ChatWorkspacePane
            placement="fullscreen"
            conversationScope="ambient"
            ownsDockShortcuts={false}
          />
        </div>
      </div>
    );
  const closeEditor = () => {
    setEditor(undefined);
    if (slot.current) slot.current.scrollTop = 0;
  };
  return (
    <div className="orbit-chat-workspace" data-compact={mobile || undefined}>
      <PageFrameActions>
        <Button aria-expanded={visible} onClick={visible ? hide : open}>
          {visible ? 'Hide chat' : 'Open chat'}
        </Button>
      </PageFrameActions>
      <section
        aria-label={`${agent.name} dashboard`}
        className="orbit-dashboard content-stack"
        ref={slot}
      >
        {editor ? (
          <OrbitDashboardEditor
            scope={scope}
            agent={agent}
            suggestion={editor.suggestion}
            onDirty={onDirty}
            close={closeEditor}
            cancel={() => guard(closeEditor)}
          />
        ) : (
          <>
            {notice || waiting ? (
              <p role="status">{waiting ? 'Opening the home chat…' : notice}</p>
            ) : null}
            <OrbitDashboard
              scope={scope}
              agent={agent}
              reply={reply}
              draft={draft}
              openChat={open}
              setup={setup}
              edit={(suggestion) => {
                setEditor({ suggestion });
                onDirty(!!suggestion);
                if (slot.current) slot.current.scrollTop = 0;
              }}
            />
          </>
        )}
      </section>
    </div>
  );
}
