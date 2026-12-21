import {
  hideRefusedArguments,
  type MoveToolServerArgument,
  toolServerConfigIssue,
} from '@kontourai/station-contracts/tool-server-arguments';
import {
  type IntegrationLifecycleResult,
  type IntegrationViewModel,
  useApplyIntegrationToolsMutation,
  useDeleteIntegrationMutation,
  useFeaturePreviewsQuery,
  useIntegrationQuery,
  useIntegrationsQuery,
  useSaveIntegrationMutation,
  useSaveToolServerEnvironmentMutation,
  useSetIntegrationRenderPermissionMutation,
} from '@kontourai/station-sdk';
import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { PageGroup, PageGroupList } from '../components/PageGroup';
import { PageRow } from '../components/PageRow';
import { StatusChip } from '../components/StatusChip';
import {
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonList,
} from '../components/state';
import { Tag } from '../components/Tag';
import { type AgentData, useAgents } from '../contexts/AgentsContext';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { useUrlSelection } from '../hooks/useUrlSelection';
import { useLocale } from '../i18n/LocaleContext';
import { toolServerUsers } from '../lib/agentAttachments';
import { AddToolServerDialog } from './integrations/AddToolServerDialog';
import { DeleteIntegrationModal } from './integrations/DeleteIntegrationModal';
import { IntegrationEditorPanel } from './integrations/IntegrationEditorPanel';
import {
  configProblemMessage,
  extractPastedSecrets,
} from './integrations/pastedSecrets';
import { toolServerStatus } from './integrations/toolServerStatus';
import { useToolServerActions } from './integrations/useToolServerActions';
import { filterIntegrationItems, formToMcpJson } from './integrations/utils';
import './PluginManagementView.css';
import './IntegrationsView.css';
import './editor-layout.css';

function secureFieldNames(form: IntegrationViewModel | undefined): string[] {
  return [
    ...(form?.secureArgumentNames ?? form?.secretEnvKeys ?? []),
    ...(form?.requiredEnvNames ?? []),
    ...Object.entries(form?.secretEnv ?? {})
      .filter(([, value]) => value !== '')
      .map(([name]) => name),
  ].filter((name) => !form?.removeSecretEnvKeys?.includes(name));
}

function fields(form: IntegrationViewModel | undefined) {
  return {
    displayName: form?.displayName,
    description: form?.description,
    transport: form?.transport,
    command: form?.command,
    args: form?.args,
    endpoint: form?.endpoint,
    env: form?.env,
    secretEnv: form?.secretEnv,
    removeSecretEnvKeys: form?.removeSecretEnvKeys,
    oauthClient: form?.oauthClient,
    contentTrust: form?.contentTrust,
    trustReadOnlyHints: form?.trustReadOnlyHints,
    untrustedContentPermissions: form?.untrustedContentPermissions,
  };
}

