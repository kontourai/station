import type { EngineCommandOutcome } from '@kontourai/station-contracts/engine-commands';
import { foldEngineMcpStatus } from '@kontourai/station-contracts/runtime';
import { reconnectOrchestrationEngineMcpServer } from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useToast } from '../../contexts/ToastContext';
import type { ChatSession } from '../../types';
import { settingsPageForSection } from '../../views/settings/settings-pages';
import { Button } from '../Button';
import { SessionGoalControl } from '../chat/SessionGoalControl';
import {
  type EngineMcpReconnect,
  EngineMcpStatusPanel,
} from '../conversation-stats/EngineMcpStatusPanel';
import { useSharedChatUsage } from '../conversation-stats/sharedChatUsage';
import { InlineLink } from '../InlineLink';
import { PageRow } from '../PageRow';
import { NO_PROJECT_LABEL, OWN_FOLDER_LABEL } from './SessionContextCard';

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
  modelId,
  effort,
  approvals,
  showNewSession,
  modelBlockedReason,
  onOpenModel,
  onSwitch,
  stationName,
  workingDir,
  folderName,
  managedFolder,
  branch,
  sessionId,
  provider,
  conversationCanMutate,
  toolServers,
  toolServersComplete,
  toolServersReconnect,
  manageToolServers,
  engineConnectionId,
  onSettingsNavigate,
}: {
  agent?: string;
  engine?: string;
  model?: string;
  /** Shown on hover, as everywhere a model is named. */
  modelId?: string;
  effort?: string;
  approvals?: string;
  showNewSession: boolean;
  modelBlockedReason?: string;
  onOpenModel?: () => void;
  onSwitch?: () => void;
  stationName?: string;
  /**
   * Only a delegated chat's Details, which has no top block, names its folder
   * here; a chat's own Details names it once, in the top block's folder line.
   */
  workingDir?: string | null;
  folderName?: string | null;
  /**
   * A folder Station made for this chat: it reads "No project" with
   * "Private folder" under it, never its hashed path (that stays the tooltip).
   */
  managedFolder?: boolean;
  branch?: string;
  sessionId?: string;
  provider?: string;
  conversationCanMutate: boolean;
  toolServers?: ChatSession['engineMcpServers'];
  toolServersComplete?: true;
  toolServersReconnect?: true;
  /** This Station's own chat: its tool servers are managed in Customize. */
  manageToolServers?: boolean;
  /**
   * This Station's engine connection, for a chat on this Station: where its
   * account is changed. Nothing is read for it; the plan is Usage's.
   */
  engineConnectionId?: string;
  onSettingsNavigate?: () => void;
}) {
  const caption = useId();
  const page = settingsPageForSection('chat');
  const modelHint = showNewSession
    ? 'Applies from your next message, in a new session.'
    : 'Applies from your next message.';
  return (
    <div className="content-stack">
      <PageRow
        className="page-row--control-inline"
        label="Agent"
        // The Station is named only when the chat runs on another one: a
        // single developer's own Station needs no name (one person first).
        description={[
          agent,
          engine !== agent ? engine : undefined,
          stationName ? `on ${stationName}` : undefined,
        ]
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
        className="page-row--control-inline"
        label="Model"
        description={<span title={modelId}>{model ?? 'Not reported'}</span>}
        control={
          onOpenModel && (
            <div className="chat-details-setup__action">
              <Button
                variant="secondary"
                size="sm"
                aria-describedby={caption}
                onClick={onOpenModel}
              >
                Change model
              </Button>
            </div>
          )
        }
      >
        {/* The note explains the model, so it sits under its name. */}
        {onOpenModel && <p id={caption}>{modelHint}</p>}
        {onOpenModel && modelBlockedReason && (
          <div>
            <p>{modelBlockedReason}</p>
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
      {engineConnectionId && engine && (
        // The account belongs to the engine, not the chat
        // (first-release-chat.md, slice 4.1). Setup reads nothing for it:
        // which account and its plan stay Usage's, for the Station admin.
        <PageRow
          className="page-row--control-inline"
          label="Account"
          description={`Same for every ${engine} chat`}
          control={
            <InlineLink
              to={`/customize/engines/${encodeURIComponent(engineConnectionId)}`}
              onNavigate={onSettingsNavigate}
            >
              Change account
            </InlineLink>
          }
        />
      )}
      {workingDir && (
        <PageRow
          label="Folder"
          description={[
            folderName ??
              (managedFolder
                ? NO_PROJECT_LABEL
                : (workingDir.split(/[\\/]/u).filter(Boolean).at(-1) ??
                  workingDir)),
            branch,
          ]
            .filter(Boolean)
            .join(' · ')}
          // Copy folder path is the chat menu's, for everyone (owner,
          // 2026-12-23): Details names the folder, the menu copies it.
        >
          {/* Where the chat runs, as main's Workspace row said it: a folder
              Station made is named, its hashed path kept as the tooltip;
              any other folder prints its path. */}
          {managedFolder ? (
            <p title={workingDir}>{OWN_FOLDER_LABEL}</p>
          ) : (
            <p className="chat-details-setup__path">
              <bdi dir="ltr">{workingDir}</bdi>
            </p>
          )}
          <p>Set when the chat started</p>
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
      {manageToolServers && (
        <InlineLink to="/customize/tools" onNavigate={onSettingsNavigate}>
          Manage tool servers
        </InlineLink>
      )}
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
  const [pendingServer, setPendingServer] = useState<string>();
  // What a reconnect came to is a notice in the app's toast: it moves
  // nothing in Details, and a refusal offers Try again beside it.
  const toast = useToast(true);
  const reconnect: EngineMcpReconnect = (name, options) => {
    if (!canMutate || !sessionId || !authority?.isCurrent() || pendingServer)
      return;
    setPendingServer(name);
    const report = (text: string, failed: boolean) => {
      setPendingServer(undefined);
      toast?.showToast(
        text,
        undefined,
        undefined,
        failed
          ? [{ label: 'Try again', onClick: () => reconnect(name, options) }]
          : undefined,
        failed ? 'error' : 'success',
      );
    };
    void reconnectOrchestrationEngineMcpServer({
      apiBase: authority.apiBase,
      requestScope: authority,
      threadId: sessionId,
      serverName: name,
      startOAuth: options.startOAuth,
    }).then(
      (outcome) => {
        if (!authority.isCurrent()) return setPendingServer(undefined);
        report(
          engineMcpReconnectNotice(name, options.startOAuth, outcome),
          outcome.kind !== 'answered' || outcome.success === false,
        );
      },
      () => {
        if (authority.isCurrent()) report(`Couldn’t reconnect ${name}.`, true);
        else setPendingServer(undefined);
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
        inDetails
      />
    </div>
  ) : null;
}
