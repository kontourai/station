import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { RegistryItem } from '@kontourai/station-contracts/catalog';
import {
  classifyToolServerLaunch,
  isReservedNewToolServerId,
  secureReferenceNames,
  toolServerArgumentSuggestions,
  toolServerConfigIssue,
} from '@kontourai/station-contracts/tool-server-arguments';
import {
  type IntegrationViewModel,
  useAddReviewedRegistryToolServerMutation,
  useAddReviewedToolServerMutation,
  useIntegrationQuery,
  useReconnectIntegrationMutation,
  useRegistryItemsQuery,
  useReviewedRegistryToolServerQuery,
  useSaveToolServerEnvironmentMutation,
  useSetIntegrationEnabledMutation,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useId, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { PageCallout } from '../../components/PageCallout';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { MarketplaceSources } from '../../components/registry/MarketplaceSources';
import {
  McpQualificationBadge,
  RegistryMcpServerFacts,
} from '../../components/registry/RegistryMcpServerFacts';
import { StatusChip } from '../../components/StatusChip';
import { Empty, ErrorState, SkeletonList } from '../../components/state';
import { Tabs, tabElementId, tabPanelElementId } from '../../components/Tabs';
import { ArgumentsField } from './ArgumentsField';
import { GiveToAgentsPicker } from './GiveToAgentsPicker';
import { IntegrationEnvironment } from './IntegrationEnvironment';
import { OAuthClientSecretBinding } from './OAuthClientSection';
import {
  CONFIG_MESSAGES,
  configProblemMessage,
  extractPastedSecrets,
  type PastedServer,
} from './pastedSecrets';
import { toolServerStatus } from './toolServerStatus';
import { localToolServerNotice } from './useToolServerActions';
import '../../components/Segmented.css';

const tabs = [
  { key: 'list', label: 'From the list' },
  { key: 'own', label: 'Your own' },
] as const;
const EMPTY: IntegrationViewModel = {
  id: '',
  kind: 'mcp',
  transport: 'stdio',
  displayName: '',
};

export function AddToolServerDialog({
  initialTab,
  onClose,
  onOpen,
}: {
  initialTab: 'list' | 'own';
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const tabId = useId();
  const serverChoiceId = useId();
  const transportId = useId();
  const pasteIssueId = useId();
  const reservedIdIssueId = useId();
  const [mode, setMode] = useState<'paste' | 'form'>('paste');
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [entry, setEntry] = useState<RegistryItem>();
  const [clientId, setClientId] = useState('');
  const [issuer, setIssuer] = useState('');
  const [manual, setManual] = useState(EMPTY);
  const [candidates, setCandidates] = useState<PastedServer[]>([]);
  const [chosen, setChosen] = useState('');
  const [cleaned, setCleaned] = useState('');
  const [movedNames, setMovedNames] = useState<string[]>([]);
  const [pasteIssue, setPasteIssue] = useState<string>();
  const [error, setError] = useState<string>();
  const [added, setAdded] = useState<IntegrationViewModel>();
  const [giving, setGiving] = useState(false);
  const paste = useRef<HTMLTextAreaElement>(null);
  const registry = useRegistryItemsQuery<RegistryItem>('integrations', {
    enabled: tab === 'list',
  });
  const review = useReviewedRegistryToolServerQuery(
    entry?.id,
    entry?.toolOrigin?.registryId,
  );
  const create = useAddReviewedToolServerMutation();
  const install = useAddReviewedRegistryToolServerMutation();
  const environment = useSaveToolServerEnvironmentMutation();
  const check = useReconnectIntegrationMutation();
  const enable = useSetIntegrationEnabledMutation();
  const secureValues = Object.fromEntries(
    Object.entries(manual.secretEnv ?? {}).filter(([, value]) => value !== ''),
  );
  const secureEnvNames = Object.keys(secureValues);
  const manualInput = { ...manual, secureEnvNames };
  const manualIssue = toolServerConfigIssue(manualInput);
  // #6655: a new tool server may not take a reserved id (`status`).
  const reservedId = Boolean(manual.id) && isReservedNewToolServerId(manual.id);
  const refusal =
    manualIssue === 'arguments'
      ? classifyToolServerLaunch(manualInput).refusal
      : undefined;
  const activeSuggestions = candidates.find(
    ({ draft }) => draft.id === chosen,
  )?.suggestions;
  const own = tab === 'own';
  const local = own
    ? manual.transport === 'stdio' &&
      (mode === 'form' ||
        Boolean(chosen) ||
        (candidates.length > 0 &&
          candidates.every(({ draft }) => draft.transport === 'stdio')))
    : review.data?.execution.transport === 'stdio';
  const [working, setWorking] = useState(false);
  const pending = working || enable.isPending;
  const ready = own
    ? Boolean(
        manual.id &&
          manual.displayName &&
          !manualIssue &&
          !reservedId &&
          (mode === 'form' || (cleaned && candidates.length && chosen)),
      )
    : Boolean(review.data && !review.isFetching);
  const steps = [
    { key: 'paste', label: 'Paste a config' },
    { key: 'form', label: 'Fill in a form' },
  ];

  function readPaste(value: string) {
    setCandidates([]);
    setChosen('');
    setCleaned('');
    setMovedNames([]);
    setManual(EMPTY);
    setPasteIssue(undefined);
    setError(undefined);
    if (paste.current) paste.current.value = '';
    const endpoint = value.trim();
    if (/^https?:\/\//i.test(endpoint)) {
      const draft = {
        ...EMPTY,
        transport: 'streamable-http' as const,
        endpoint,
      };
      if (/\s/.test(endpoint) || toolServerConfigIssue(draft)) {
        setPasteIssue(CONFIG_MESSAGES.address);
        return;
      }
      setManual(draft);
      setMode('form');
      return;
    }
    const parsed = extractPastedSecrets(value, 'tool-server');
    if (!('candidates' in parsed)) {
      setPasteIssue(parsed.error);
      return;
    }
    setCandidates(parsed.candidates);
    setCleaned(parsed.cleaned);
    if (parsed.candidates.length === 1) pick(parsed.candidates[0]);
  }

  function pick(candidate: PastedServer) {
    setChosen(candidate.draft.id);
    setManual({
      kind: 'mcp',
      ...candidate.draft,
      secretEnv: candidate.secureValues,
    });
    setMovedNames(Object.keys(candidate.secureValues));
  }

  function clearInputs() {
    setPasteIssue(undefined);
    setManual(EMPTY);
    setCandidates([]);
    setChosen('');
    setCleaned('');
    setMovedNames([]);
    setClientId('');
    setIssuer('');
    if (paste.current) paste.current.value = '';
  }

  function moveArgument(args: string[], name: string, value: string) {
    setManual({
      ...manual,
      args,
      secretEnv: { ...manual.secretEnv, [name]: value },
    });
    if (mode !== 'paste') return;
    const key = chosen || 'tool-server';
    const preview = JSON.parse(cleaned);
    preview.mcpServers[key].args = args;
    preview.mcpServers[key].env = {
      ...preview.mcpServers[key].env,
      [name]: '${' + name + '}',
    };
    setCleaned(JSON.stringify(preview, null, 2));
    setMovedNames([...movedNames, name]);
    setCandidates((items) =>
      items.map((item) =>
        item.draft.id === chosen
          ? {
              draft: { ...item.draft, args },
              secureValues: { ...item.secureValues, [name]: value },
              suggestions: toolServerArgumentSuggestions(args, [
                ...secureEnvNames,
                name,
              ]),
            }
          : item,
      ),
    );
  }

  async function addAndCheck() {
    if (!ready || working) return;
    const catalogue =
      entry && review.data && entry.toolOrigin?.registryId
        ? {
            id: entry.id,
            source: entry.toolOrigin.registryId,
            revision: review.data.revision,
            clientId,
            issuer,
          }
        : undefined;
    const { id, displayName, transport, command, args, endpoint } = manual;
    const secureArgumentNames = secureReferenceNames(args ?? []).filter(
      (name) => secureEnvNames.includes(name),
    );
    setWorking(true);
    setError(undefined);
    setManual((current) => ({
      ...current,
      secretEnv: Object.fromEntries(
        Object.keys(current.secretEnv ?? {}).map((name) => [name, '']),
      ),
    }));
    setCandidates((current) =>
      current.map(({ draft, secureValues, suggestions }) => ({
        draft,
        suggestions,
        secureValues: Object.fromEntries(
          Object.keys(secureValues).map((name) => [name, '']),
        ),
      })),
    );
    try {
      if (!own && !catalogue) return;
      let saved = catalogue
        ? await install.mutateAsync(catalogue)
        : await create.mutateAsync({
            id,
            displayName: displayName ?? id,
            transport,
            command,
            args,
            ...(secureArgumentNames.length ? { secureArgumentNames } : {}),
            endpoint,
          });
      const hasSecureValues = Object.keys(secureValues).length > 0;
      setAdded(
        hasSecureValues ? { ...saved, executionReview: undefined } : saved,
      );
      if (!saved.executionReview) throw new Error('Missing saved review');
      if (hasSecureValues) {
        saved = await environment.mutateAsync({
          id: saved.id,
          executionReview: saved.executionReview,
          values: secureValues,
        });
        setAdded(saved);
      }
      if (!saved.executionReview) throw new Error('Missing saved review');
      const checked = await check.mutateAsync({
        id: saved.id,
        executionReview: saved.executionReview,
      });
      setAdded({ ...saved, ...checked, enabled: false });
      clearInputs();
    } catch {
      setError(
        'Could not finish adding and checking the tool server. Review the saved settings or check for a Station update.',
      );
    } finally {
      environment.reset();
      setWorking(false);
    }
  }

  async function turnOn(server: IntegrationViewModel) {
    setError(undefined);
    try {
      const result = await enable.mutateAsync({
        id: server.id,
        enabled: true,
        executionReview: server.executionReview,
      });
      setAdded({
        ...server,
        ...result,
        enabled: result.restartRequired ? false : result.enabled !== false,
      });
      if (result.restartRequired) setError('Restart Station to apply');
    } catch {
      setError('Could not confirm that the tool server turned on.');
    }
  }

  const configureClient =
    entry?.mcpServer &&
    ['pre-registered-required', 'token'].includes(entry.mcpServer.authMode);
  const installed = useIntegrationQuery(added?.id, {
    enabled: Boolean(configureClient) && Boolean(added) && !working,
  });
  const currentReview = configureClient
    ? installed.data?.executionReview
    : added?.executionReview;

  if (giving && added?.instanceId) {
    return (
      <GiveToAgentsPicker
        source={{
          id: added.id,
          instanceId: added.instanceId,
          name: added.displayName || added.id,
        }}
        onClose={onClose}
      />
    );
  }
  const action = local ? 'Add and run a check' : 'Add and check';
  const addedStatus = added && toolServerStatus(added);
  const nextAction =
    added && toolServerStatus({ ...added, enabled: true }).action;
  const needsAccount = nextAction === 'Sign in' || nextAction === 'Set up';

  return (
    <Dialog
      title="Add tool server"
      closeLabel="Close add tool server"
      onClose={onClose}
      dismissible={!pending}
      size="lg"
      panelClassName="tool-server-add"
      footer={
        added || own || entry || error ? (
          <div className="tool-server-add-footer">
            {error && (
              <ErrorState
                className="tool-server-add-footer__error"
                variant="compact"
                mark="glyph"
                title={error}
              />
            )}
            {added ? (
              <ActionRow
                overflowLabel="More tool server actions"
                overflow={[
                  {
                    key: 'open-settings',
                    label: 'Open settings',
                    disabled: pending,
                    onSelect: () => onOpen(added.id),
                  },
                ]}
                secondary={
                  <Button variant="ghost" disabled={pending} onClick={onClose}>
                    Not now
                  </Button>
                }
                primary={
                  added.enabled === false ? (
                    <Button
                      variant="primary"
                      pending={pending}
                      disabled={
                        working || installed.isFetching || !currentReview
                      }
                      onClick={() =>
                        void turnOn({
                          ...added,
                          executionReview: currentReview,
                        })
                      }
                    >
                      Turn on
                    </Button>
                  ) : needsAccount ? (
                    <Button variant="primary" onClick={() => onOpen(added.id)}>
                      {nextAction}
                    </Button>
                  ) : (
                    <Button
                      variant="primary"
                      disabled={!added.instanceId}
                      onClick={() => setGiving(true)}
                    >
                      Give it to agents
                    </Button>
                  )
                }
              />
            ) : (
              (own || entry) && (
                <ActionRow
                  className="tool-server-add-actions"
                  overflowLabel="More tool server actions"
                  secondary={
                    <Button disabled={pending} onClick={onClose}>
                      Cancel
                    </Button>
                  }
                  primary={
                    <Button
                      variant="primary"
                      pending={pending}
                      disabled={!ready}
                      onClick={() => void addAndCheck()}
                    >
                      {action}
                    </Button>
                  }
                />
              )
            )}
          </div>
        ) : undefined
      }
    >
      {added ? (
        <div className="content-stack">
          <h3 className="agent-editor__section-title">
            {added.displayName || added.id}
          </h3>
          {addedStatus && (
            <div className="page__meta-row">
              <StatusChip tone={addedStatus.tone}>
                {addedStatus.label}
              </StatusChip>
            </div>
          )}
          {added.enabled === false && (
            <p className="page__subtitle">
              {needsAccount
                ? nextAction === 'Sign in'
                  ? 'Turn it on, then sign in before adding it to agents.'
                  : 'Turn it on, then finish setup before adding it to agents.'
                : 'Turn it on before giving it to agents.'}
            </p>
          )}
          {local && added.enabled === false && (
            <PageCallout
              calloutId="local-tool-server"
              ariaLabel="Local program caution"
              tone="warning"
            >
              {localToolServerNotice()}
            </PageCallout>
          )}
          {configureClient && added.enabled === false && (
            <PageSection title="Sign-in" headingAs="h4" region>
              <p className="page__subtitle">
                The value stays with the selected secret store.
              </p>
              <OAuthClientSecretBinding
                integrationId={added.id}
                unavailable={working}
                issuerDeclared={Boolean(added.oauthClient?.issuer)}
              />
            </PageSection>
          )}
        </div>
      ) : (
        <>
          <Tabs
            id={tabId}
            items={tabs}
            activeKey={tab}
            aria-label="Tool server source"
            activation="automatic"
            onSelect={(key) => {
              clearInputs();
              setError(undefined);
              setEntry(undefined);
              setTab(key === 'own' ? 'own' : 'list');
            }}
          />
          <div
            className="content-stack"
            role="tabpanel"
            id={tabPanelElementId(tabId, tab)}
            aria-labelledby={tabElementId(tabId, tab)}
          >
            {own ? (
              <>
                <fieldset className="segmented">
                  <legend className="sr-only">Config entry method</legend>
                  {steps.map((step) => (
                    <button
                      key={step.key}
                      type="button"
                      className="segmented__option"
                      aria-pressed={mode === step.key}
                      onClick={() => {
                        clearInputs();
                        setError(undefined);
                        setMode(step.key === 'form' ? 'form' : 'paste');
                      }}
                    >
                      {step.label}
                    </button>
                  ))}
                </fieldset>
                {mode === 'paste' ? (
                  <>
                    <label className="editor-field">
                      <span className="editor-label">Config</span>
                      <textarea
                        ref={paste}
                        className="editor-textarea"
                        rows={cleaned ? 10 : undefined}
                        aria-describedby={pasteIssue ? pasteIssueId : undefined}
                        aria-invalid={pasteIssue ? true : undefined}
                        placeholder="Paste a server address or MCP JSON"
                        autoComplete="off"
                        spellCheck={false}
                        onChange={() => setPasteIssue(undefined)}
                        onPaste={(event) => {
                          event.preventDefault();
                          readPaste(event.clipboardData.getData('text/plain'));
                        }}
                        readOnly={Boolean(cleaned)}
                        key={cleaned ? 'reviewed' : 'source'}
                        value={cleaned || undefined}
                      />
                    </label>
                    {pasteIssue && (
                      <div id={pasteIssueId}>
                        <ErrorState
                          variant="compact"
                          mark="glyph"
                          title={pasteIssue}
                        />
                      </div>
                    )}
                    <ActionRow
                      primaryFirst
                      overflowLabel="More configuration actions"
                      primary={
                        cleaned ? (
                          <Button onClick={clearInputs}>Clear config</Button>
                        ) : (
                          <Button
                            onClick={() =>
                              readPaste(paste.current?.value ?? '')
                            }
                          >
                            Review config
                          </Button>
                        )
                      }
                    />
                    {candidates.length > 1 && (
                      <label className="editor-field" htmlFor={serverChoiceId}>
                        <span className="editor-label">Which one?</span>
                        <Select
                          id={serverChoiceId}
                          value={chosen}
                          onChange={(event) => {
                            const candidate = candidates.find(
                              (item) => item.draft.id === event.target.value,
                            );
                            if (candidate) pick(candidate);
                          }}
                        >
                          <option value="">Choose a server</option>
                          {candidates.map(({ draft }) => (
                            <option key={draft.id}>{draft.id}</option>
                          ))}
                        </Select>
                      </label>
                    )}
                    {Boolean(activeSuggestions?.length) && (
                      <ArgumentsField
                        args={manual.args}
                        secureNames={secureEnvNames}
                        disabled={pending}
                        onMove={moveArgument}
                      />
                    )}
                    {movedNames.length > 0 && (
                      <p className="page__subtitle">
                        Moved {movedNames.length}{' '}
                        {movedNames.length === 1 ? 'secret' : 'secrets'} to
                        secure fields: {movedNames.join(', ')}.
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <label className="editor-field">
                      <span className="editor-label">Name</span>
                      <input
                        className="editor-input"
                        aria-describedby={
                          reservedId ? reservedIdIssueId : undefined
                        }
                        aria-invalid={reservedId ? true : undefined}
                        value={manual.displayName ?? ''}
                        onChange={(event) => {
                          const displayName = event.target.value;
                          const id = displayName
                            .toLowerCase()
                            .trim()
                            .replace(/[^a-z0-9-]+/g, '-');
                          setManual((current) => ({
                            ...current,
                            displayName,
                            id,
                          }));
                        }}
                      />
                    </label>
                    {reservedId && (
                      <div id={reservedIdIssueId}>
                        <ErrorState
                          variant="compact"
                          mark="glyph"
                          title={`Choose another name. “${manual.id}” is reserved for a Station route.`}
                        />
                      </div>
                    )}
                    <label className="editor-field" htmlFor={transportId}>
                      <span className="editor-label">Where it runs</span>
                      <Select
                        id={transportId}
                        value={manual.transport}
                        onChange={(event) => {
                          const transport =
                            event.target.value === 'stdio'
                              ? 'stdio'
                              : 'streamable-http';
                          setManual((current) => ({
                            ...EMPTY,
                            id: current.id,
                            displayName: current.displayName,
                            transport,
                          }));
                        }}
                      >
                        <option value="stdio">
                          {`Runs ${currentDeviceNoun().onStationComputer}`}
                        </option>
                        <option value="streamable-http">On the web</option>
                      </Select>
                    </label>
                    {local ? (
                      <>
                        <label className="editor-field">
                          <span className="editor-label">Command</span>
                          <input
                            className="editor-input"
                            value={manual.command ?? ''}
                            onChange={(event) =>
                              setManual({
                                ...manual,
                                command: event.target.value,
                              })
                            }
                          />
                        </label>
                        <ArgumentsField
                          args={manual.args}
                          secureNames={secureEnvNames}
                          refusal={refusal}
                          disabled={pending}
                          onChange={(args) => setManual({ ...manual, args })}
                          onMove={moveArgument}
                        />
                      </>
                    ) : (
                      <label className="editor-field">
                        <span className="editor-label">Address</span>
                        <input
                          className="editor-input"
                          type="url"
                          value={manual.endpoint ?? ''}
                          onChange={(event) =>
                            setManual({
                              ...manual,
                              endpoint: event.target.value,
                            })
                          }
                        />
                      </label>
                    )}
                    {!local && (
                      <p className="page__subtitle">
                        The address is saved with the tool server’s settings.
                        Keep secrets out of it and use sign-in.
                      </p>
                    )}
                  </>
                )}
                {local && (mode === 'form' || chosen) && (
                  <IntegrationEnvironment
                    form={manual}
                    locked={pending}
                    onUpdate={setManual}
                  />
                )}
                {(manual.command || manual.endpoint) &&
                  manualIssue &&
                  !(refusal && refusal.index >= 0) && (
                    <p className="editor-error" role="status">
                      {configProblemMessage(manualIssue, manualInput)}
                    </p>
                  )}
              </>
            ) : entry ? (
              <>
                <ActionRow
                  primaryFirst
                  overflowLabel="More catalogue actions"
                  secondary={
                    <Button
                      variant="ghost"
                      onClick={() => {
                        clearInputs();
                        setEntry(undefined);
                      }}
                    >
                      ← Back to the list
                    </Button>
                  }
                />
                <h3 className="agent-editor__section-title">
                  {entry.displayName || entry.id}
                </h3>
                <PageSection title="About" headingAs="h4">
                  <p className="page__subtitle">{entry.description}</p>
                  {entry.mcpServer && (
                    <RegistryMcpServerFacts
                      listing={entry.mcpServer}
                      installed={false}
                      hideInstallHint
                    />
                  )}
                  {review.isLoading && (
                    <SkeletonList
                      count={1}
                      label="Loading the reviewed address"
                    />
                  )}
                  {review.isError && (
                    <ErrorState
                      title="Could not review this tool server"
                      action={
                        <Button onClick={() => void review.refetch()}>
                          Review again
                        </Button>
                      }
                    />
                  )}
                  {review.data && (
                    <dl className="page-facts">
                      {review.data.execution.endpoint && (
                        <>
                          <dt>Address</dt>
                          <dd>{review.data.execution.endpoint}</dd>
                        </>
                      )}
                      {local && (
                        <>
                          <dt>Runs</dt>
                          <dd>
                            <code>
                              {[
                                review.data.execution.command,
                                ...(review.data.execution.args ?? []),
                              ].join(' ')}
                            </code>
                          </dd>
                        </>
                      )}
                    </dl>
                  )}
                </PageSection>
                {configureClient && (
                  <PageSection
                    title="Sign-in"
                    bodyClassName="content-stack"
                    headingAs="h4"
                  >
                    <label className="editor-field">
                      <span className="editor-label">Authorization server</span>
                      <input
                        className="editor-input"
                        type="url"
                        autoComplete="off"
                        value={issuer}
                        onChange={(event) => setIssuer(event.target.value)}
                      />
                    </label>
                    <label className="editor-field">
                      <span className="editor-label">Client ID</span>
                      <input
                        className="editor-input"
                        type="password"
                        autoComplete="new-password"
                        value={clientId}
                        onChange={(event) => setClientId(event.target.value)}
                      />
                    </label>
                    <p className="page__subtitle">
                      You can link a client secret after adding the server. The
                      value stays with the selected secret store.
                    </p>
                  </PageSection>
                )}
              </>
            ) : (
              <>
                <input
                  type="search"
                  className="editor-input"
                  placeholder="Search tool servers…"
                  aria-label="Search tool servers"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <MarketplaceSources
                  kinds={['integrations']}
                  selected={source}
                  onSelect={setSource}
                  manage="dialog"
                  pathsInOptions={false}
                />
                {registry.isLoading ? (
                  <SkeletonList
                    count={3}
                    label="Loading the tool server list"
                  />
                ) : registry.error ? (
                  <ErrorState
                    title="Couldn't load the tool server list"
                    action={
                      <Button onClick={() => void registry.refetch()}>
                        Retry
                      </Button>
                    }
                  />
                ) : (
                  <div>
                    {(registry.data ?? [])
                      .filter(
                        (item) =>
                          (!source ||
                            source === 'all' ||
                            item.toolOrigin?.registryId === source) &&
                          (item.displayName || item.id)
                            .toLowerCase()
                            .includes(search.toLowerCase()),
                      )
                      .map((item) => {
                        const blocked =
                          item.mcpServer?.qualification.state === 'blocked' ||
                          Boolean(item.mcpServer?.unavailable.length);
                        return (
                          <PageRow
                            key={item.id}
                            title={item.displayName || item.id}
                            status={
                              item.mcpServer ? (
                                <McpQualificationBadge
                                  listing={item.mcpServer}
                                />
                              ) : (
                                <StatusChip tone="neutral">
                                  Not checked by Station
                                </StatusChip>
                              )
                            }
                            description={
                              blocked
                                ? item.mcpServer?.qualification.summary
                                : item.description
                            }
                            onSelect={
                              blocked ||
                              !item.toolOrigin?.registryId ||
                              item.installed
                                ? undefined
                                : () => setEntry(item)
                            }
                          />
                        );
                      })}
                    {registry.data?.length === 0 && (
                      <Empty label="Try a different source" />
                    )}
                  </div>
                )}
              </>
            )}
            {(own || entry) && (
              <>
                <p className="page__subtitle">
                  Starts turned off. Station checks it, then you choose agents.
                </p>
                {local && (
                  <PageCallout
                    calloutId="local-tool-server"
                    ariaLabel="Local program caution"
                    tone="warning"
                  >
                    {localToolServerNotice()}
                  </PageCallout>
                )}
              </>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}