export function IntegrationsView({
  basePath = '/customize/tools',
  selection,
  onDirtyChange,
}: {
  basePath?: string;
  selection?: {
    selectedId: string | null;
    select: (id: string) => void;
    deselect: () => void;
    saved?: (id: string) => void;
  };
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const locale = useLocale();
  const list = useIntegrationsQuery();
  const agents = useAgents();
  const urlSelection = useUrlSelection(basePath);
  const { selectedId, select, deselect } = selection ?? urlSelection;
  const [restart, setRestart] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  function onLifecycle(id: string, result: IntegrationLifecycleResult) {
    setRestart((current) => ({
      ...current,
      [id]: result.restartRequired === true,
    }));
  }
  const servers = list.data ?? [];
  if (selectedId && selectedId !== 'new') {
    return (
      <ToolServerEditor
        key={selectedId}
        id={selectedId}
        summary={servers.find((server) => server.id === selectedId)}
        embedded={Boolean(selection)}
        restartRequired={restart[selectedId]}
        onLifecycle={(result) => onLifecycle(selectedId, result)}
        onClose={deselect}
        onDirtyChange={onDirtyChange}
      />
    );
  }

  const rows = filterIntegrationItems(servers, search);
  const added = rows.filter(({ server }) => !server.builtin);
  const builtIn = rows.filter(({ server }) => server.builtin);
  const renderRow = ({ id, name, icon, server }: (typeof rows)[number]) => (
    <ToolServerRow
      key={id}
      server={server}
      restartRequired={restart[id]}
      name={name}
      icon={icon}
      agents={agents}
      onOpen={() => select(id)}
      onResult={(result) => onLifecycle(id, result)}
    />
  );

  return (
    <div className="tool-server-list content-stack">
      <div className="content-stack">
        <section
          className="tool-server-flow"
          aria-label={locale.ui('How tool servers reach chats')}
        >
          <Tag>{locale.ui('Tool server')}</Tag>
          <span aria-hidden="true">→</span>
          <Tag>{locale.ui('Agents you give it to')}</Tag>
          <span aria-hidden="true">→</span>
          <Tag>{locale.ui('Their chats')}</Tag>
        </section>
        <p {...locale.textProps} className="page__subtitle">
          {locale.ui(
            'Add a tool server once. Agents you give it to can use it in new chats.',
          )}
        </p>
      </div>
      <input
        className="editor-input"
        type="search"
        aria-label={locale.ui('Search tool servers')}
        placeholder={locale.ui('Search tool servers…')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {list.error && (
        <ErrorState
          title={locale.ui("Couldn't load tool servers")}
          action={
            <Button {...locale.textProps} onClick={() => void list.refetch()}>
              {locale.ui('Retry')}
            </Button>
          }
        />
      )}
      {list.isLoading ? (
        <SkeletonList count={3} label={locale.ui('Loading tool servers')} />
      ) : servers.length === 0 && !list.error ? (
        <Empty label={locale.ui('No tool servers yet')} />
      ) : rows.length === 0 && search ? (
        <FilteredEmpty
          query={search}
          noun="tool servers"
          onClear={() => setSearch('')}
        />
      ) : (
        <>
          {added.length > 0 && (
            <PageGroup label={locale.ui('Added')}>
              <PageGroupList>{added.map(renderRow)}</PageGroupList>
            </PageGroup>
          )}
          {builtIn.length > 0 && (
            <PageGroup
              label={locale.ui('Built into Station')}
              description={locale.ui('Can be turned off, not removed.')}
            >
              <PageGroupList>{builtIn.map(renderRow)}</PageGroupList>
            </PageGroup>
          )}
        </>
      )}
      {selectedId === 'new' && (
        <AddToolServerDialog
          initialTab={
            new URLSearchParams(window.location.search).get('from') === 'own'
              ? 'own'
              : 'list'
          }
          onClose={deselect}
          onOpen={select}
        />
      )}
    </div>
  );
}

function ToolServerRow({
  server,
  name,
  icon,
  agents,
  restartRequired,
  onOpen,
  onResult,
}: {
  server: IntegrationViewModel;
  name: string;
  icon: React.ReactNode;
  agents: AgentData[];
  restartRequired?: boolean;
  onOpen: () => void;
  onResult: (result: IntegrationLifecycleResult) => void;
}) {
  const actions = useToolServerActions(server, onResult);
  const status = toolServerStatus({ ...server, restartRequired });
  const users = toolServerUsers(server.id, agents, server.enabled !== false);
  const action =
    status.action === 'Turn on'
      ? actions.toggle
      : status.action === 'Check now'
        ? actions.check
        : onOpen;
  return (
    <>
      <PageRow
        title={name}
        icon={icon}
        onSelect={onOpen}
        statusPlacement={status.action ? 'label' : 'aside'}
        description={
          status.reason
            ? status.reason.split('\n')[0].slice(0, 100)
            : server.description
        }
        status={
          actions.outcome ?? (
            <StatusChip tone={status.tone}>{status.label}</StatusChip>
          )
        }
        control={
          status.action && (
            <Button size="sm" onClick={action} disabled={actions.pending}>
              {status.action}
            </Button>
          )
        }
      >
        <p className="page-row__facts">
          {users.length
            ? users
                .slice(0, 2)
                .map((user) => user.name)
                .join(', ')
            : 'No agents yet'}
          {users.length > 2 && ` +${users.length - 2}`}
        </p>
      </PageRow>
      {actions.confirmation}
    </>
  );
}

function ToolServerEditor({
  id,
  summary,
  embedded,
  restartRequired,
  onLifecycle,
  onClose,
  onDirtyChange,
}: {
  id: string;
  summary?: IntegrationViewModel;
  embedded: boolean;
  restartRequired?: boolean;
  onLifecycle: (result: IntegrationLifecycleResult) => void;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const locale = useLocale();
  const detail = useIntegrationQuery(id);
  const previews = useFeaturePreviewsQuery();
  const [draft, setDraft] = useState<IntegrationViewModel>();
  const [disabledTools, setDisabledTools] = useState<string[]>();
  const [viewMode, setViewMode] = useState<'form' | 'raw'>('form');
  const [rawJson, setRawJson] = useState<string>();
  const [rawError, setRawError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [message, setMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const saved = detail.data;
  const launch =
    saved &&
    hideRefusedArguments(
      saved.args ?? [],
      secureFieldNames(saved),
      saved.command,
    );
  const savedLaunch = saved &&
    launch && {
      ...saved,
      env: undefined,
      secretEnv: undefined,
      ...(launch.hideCommand ? { command: undefined } : {}),
      ...(saved.args && { args: launch.args }),
      ...(launch.hiddenIndexes.length > 0 && {
        hiddenArgumentIndexes: [
          ...new Set([
            ...(saved.hiddenArgumentIndexes ?? []),
            ...launch.hiddenIndexes,
          ]),
        ],
      }),
    };
  const form = draft ?? savedLaunch;
  const server = {
    ...(form ?? { kind: 'mcp' as const, id }),
    ...summary,
    ...form,
    tools: summary?.tools,
  };
  const changedFields = fields(form);
  const baseline = fields(savedLaunch);
  const dirtyCount =
    Object.entries(changedFields).filter(
      ([key, value]) =>
        JSON.stringify(value) !==
        JSON.stringify(baseline[key as keyof typeof baseline]),
    ).length +
    Number(disabledTools !== undefined) +
    Number(rawJson !== undefined);
  const dirty = dirtyCount > 0;
  const { DiscardModal } = useUnsavedGuard(!embedded && dirty);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const save = useSaveIntegrationMutation();
  const secure = useSaveToolServerEnvironmentMutation();
  const apply = useApplyIntegrationToolsMutation();
  const remove = useDeleteIntegrationMutation();
  const renderPermission = useSetIntegrationRenderPermissionMutation();
  const actions = useToolServerActions(server, onLifecycle);
  const saving = save.isPending || secure.isPending || apply.isPending;

  function discard() {
    setDraft(undefined);
    setDisabledTools(undefined);
    setRawJson(undefined);
    setRawError(null);
    setMessage(null);
  }

  function fromRaw() {
    if (rawJson === undefined) return form;
    const parsed = extractPastedSecrets(rawJson, id, secureFieldNames(form));
    if (
      !('candidates' in parsed) ||
      parsed.candidates.length !== 1 ||
      parsed.candidates[0].draft.id !== id
    ) {
      setRawError(parsed.error ?? 'Enter one MCP config for this tool server.');
      setRawJson(undefined);
      return undefined;
    }
    const { draft: launch, secureValues } = parsed.candidates[0];
    const { displayName: _displayName, ...next } = launch;
    return {
      ...form,
      ...next,
      kind: form?.kind ?? 'mcp',
      secretEnv: { ...form?.secretEnv, ...secureValues },
    };
  }

  async function saveDraft() {
    const next = fromRaw();
    if (!next?.id || saving) return;
    const pending = disabledTools;
    const values = { ...next.env, ...next.secretEnv };
    const hasSecrets = Object.values(values).some(Boolean);
    const isLaunchField = (key: string) =>
      ['command', 'args', 'endpoint', 'transport'].includes(key);
    const changes = Object.entries(fields(next)).filter(
      ([key, value]) =>
        key !== 'secretEnv' &&
        key !== 'env' &&
        JSON.stringify(value) !==
          JSON.stringify(baseline[key as keyof typeof baseline]),
    );
    const changesAddress = changes.some(([key]) => isLaunchField(key));
    const problem =
      (changesAddress || hasSecrets) &&
      toolServerConfigIssue({
        ...next,
        secureEnvNames: secureFieldNames(next),
      });
    if (problem) {
      setMessage({
        type: 'error',
        text: configProblemMessage(problem, {
          ...next,
          secureEnvNames: secureFieldNames(next),
        }),
      });
      return;
    }
    setMessage(null);
    setRawJson(undefined);
    setDraft({ ...next, env: undefined, secretEnv: undefined });
    try {
      let turnedOff = false;
      if (hasSecrets) {
        if (!next.executionReview || !next.command)
          throw new Error('Review the saved launch before changing secrets');
        const result = await secure.mutateAsync({
          id,
          executionReview: next.executionReview,
          launch: changesAddress
            ? { command: next.command, args: next.args ?? [] }
            : undefined,
          removeKeys: next.removeSecretEnvKeys,
          values: Object.fromEntries(
            Object.entries(values).filter(([, value]) => value !== ''),
          ),
        });
        turnedOff = result.enabled === false;
      }
      const entries = hasSecrets
        ? changes.filter(
            ([key]) => !isLaunchField(key) && key !== 'removeSecretEnvKeys',
          )
        : changes;
      if (entries.length > 0) {
        const result = await save.mutateAsync({
          id: next.id,
          kind: next.kind,
          isNew: false,
          ...Object.fromEntries(entries),
        });
        turnedOff ||= result?.enabled === false;
      }
      setDraft(undefined);
      if (pending) {
        onLifecycle(await apply.mutateAsync({ id, disabledTools: pending }));
        setDisabledTools(undefined);
      }
      setMessage({
        type: 'success',
        text:
          saved?.enabled !== false && turnedOff
            ? 'Saved. It’s off until you turn it on again.'
            : 'Saved',
      });
    } catch {
      setMessage({
        type: 'error',
        text: 'Could not confirm the save. Review the saved settings before trying again.',
      });
    } finally {
      save.reset();
      secure.reset();
    }
  }

  async function moveHiddenArguments(moveArguments: MoveToolServerArgument[]) {
    if (!form?.executionReview || saving || dirty) return;
    try {
      const result = await secure.mutateAsync({
        id,
        executionReview: form.executionReview,
        moveArguments,
      });
      setDraft(undefined);
      setRawJson(undefined);
      setRawError(null);
      setMessage({
        type: 'success',
        text:
          result.enabled === false
            ? 'Saved. It’s off until you turn it on again.'
            : 'Saved',
      });
    } catch {
      setMessage({
        type: 'error',
        text: 'Could not move the hidden arguments. Review the saved settings and try again.',
      });
    } finally {
      secure.reset();
    }
  }

  if (!form) {
    return detail.error ? (
      <ErrorState
        title={locale.ui('Tool server unavailable')}
        action={
          <Button {...locale.textProps} onClick={() => void detail.refetch()}>
            {locale.ui('Retry')}
          </Button>
        }
      />
    ) : (
      <SkeletonList count={3} label={locale.ui('Loading tool server')} />
    );
  }
  return (
    <>
      <IntegrationEditorPanel
        editForm={server}
        isNew={false}
        locked={Boolean(form.plugin && !unlocked)}
        message={message}
        viewMode={viewMode}
        rawJson={rawJson ?? formToMcpJson(form)}
        rawError={rawError}
        dirtyCount={dirtyCount}
        onDiscard={discard}
        restartRequired={restartRequired}
        secretBindingRequireSave={dirty}
        savePending={saving}
        reconnectPending={actions.pending}
        pendingDisabledTools={disabledTools ?? form.disabledTools ?? []}
        onToggleEnabled={actions.toggle}
        onToggleTool={(name) => {
          const current = disabledTools ?? form.disabledTools ?? [];
          const toggled = current.includes(name)
            ? current.filter((item) => item !== name)
            : [...current, name];
          const unchanged =
            toggled.length === (form.disabledTools ?? []).length &&
            toggled.every((item) => form.disabledTools?.includes(item));
          setDisabledTools(unchanged ? undefined : toggled);
        }}
        renderAllowed={summary?.renderAllowed ?? true}
        renderPermPending={renderPermission.isPending}
        onToggleRender={(allowRender) =>
          renderPermission.mutate({ serverId: id, allowRender })
        }
        onReconnect={actions.check}
        actionOutcome={actions.outcome}
        onDelete={() => setRemoveOpen(true)}
        argumentSecureNames={secureFieldNames(form)}
        onMoveHidden={
          !dirty && form.executionReview
            ? (moves) => void moveHiddenArguments(moves)
            : undefined
        }
        onReplaceArguments={() => {
          setDraft({ ...form, args: [], hiddenArgumentIndexes: undefined });
          setRawJson(undefined);
          setRawError(null);
        }}
        onSave={() => void saveDraft()}
        onSwitchToForm={() => {
          const next = fromRaw();
          if (!next) return;
          if (rawJson !== undefined) setDraft(next);
          setRawJson(undefined);
          setViewMode('form');
        }}
        onSwitchToRaw={() => {
          setRawError(null);
          setViewMode('raw');
        }}
        onRawPaste={(text) => {
          const parsed = extractPastedSecrets(text, id, secureFieldNames(form));
          if (
            !('candidates' in parsed) ||
            parsed.candidates.length !== 1 ||
            parsed.candidates[0].draft.id !== id
          ) {
            setRawError(
              parsed.error ?? 'Enter one MCP config for this tool server.',
            );
            setRawJson(undefined);
            setDraft(
              (current) => current && { ...current, secretEnv: undefined },
            );
            return;
          }
          const { secureValues } = parsed.candidates[0];
          setDraft({ ...form, secretEnv: secureValues });
          setRawJson(parsed.cleaned);
          setRawError(null);
        }}
        onRawJsonChange={(next) => {
          setDraft(form);
          setRawJson(next === formToMcpJson(form) ? undefined : next);
          setRawError(null);
        }}
        onUpdate={(update) => setDraft(update(form))}
        onUnlock={() => setUnlocked(true)}
        trustControlsEnabled={previews.data?.some(
          (preview) =>
            preview.id === 'integration-content-trust' && preview.enabled,
        )}
      />
      {actions.confirmation}
      {removeOpen && (
        <DeleteIntegrationModal
          integrationName={form.displayName || id}
          onCancel={() => setRemoveOpen(false)}
          onConfirm={() => {
            setRemoveOpen(false);
            remove.mutate(id, {
              onSuccess: onClose,
              onError: () =>
                setMessage({
                  type: 'error',
                  text: 'Could not remove the tool server.',
                }),
            });
          }}
        />
      )}
      <DiscardModal />
    </>
  );
}
