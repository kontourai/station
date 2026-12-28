import { TOOL_SERVER_CHANGED_CODE } from '@kontourai/station-contracts/tool';
import {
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
import { ChangedElsewhereLine } from '../components/ChangedElsewhere';
import { ReplaceNewerDialog } from '../components/modals/ReplaceNewerDialog';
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
import { toolServerUsers } from '../lib/agentAttachments';
import { rebaseDraft } from '../lib/rebase-draft';
import { AddToolServerDialog } from './integrations/AddToolServerDialog';
import { DeleteIntegrationModal } from './integrations/DeleteIntegrationModal';
import { IntegrationEditorPanel } from './integrations/IntegrationEditorPanel';
import {
  configProblemMessage,
  extractPastedSecrets,
} from './integrations/pastedSecrets';
import {
  EDITED_FIELDS,
  editableVersion,
  FIELD_LABEL,
  fields,
  fieldText,
  secureFieldNames,
} from './integrations/toolServerDraft';
import { toolServerStatus } from './integrations/toolServerStatus';
import { useToolServerActions } from './integrations/useToolServerActions';
import { filterIntegrationItems, formToMcpJson } from './integrations/utils';
import './PluginManagementView.css';
import './IntegrationsView.css';
import './editor-layout.css';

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
          aria-label="How tool servers reach chats"
        >
          <Tag>Tool server</Tag>
          <span aria-hidden="true">→</span>
          <Tag>Agents you give it to</Tag>
          <span aria-hidden="true">→</span>
          <Tag>Their chats</Tag>
        </section>
        <p className="page__subtitle">
          Add a tool server once. Agents you give it to can use it in new chats.
        </p>
      </div>
      <input
        className="editor-input"
        type="search"
        aria-label="Search tool servers"
        placeholder="Search tool servers…"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {list.error && (
        <ErrorState
          title="Couldn't load tool servers"
          action={<Button onClick={() => void list.refetch()}>Retry</Button>}
        />
      )}
      {list.isLoading ? (
        <SkeletonList count={3} label="Loading tool servers" />
      ) : servers.length === 0 && !list.error ? (
        <Empty label="No tool servers yet" />
      ) : rows.length === 0 && search ? (
        <FilteredEmpty
          query={search}
          noun="tool servers"
          onClear={() => setSearch('')}
        />
      ) : (
        <>
          {added.length > 0 && (
            <PageGroup label="Added">
              <PageGroupList>{added.map(renderRow)}</PageGroupList>
            </PageGroup>
          )}
          {builtIn.length > 0 && (
            <PageGroup
              label="Built into Station"
              description="Can be turned off, not removed."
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
          initialEntry={
            new URLSearchParams(window.location.search).get('add') ?? undefined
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
  const detail = useIntegrationQuery(id);
  const previews = useFeaturePreviewsQuery();
  // What the person edited, and the saved version they edited it from.
  const [draft, setDraftVersions] = useState<{
    base: IntegrationViewModel;
    values: IntegrationViewModel;
  }>();
  // Untouched tools keep following the latest read.
  const [toolChoices, setToolChoices] = useState<Record<string, boolean>>({});
  const [comparing, setComparing] = useState(false);
  const [writing, setWriting] = useState(false);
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
  const savedLaunch = saved && editableVersion(saved);
  const rebased =
    draft &&
    savedLaunch &&
    rebaseDraft<IntegrationViewModel>({
      base: draft.base,
      draft: draft.values,
      saved: savedLaunch,
      fields: EDITED_FIELDS,
    });
  const form: IntegrationViewModel | undefined =
    draft && rebased
      ? {
          ...rebased.values,
          // A secret is typed for the launch that was on screen. If that
          // changed, the server refuses it against this older review.
          executionReview: draft.base.executionReview,
          hiddenArgumentIndexes: (rebased.touched.includes('args')
            ? draft.values
            : rebased.values
          ).hiddenArgumentIndexes,
        }
      : savedLaunch;
  const conflicts = rebased?.conflicts ?? [];
  const savedDisabled = saved?.disabledTools ?? [];
  const pendingDisabled = [
    ...savedDisabled.filter((name) => toolChoices[name] !== false),
    ...Object.keys(toolChoices).filter(
      (name) => toolChoices[name] && !savedDisabled.includes(name),
    ),
  ];
  const toolsChanged =
    pendingDisabled.length !== savedDisabled.length ||
    pendingDisabled.some((name) => !savedDisabled.includes(name));
  /** Records an edit made to what the form shows now. */
  function setDraft(values: IntegrationViewModel | undefined) {
    if (!values || !savedLaunch) {
      setDraftVersions(undefined);
      return;
    }
    const base: IntegrationViewModel = {
      ...savedLaunch,
      executionReview:
        draft?.base.executionReview ?? savedLaunch.executionReview,
    };
    // A field already touched keeps the version it was edited from, so a
    // conflict in it is not forgotten by the next keystroke elsewhere.
    for (const field of rebased?.touched ?? [])
      Object.assign(base, { [field]: draft?.base[field] });
    setDraftVersions({ base, values });
  }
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
    Number(toolsChanged) +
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
  const saving =
    writing || save.isPending || secure.isPending || apply.isPending;

  function discard() {
    setDraft(undefined);
    setToolChoices({});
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

  /** `accepted` is the draft of someone who chose to replace what is saved. */
  async function saveDraft(accepted?: IntegrationViewModel) {
    const edited = accepted ?? fromRaw();
    if (!edited?.id || saving || !savedLaunch) return;
    // Raw JSON holds every field, touched or not, so it is compared with the
    // version it was opened from as well.
    const latest = rebaseDraft<IntegrationViewModel>({
      base: (!accepted && draft?.base) || savedLaunch,
      draft: edited,
      saved: savedLaunch,
      fields: EDITED_FIELDS,
    });
    if (latest.conflicts.length > 0) {
      // Saving now would replace a version this person has not seen.
      if (rawJson !== undefined) {
        setDraftVersions({ base: draft?.base ?? savedLaunch, values: edited });
        setRawJson(undefined);
      }
      setComparing(true);
      return;
    }
    const next: IntegrationViewModel = {
      ...latest.values,
      id: edited.id,
      executionReview: edited.executionReview,
    };
    const pending = toolsChanged ? pendingDisabled : undefined;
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
    setWriting(true);
    setDraftVersions({
      base: savedLaunch,
      values: { ...next, env: undefined, secretEnv: undefined },
    });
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
        const write = (expectedRevision?: string) =>
          save.mutateAsync({
            id: next.id,
            kind: next.kind,
            isNew: false,
            expectedRevision,
            ...Object.fromEntries(entries),
          });
        // A confirmed refusal wrote nothing. Only reapply our edited fields
        // if none of them changed in the meantime.
        const writeOnLatest = async () => {
          const fresh = await detail.refetch();
          if (fresh.error || !fresh.data?.revision)
            throw new Error('Missing tool server revision');
          const current = editableVersion(fresh.data);
          const both = rebaseDraft({
            base: savedLaunch,
            draft: next,
            saved: current,
            fields: EDITED_FIELDS,
          }).conflicts;
          if (entries.some(([key]) => both.some((field) => field === key))) {
            setComparing(true);
            return false;
          }
          const result = await write(current.revision);
          turnedOff ||= result?.enabled === false;
          return true;
        };
        if (hasSecrets) {
          if (!(await writeOnLatest())) return;
        } else {
          try {
            const result = await write(savedLaunch.revision);
            turnedOff ||= result?.enabled === false;
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                'code' in error &&
                error.code === TOOL_SERVER_CHANGED_CODE
              )
            )
              throw error;
            if (!(await writeOnLatest())) return;
          }
        }
      }
      setDraft(undefined);
      if (pending) {
        onLifecycle(await apply.mutateAsync({ id, disabledTools: pending }));
        setToolChoices({});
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
      setWriting(false);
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
        title="Tool server unavailable"
        action={<Button onClick={() => void detail.refetch()}>Retry</Button>}
      />
    ) : (
      <SkeletonList count={3} label="Loading tool server" />
    );
  }
  return (
    <>
      <IntegrationEditorPanel
        editForm={server}
        isNew={false}
        locked={saving || Boolean(form.plugin && !unlocked)}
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
        pendingDisabledTools={pendingDisabled}
        changedElsewhere={
          conflicts.length > 0 && (
            <ChangedElsewhereLine
              thing="This tool server"
              onCompare={() => setComparing(true)}
            />
          )
        }
        onToggleEnabled={actions.toggle}
        onToggleTool={(name) =>
          setToolChoices((current) => {
            const choices = { ...current };
            const disabled = !pendingDisabled.includes(name);
            if (disabled === savedDisabled.includes(name)) delete choices[name];
            else choices[name] = disabled;
            return choices;
          })
        }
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
          if (rawJson !== undefined && savedLaunch)
            setDraftVersions({
              base: draft?.base ?? savedLaunch,
              values: next,
            });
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
            if (draft) setDraft({ ...form, secretEnv: undefined });
            return;
          }
          const { secureValues } = parsed.candidates[0];
          setDraft({ ...form, secretEnv: secureValues });
          setRawJson(parsed.cleaned);
          setRawError(null);
        }}
        onRawJsonChange={(next) => {
          if (rawJson === undefined) setDraft(form);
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
      {savedLaunch && (
        <ReplaceNewerDialog
          isOpen={comparing && conflicts.length > 0}
          what="settings"
          newer={conflicts.map((field) => ({
            label: FIELD_LABEL[field as keyof typeof FIELD_LABEL],
            yours: fieldText(form[field]),
            text: fieldText(savedLaunch[field]),
          }))}
          onReplace={() => {
            setComparing(false);
            void saveDraft(form);
          }}
          onUseNewer={() => {
            const values = { ...form };
            for (const field of conflicts)
              Object.assign(values, { [field]: savedLaunch[field] });
            setDraftVersions({ base: savedLaunch, values });
            setComparing(false);
          }}
          onGoBack={() => setComparing(false)}
        />
      )}
      <DiscardModal />
    </>
  );
}
