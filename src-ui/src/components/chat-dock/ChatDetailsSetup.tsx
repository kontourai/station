import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import { foldEngineMcpStatus } from '@kontourai/station-contracts/runtime';
import { reconnectOrchestrationEngineMcpServer } from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { copyToClipboard } from '../../lib/clipboard';
import type { ChatSession } from '../../types';
import { settingsPageForSection } from '../../views/settings/settings-pages';
import { Button } from '../Button';
import { SessionGoalControl } from '../chat/SessionGoalControl';
import {
  ACCOUNT_ADMIN_ONLY,
  ACCOUNT_UNBOUND,
  useChatAccountUsage,
} from '../conversation-stats/ChatUsageAccount';
import { useSharedChatUsage } from '../conversation-stats/ContextPercentage';
import {
  type EngineMcpReconnect,
  EngineMcpStatusPanel,
} from '../conversation-stats/EngineMcpStatusPanel';
import { InlineLink } from '../InlineLink';
import { CopyGlyph } from '../icons/Glyph';
import { PageRow } from '../PageRow';

/** What a reconnect came to, said as the panel's status line. */
export function engineMcpReconnectNotice(
  serverName: string,
  startOAuth: boolean,
  outcome: EngineCommandOutcome,
): string {
  switch (outcome.kind) {
    case 'answered':
      if (outcome.success === false)
        return outcome.text?.trim() || `${serverName} did not reconnect.`;
      return startOAuth
        ? `Asked the engine to sign in to ${serverName}. Its sign-in link appears in the chat.`
        : `Asked the engine to reconnect ${serverName}.`;
    case 'failed':
      return outcome.message;
    case 'not-declared':
      return "This engine can't reconnect its MCP servers.";
    case 'unsupported':
      return "This Station can't reconnect an engine's MCP servers. Updating Station may add it.";
  }
}

export function ChatDetailsSetup({
  agent,
  engine,
  model,
  effort,
  approvals,
  showNewSession,
  modelBlockedReason,
  onOpenModel,
  onSwitch,
  stationName,
  accountId,
  workingDir,
  folderName,
  branch,
  sessionId,
  provider,
  conversationCanMutate,
  toolServers,
  toolServersComplete,
  toolServersReconnect,
  onSettingsNavigate,
}: {
  agent?: string;
  engine?: string;
  model?: string;
  effort?: string;
  approvals?: string;
  showNewSession: boolean;
  modelBlockedReason?: string;
  onOpenModel?: () => void;
  onSwitch?: () => void;
  stationName?: string;
  accountId?: string;
  workingDir?: string | null;
  folderName?: string | null;
  branch?: string;
  sessionId?: string;
  provider?: string;
  conversationCanMutate: boolean;
  toolServers?: ChatSession['engineMcpServers'];
  toolServersComplete?: true;
  toolServersReconnect?: true;
  onSettingsNavigate?: () => void;
}) {
  const caption = useId();
  const [copyStatus, setCopyStatus] = useState('');
  const usage = useSharedChatUsage();
  const binding = usage?.source.account;
  const account = useChatAccountUsage(
    !stationName && binding?.kind === 'subscription' && binding.id === accountId
      ? accountId
      : undefined,
    binding?.kind === 'subscription' ? binding.profileRef : undefined,
  );
  const page = settingsPageForSection('chat');
  const modelHint = showNewSession
    ? 'Applies from your next message, in a new session.'
    : 'Applies from your next message.';
  return (
    <div className="content-stack">
      <h4>Runs on</h4>
      <PageRow
        label="Agent"
        description={[agent, engine !== agent ? engine : undefined]
          .filter(Boolean)
          .join(' · ')}
        control={
          onSwitch && (
            <Button variant="secondary" size="sm" onClick={onSwitch}>
              Switch
            </Button>
          )
        }
      />
      <PageRow
        label="Model"
        description={model ?? 'Not reported'}
        control={
          onOpenModel && (
            <Button
              variant="secondary"
              size="sm"
              aria-describedby={caption}
              onClick={onOpenModel}
            >
              Change model
            </Button>
          )
        }
      >
        {onOpenModel && (
          <div id={caption}>
            <p>{modelHint}</p>
            {modelBlockedReason && <p>{modelBlockedReason}</p>}
            {modelBlockedReason ===
              'No ready provider offers a model for this chat.' && (
              <InlineLink
                to="/customize/providers"
                onNavigate={onSettingsNavigate}
              >
                Go to providers
              </InlineLink>
            )}
          </div>
        )}
      </PageRow>
      {effort && <PageRow label="Effort" description={effort} />}
      {approvals && <PageRow label="Approvals" description={approvals} />}
      <PageRow
        label="Account"
        description={
          stationName
            ? `Account limits stay on ${stationName}.`
            : !binding
              ? ACCOUNT_UNBOUND
              : account.status === 'restricted'
                ? ACCOUNT_ADMIN_ONLY
                : account.status === 'error'
                  ? 'Couldn’t read account limits.'
                  : account.status === 'loading'
                    ? 'Reading account limits…'
                    : (account.planLabel ?? 'Not reported')
        }
      >
        {account.status === 'error' && !stationName && (
          <Button variant="ghost" tone="link" onClick={account.retry}>
            Retry
          </Button>
        )}
        {account.planLabel && engine && !stationName && (
          <p>
            Same for every {engine} chat. Change in{' '}
            <InlineLink to="/customize/engines">Customize › Engines</InlineLink>
            .
          </p>
        )}
      </PageRow>
      {workingDir && (
        <PageRow
          label="Folder"
          description={[
            folderName ??
              workingDir.split(/[\\/]/u).filter(Boolean).at(-1) ??
              workingDir,
            branch,
          ]
            .filter(Boolean)
            .join(' · ')}
          control={
            <Button
              variant="ghost"
              aria-label="Copy folder path"
              onClick={async () =>
                setCopyStatus(
                  (await copyToClipboard(workingDir))
                    ? 'Folder path copied'
                    : 'Couldn’t copy folder path',
                )
              }
            >
              <CopyGlyph />
            </Button>
          }
        >
          <p>Set when the chat started</p>
          {copyStatus && <p role="status">{copyStatus}</p>}
        </PageRow>
      )}
      <ChatDetailsToolServers
        key={sessionId}
        sessionId={sessionId}
        canMutate={conversationCanMutate && !stationName}
        servers={toolServers}
        complete={toolServersComplete}
        canReconnect={toolServersReconnect}
      />
      {sessionId && (provider === 'codex' || provider === 'muse') && (
        <div data-chat-details-anchor="goal">
          <SessionGoalControl
            sessionId={sessionId}
            canMutate={conversationCanMutate}
            inInspector
          />
        </div>
      )}
      {page && (
        <InlineLink
          to={`/settings?view=${page.id}`}
          onNavigate={onSettingsNavigate}
        >
          More chat options in Settings › {page.title}
        </InlineLink>
      )}
    </div>
  );
}

