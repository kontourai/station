import type { IntegrationViewModel } from '@kontourai/station-sdk';
import {
  mcpToolDisabled,
  originalMcpToolName,
} from '@kontourai/station-shared/mcp-tool-selection';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { agentPagePath } from '../../app-shell/agent-routes';
import { ActionRow, type OverflowAction } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { InlineLink } from '../../components/InlineLink';
import { IntegrationGlyph } from '../../components/icons/IntegrationGlyph';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { PageFrameActions, useIsPageFramed } from '../../components/page-frame';
import { StatusChip } from '../../components/StatusChip';
import { Empty } from '../../components/state';
import { Tag } from '../../components/Tag';
import { useAgents } from '../../contexts/AgentsContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import { toolServerUsers } from '../../lib/agentAttachments';
import { formatDateTime } from '../../utils/relativeTime';
import { useCustomizeDetailHeader } from '../CustomizeSectionFrame';
import { CustomizeDetailTitle } from '../customize/CustomizeDetailTitle';
import { GiveToAgentsPicker } from './GiveToAgentsPicker';
import { toolServerStatus } from './toolServerStatus';

const POSTURE = {
  ask: 'Asks first',
  always: 'Runs without asking',
  engine: 'Engine decides',
} as const;

function originLabel(form: IntegrationViewModel) {
  if (form.builtin || form.origin?.kind === 'station')
    return 'Built into Station';
  const origin = form.origin;
  switch (origin?.kind) {
    case 'registry':
      return origin.registryId === 'mcp-subregistry:station-curated'
        ? "From Station's checked list"
        : `From ${origin.registryName ?? 'a catalogue source'}`;
    case 'plugin': {
      const name = origin.pluginName ?? form.plugin;
      return name ? (
        <InlineLink to={`/apps/library/${encodeURIComponent(name)}`}>
          From the app {name}
        </InlineLink>
      ) : (
        'From an app'
      );
    }
    case 'unavailable':
      return 'Source no longer available';
    default:
      return 'Added by you';
  }
}

