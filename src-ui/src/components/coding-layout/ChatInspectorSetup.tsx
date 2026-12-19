import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useState } from 'react';
import { Button } from '../Button';
import { SessionGoalControl } from '../chat/SessionGoalControl';
import type { SessionContextCardProps } from '../chat-dock/SessionContextCard';
import { EngineMcpStatusPanel } from '../conversation-stats/EngineMcpStatusPanel';
import { LockGlyph } from '../icons/Glyph';
import {
  ChatInspectorAccount,
  type ChatInspectorData,
} from './ChatInspectorDetails';

export function ChatInspectorSetup({
  data,
  details,
}: {
  data: ChatInspectorData;
  details: SessionContextCardProps;
}) {
  const [copyStatus, setCopyStatus] = useState('');
  const configuration = details.details;
  const directory = details.workspace?.directory;
  const git = details.gitStatus;
  const provider = data.provider ?? data.engine;
  const accountAudience = provider
    ? (engineDisplayLabel(provider) ?? data.engine)
    : undefined;
  const account = (label?: string) => (
    <dl className="chat-inspector__facts">
      <div>
        <dt>Account</dt>
        <dd>
          <LockGlyph /> {label ?? 'Not reported'}
          {accountAudience && <p>Same for every {accountAudience} chat.</p>}
          <p>To change the account, open Customize and select Engines.</p>
        </dd>
      </div>
    </dl>
  );
  return (
    <div className="chat-inspector__details">
      <section>
        <h3>Runs on</h3>
        <dl className="chat-inspector__facts">
          <div>
            <dt>Agent</dt>
            <dd>{data.agent}</dd>
            {configuration?.switchAgent && (
              <dd>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={Boolean(configuration.switchAgent.disabledReason)}
                  title={configuration.switchAgent.disabledReason}
                  onClick={configuration.switchAgent.onSelect}
                >
                  Switch agent
                </Button>
              </dd>
            )}
          </div>
          <div>
            <dt>Model</dt>
            <dd>{data.model ?? 'Not reported'}</dd>
            {(data.onOpenModel || data.modelBlockedReason) && (
              <dd>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={data.onOpenModel}
                  disabled={Boolean(data.modelBlockedReason)}
                >
                  Change model
                </Button>
                {data.modelBlockedReason && <p>{data.modelBlockedReason}</p>}
              </dd>
            )}
          </div>
          {data.effort && (
            <div>
              <dt>Effort</dt>
              <dd>{data.effort}</dd>
            </div>
          )}
          {configuration?.approvals && (
            <div>
              <dt>Approvals</dt>
              <dd>{configuration.approvals}</dd>
            </div>
          )}
        </dl>
        {data.accountScope && data.connectionId ? (
          <ChatInspectorAccount
            scope={data.accountScope}
            connectionId={data.connectionId}
            showUsage={false}
          >
            {({ account: label }) => account(label)}
          </ChatInspectorAccount>
        ) : (
          account()
        )}
        {data.onOpenModel && <p>Applies from your next message.</p>}
      </section>
      {directory && (
        <section>
          <h3>Folder</h3>
          <p title={directory}>
            {details.workspace?.projectName ?? directory}
            {git?.isRepo && git.branch ? ` · ${git.branch}` : ''}
          </p>
          <p>Set when the chat started.</p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (!navigator.clipboard) {
                setCopyStatus('Couldn’t copy folder path');
                return;
              }
              void navigator.clipboard.writeText(directory).then(
                () => setCopyStatus('Folder path copied'),
                () => setCopyStatus('Couldn’t copy folder path'),
              );
            }}
          >
            Copy folder path
          </Button>
          {copyStatus && <p role="status">{copyStatus}</p>}
        </section>
      )}
      <section>
        {data.toolServers?.length ? (
          <EngineMcpStatusPanel servers={data.toolServers} />
        ) : (
          <>
            <h3>Tool servers</h3>
            <p>Not reported</p>
          </>
        )}
        {data.onOpenTools && (
          <Button variant="ghost" size="sm" onClick={data.onOpenTools}>
            Manage tool servers
          </Button>
        )}
      </section>
      {configuration?.goalSessionId &&
        (provider === 'codex' || provider === 'muse') && (
          <SessionGoalControl
            sessionId={configuration.goalSessionId}
            inInspector
          />
        )}
      <section>
        <h3>Display · All chats</h3>
        {configuration?.reasoning && (
          <label>
            <input
              type="checkbox"
              checked={configuration.reasoning.shown}
              onChange={configuration.reasoning.onToggle}
            />{' '}
            Show reasoning
          </label>
        )}
        {configuration?.toolDetails && (
          <label>
            <input
              type="checkbox"
              checked={configuration.toolDetails.shown}
              onChange={configuration.toolDetails.onToggle}
            />{' '}
            Show tool details
          </label>
        )}
        {configuration?.onOpenSettings && (
          <Button
            variant="ghost"
            size="sm"
            onClick={configuration.onOpenSettings}
          >
            Chat and voice settings
          </Button>
        )}
      </section>
    </div>
  );
}