export function ChatDetailsToolServers({
  sessionId,
  canMutate,
  servers,
  complete,
  canReconnect,
}: {
  sessionId?: string;
  canMutate: boolean;
  servers?: ChatSession['engineMcpServers'];
  complete?: true;
  canReconnect?: true;
}) {
  const authority = useHostRequestAuthorityScope();
  const usage = useSharedChatUsage();
  const stored =
    usage?.readTarget?.routeKind === 'relay'
      ? undefined
      : usage?.meter.stats?.engineMcp;
  const tools = servers
    ? foldEngineMcpStatus(complete ? undefined : stored, { servers }).servers
    : stored?.servers;
  const reconnectable = servers ? canReconnect : stored?.reconnect;
  const [{ pendingServer, notice }, setReconnect] = useState<{
    pendingServer?: string;
    notice?: string;
  }>({});
  const reconnect: EngineMcpReconnect = (name, options) => {
    if (!canMutate || !sessionId || !authority?.isCurrent() || pendingServer)
      return;
    setReconnect({ pendingServer: name });
    void reconnectOrchestrationEngineMcpServer({
      apiBase: authority.apiBase,
      requestScope: authority,
      threadId: sessionId,
      serverName: name,
      startOAuth: options.startOAuth,
    }).then(
      (outcome) => {
        if (!authority.isCurrent()) return;
        setReconnect({
          notice: engineMcpReconnectNotice(name, options.startOAuth, outcome),
        });
      },
      () => {
        if (authority.isCurrent())
          setReconnect({ notice: `Couldn’t reconnect ${name}.` });
      },
    );
  };
  return tools?.length ? (
    <div data-chat-details-anchor="tool-servers">
      <EngineMcpStatusPanel
        servers={tools}
        onReconnect={
          canMutate && authority?.isCurrent() && reconnectable && sessionId
            ? reconnect
            : undefined
        }
        pendingServer={pendingServer}
        notice={canMutate && authority?.isCurrent() ? notice : undefined}
        inDetails
      />
    </div>
  ) : null;
}