export function ToolServerPage({
  form,
  isNew,
  locked,
  dirtyCount,
  savePending,
  actionPending,
  actionOutcome,
  pendingDisabledTools,
  advanced,
  secrets,
  message,
  restartRequired,
  onCheck,
  onToggleEnabled,
  onToggleTool,
  onRemove,
  onSave,
  onDiscard,
  changedElsewhere,
}: {
  form: IntegrationViewModel;
  isNew: boolean;
  locked: boolean;
  dirtyCount: number;
  savePending: boolean;
  actionPending?: boolean;
  actionOutcome?: ReactNode;
  pendingDisabledTools?: string[];
  advanced: ReactNode;
  secrets: ReactNode;
  message: { type: 'success' | 'warning' | 'error'; text: string } | null;
  restartRequired?: boolean;
  onCheck: () => void;
  onToggleEnabled?: () => void;
  onToggleTool?: (name: string) => void;
  onRemove: () => void;
  onSave: () => void;
  onDiscard?: () => void;
  changedElsewhere?: ReactNode;
}) {
  const mobile = useIsMobile();
  const framed = useIsPageFramed();
  const agents = useAgents();
  const advancedId = useId();
  const secretsId = useId();
  const reasonId = useId();
  const [reasonOpen, setReasonOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(isNew);
  const [choosing, setChoosing] = useState(false);
  const [addingAgents, setAddingAgents] = useState(false);
  const name = form.displayName || form.id || 'New tool server';
  const builtin = form.builtin || form.kind === 'builtin';
  const status = toolServerStatus({ ...form, restartRequired });
  const header = useMemo(
    () => ({
      title: (
        <CustomizeDetailTitle
          name={name}
          icon={
            <IntegrationGlyph
              id={form.id}
              displayName={form.displayName}
              icon={form.icon}
              iconUrl={form.iconUrl}
            />
          }
          status={
            isNew ? undefined : (
              <StatusChip tone={status.tone}>{status.label}</StatusChip>
            )
          }
          tag={builtin ? <Tag>Built into Station</Tag> : undefined}
        />
      ),
    }),
    [
      name,
      form.id,
      form.displayName,
      form.icon,
      form.iconUrl,
      isNew,
      status.tone,
      status.label,
      builtin,
    ],
  );
  useCustomizeDetailHeader(header);
  const editBlocked = actionPending || savePending || dirtyCount > 0;
  const focusSecrets = () => document.getElementById(secretsId)?.focus();
  const stateAction =
    status.action === 'Turn on'
      ? onToggleEnabled
      : status.action === 'Check now'
        ? onCheck
        : status.action
          ? focusSecrets
          : undefined;
  const overflow: OverflowAction[] = [];
  if (!isNew && status.action !== 'Check now') {
    overflow.push({
      key: 'check',
      label: 'Check now',
      disabled: editBlocked || restartRequired,
      onSelect: onCheck,
    });
  }
  if (!isNew && onToggleEnabled && status.action !== 'Turn on') {
    overflow.push({
      key: 'enabled',
      label: form.enabled === false ? 'Turn on' : 'Turn off',
      disabled: editBlocked || restartRequired,
      onSelect: onToggleEnabled,
    });
  }
  if (!isNew && !builtin)
    overflow.push({
      key: 'remove',
      label: 'Remove',
      tone: 'danger',
      disabled: editBlocked,
      onSelect: onRemove,
    });
  const actions = (
    <ActionRow
      className={mobile ? 'tool-server-actions--phone' : undefined}
      overflowLabel="More tool server actions"
      overflow={overflow}
      secondary={
        !isNew &&
        stateAction && (
          <Button disabled={editBlocked} onClick={stateAction}>
            {status.action}
          </Button>
        )
      }
      primary={
        isNew && (
          <Button
            variant="primary"
            disabled={savePending || !form.id}
            onClick={onSave}
          >
            Create
          </Button>
        )
      }
    />
  );
  const tools = form.tools?.length
    ? form.tools
    : (form.probe?.tools ??
      (form.probe?.toolNames ?? []).map((name) => ({
        name: originalMcpToolName(form.id, name),
      })));
  const users = toolServerUsers(form.id, agents, form.enabled !== false);
  const usedBy = (
    <PageSection title="Used by" region>
      {users.length ? (
        users.map((user) => (
          <PageRow
            key={user.slug || user.name}
            title={user.name}
            to={user.slug ? agentPagePath(user.slug, 'tools') : undefined}
            description={user.implicit ? undefined : POSTURE[user.posture]}
          />
        ))
      ) : (
        <Empty variant="compact" label="Unused" />
      )}
      {!builtin && form.instanceId && (
        <Button
          className={mobile ? 'tool-server-actions--phone' : undefined}
          disabled={form.enabled === false || restartRequired}
          onClick={() => setAddingAgents(true)}
        >
          Add to agent
        </Button>
      )}
    </PageSection>
  );
  return (
    <div className="tool-server-page content-stack">
      {!framed && <h2>{header.title}</h2>}
      <PageFrameActions>
        {actions}
        {actionOutcome}
      </PageFrameActions>
      {message && (
        <div
          role="status"
          className={`plugins__message plugins__message--${message.type}`}
        >
          {message.text}
        </div>
      )}
      {status.reason && (
        <div className="page-disclosure">
          <DisclosureToggle
            expanded={reasonOpen}
            controls={reasonId}
            onToggle={() => setReasonOpen(!reasonOpen)}
          >
            See why
          </DisclosureToggle>
          {reasonOpen && (
            <p className="page__subtitle" id={reasonId}>
              {status.reason}
            </p>
          )}
        </div>
      )}
      {addingAgents && form.instanceId && (
        <GiveToAgentsPicker
          source={{ id: form.id, instanceId: form.instanceId, name }}
          onClose={() => setAddingAgents(false)}
        />
      )}
      {mobile && !isNew && usedBy}
      <div className="page-columns">
        <div className="page-columns__main">
          {!isNew && (
            <PageSection
              title="Tools it provides"
              region
              actions={
                tools.length > 0 && onToggleTool && !locked ? (
                  <Button
                    aria-pressed={choosing}
                    onClick={() => setChoosing((value) => !value)}
                  >
                    Choose tools
                  </Button>
                ) : undefined
              }
            >
              {tools.length > 0 ? (
                <ul
                  className={
                    choosing
                      ? 'tool-server-tool-list tool-server-tool-list--choosing'
                      : 'tool-server-tool-list'
                  }
                  role={choosing ? 'list' : undefined}
                >
                  {tools.map(({ name }) => {
                    const displayName = originalMcpToolName(form.id, name);
                    const disabled = mcpToolDisabled(
                      form.id,
                      displayName,
                      pendingDisabledTools ?? form.disabledTools,
                    );
                    return (
                      <li key={name}>
                        {choosing && onToggleTool ? (
                          <div className="tool-server-choice">
                            <Checkbox
                              checked={!disabled}
                              onChange={() => onToggleTool(name)}
                            >
                              {disabled ? <s>{displayName}</s> : displayName}
                            </Checkbox>
                          </div>
                        ) : disabled ? (
                          <>
                            <s>{displayName}</s>
                            <span className="sr-only"> Turned off</span>
                          </>
                        ) : (
                          displayName
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : !form.probe ? (
                <PageRow
                  title="Check it to see its tools."
                  control={
                    <Button disabled={editBlocked} onClick={onCheck}>
                      Check now
                    </Button>
                  }
                />
              ) : (
                <p>This server returned an empty tool list.</p>
              )}
            </PageSection>
          )}
          {isNew && advanced}
          <PageSection id={secretsId} title="Sign-in and secrets" region>
            {secrets}
          </PageSection>
          {!isNew && (
            <div className="page-disclosure">
              <DisclosureToggle
                expanded={advancedOpen}
                controls={advancedId}
                onToggle={() => setAdvancedOpen((value) => !value)}
              >
                Advanced
              </DisclosureToggle>
              {advancedOpen && <div id={advancedId}>{advanced}</div>}
            </div>
          )}
        </div>
        {!isNew && (
          <aside className="page-columns__aside">
            {!mobile && usedBy}
            <PageSection title="Details" region>
              <dl className="page-facts">
                <dt>Where it came from</dt>
                <dd>{originLabel(form)}</dd>
                {form.probe && (
                  <>
                    <dt>Last checked</dt>
                    <dd>
                      <time dateTime={form.probe.checkedAt}>
                        {formatDateTime(form.probe.checkedAt)}
                      </time>
                    </dd>
                  </>
                )}
                <dt>Tools count</dt>
                <dd>{form.probe?.toolCount ?? tools.length}</dd>
              </dl>
            </PageSection>
          </aside>
        )}
      </div>
      {!isNew && dirtyCount > 0 && (
        <div
          className={
            mobile
              ? 'tool-server-save-bar tool-server-save-bar--phone'
              : 'tool-server-save-bar'
          }
        >
          {changedElsewhere || <span role="status">{dirtyCount} unsaved</span>}
          <ActionRow
            overflowLabel="More save actions"
            secondary={
              <Button onClick={onDiscard} disabled={savePending}>
                Discard
              </Button>
            }
            primary={
              <Button
                variant="primary"
                onClick={onSave}
                disabled={locked}
                pending={savePending}
              >
                Save
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}
