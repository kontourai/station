import type {
  OrbitDashboard as Layout,
  StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/Button';
import { ConversationCompanionContext } from '../../components/chat/ChatInteractionContexts';
import { PageFrameActions } from '../../components/page-frame';
import { SkeletonBlock } from '../../components/state';
import { useIsMobile } from '../../hooks/useIsMobile';
import { OrbitDashboard } from './OrbitDashboard';
import { OrbitDashboardEditor } from './OrbitDashboardEditor';
import './orbit-dashboard.css';

const ChatWorkspacePane = lazy(() =>
  import('../../components/chat-dock/ChatDock').then((module) => ({
    default: module.ChatWorkspacePane,
  })),
);

export function StandingAgentHomeChat({
  scope,
  agent,
  supportsDashboard,
  onDirty,
  guard,
}: {
  scope: ApiRequestScope;
  agent: StandingAgentRecord;
  supportsDashboard?: boolean;
  onDirty: (dirty: boolean) => void;
  guard: (action: () => void) => void;
}) {
  const mobile = useIsMobile();
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [expanded, setExpanded] = useState<boolean>();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [editor, setEditor] = useState<{ suggestion?: Layout }>();
  const compact = mobile || narrow;
  const show = supportsDashboard && (!!editor || (expanded ?? !compact));
  useLayoutEffect(() => {
    const node = root.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) =>
      setNarrow(entry.contentRect.width < 800),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const close = () => {
    setEditor(undefined);
    if (slot) slot.scrollTop = 0;
  };
  return (
    <div
      ref={root}
      className="orbit-chat-workspace"
      data-compact={compact || undefined}
    >
      {supportsDashboard ? (
        <PageFrameActions>
          <Button
            aria-expanded={!!show}
            onClick={() =>
              guard(() => {
                close();
                setExpanded(!show);
              })
            }
          >
            {show
              ? compact
                ? 'Back to chat'
                : 'Hide dashboard'
              : 'Show dashboard'}
          </Button>
        </PageFrameActions>
      ) : null}
      <div className="orbit-chat-body">
        <div
          className="standing-agent-conversation"
          inert={!!(compact && show)}
        >
          <ConversationCompanionContext.Provider
            value={
              slot && show && !editor
                ? (chat) => {
                    if (
                      chat.conversationId !== agent.home.conversationId ||
                      chat.apiBase !== scope.apiBase ||
                      chat.authorityKey !== scope.authorityKey ||
                      !scope.isCurrent()
                    )
                      return null;
                    return createPortal(
                      <OrbitDashboard
                        scope={scope}
                        agent={agent}
                        chat={chat}
                        edit={(suggestion) => {
                          setEditor({ suggestion });
                          onDirty(!!suggestion);
                          slot.scrollTop = 0;
                        }}
                        revealChat={() => {
                          if (compact) setExpanded(false);
                          else slot.scrollTop = 0;
                        }}
                      />,
                      slot,
                    );
                  }
                : null
            }
          >
            <Suspense fallback={<SkeletonBlock />}>
              <ChatWorkspacePane
                placement="fullscreen"
                conversationScope="ambient"
                hideInbox={supportsDashboard}
                onScreen={!(compact && show)}
                ownsDockShortcuts={false}
              />
            </Suspense>
          </ConversationCompanionContext.Provider>
        </div>
        {show ? (
          <aside
            aria-label={`${agent.name} dashboard`}
            className="orbit-dashboard content-stack"
            ref={setSlot}
          >
            {editor ? (
              <OrbitDashboardEditor
                scope={scope}
                agent={agent}
                suggestion={editor.suggestion}
                onDirty={onDirty}
                close={close}
                cancel={() => guard(close)}
              />
            ) : (
              <p className="orbit-panel-placeholder">
                Open the home chat to use this dashboard.
              </p>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
