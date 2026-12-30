import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import type { ACPPublicRegistrySourceStatus } from '@kontourai/station-contracts/acp';
import { engineId as toEngineId } from '@kontourai/station-contracts/agent-identity';
import type { AgentConnectionView as AgentConnectionViewData } from '@kontourai/station-contracts/tool';
import {
  useConnectAndMaterializeEngineMutation,
  useMaterializeEngineAgentMutation,
  useSaveAgentConnectionMutation,
} from '@kontourai/station-sdk';
import { Field, Input } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../components/ActionRow';
import { ACPConnectionSetupPanel } from '../components/acp-connections/ACPConnectionSetupPanel';
import { ConnectionIcon } from '../components/acp-connections/ConnectionIcon';
import { EngineStepHeader } from '../components/acp-connections/EngineStepHeader';
import { useACPConnectionSetupOwner } from '../components/acp-connections/useACPConnectionSetupOwner';
import { useStartChatWithEngine } from '../components/acp-connections/useStartChatWithEngine';
import { ACP_SLOW_LABEL } from '../components/acp-connections/utils';
import { Button } from '../components/Button';
import { NativeEngineInstall } from '../components/engine-install/NativeEngineInstall';
import { PublicRegistrySourceLine } from '../components/engine-install/PublicRegistry';
import { registryEntryDiscovery } from '../components/engine-install/registryEntryDiscovery';
import { EngineAccountSignInSheet } from '../components/engine-sign-in/EngineAccountSignInSheet';
import { SIGN_IN_COMMANDS } from '../components/home/found-engines';
import { hostLabel } from '../components/host-action/host-action-copy';
import { InlineLink } from '../components/InlineLink';
import { BrandIcon } from '../components/icons/BrandIcon';
import { PageGroup, PageGroupList } from '../components/PageGroup';
import { PageRow } from '../components/PageRow';
import {
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonBlock,
} from '../components/state';
import { Tag } from '../components/Tag';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  type ACPConnectionInfo,
  type ACPConnectionRegistryEntry,
  useACPPublicRegistrySource,
} from '../hooks/useACPConnections';
import { useDevicePresentation } from '../hooks/useDevicePresentation';
import { computerName } from '../utils/computerName';
import { connectionEngineId } from '../utils/execution';
import { joinNames } from '../utils/joinNames';
import {
  describeEngineProbeFailure,
  describeEngineSetupFailure,
  describeStationFailure,
} from '../utils/stationFailure';
import { resolveProviderPresentation } from './provider-settings/providerCatalog';
import './page-layout.css';
import './EngineAddFlow.css';

/** A catalogue choice opens setup; a saved engine opens its retry check. */
export type EngineAddChoice =
  | { kind: 'native'; connection: AgentConnectionViewData }
  | { kind: 'command'; entry: ACPConnectionRegistryEntry }
  | { kind: 'custom' }
  /** A saved engine that never connected: check it again from its saved setup. */
  | { kind: 'recheck'; connection: ACPConnectionInfo; custom: boolean };

/**
 * A saved connection whose engine never registered (a failed first add).
 * Only a custom one's setup can be edited; a built-in one is checked again or
 * removed.
 */
export interface NotConnectedEngine {
  connection: ACPConnectionInfo;
  custom: boolean;
}

function nativePresentation(connection: AgentConnectionViewData) {
  return resolveProviderPresentation({
    id: connection.id,
    kind: 'agent',
    type: connection.type,
    name: connection.name,
    enabled: connection.enabled,
    status: connection.status,
    prerequisites: connection.prerequisites,
    readinessEvidence: connection.readinessEvidence,
    setup: connection.setup,
    description: connection.description,
    href: '',
  });
}

/** A native engine Station can add now: found on this computer. */
function isFoundNative(connection: AgentConnectionViewData): boolean {
  return (
    connection.setup.detected ||
    connection.prerequisites.some(
      (row) => row.id.endsWith('-cli') && row.status === 'installed',
    )
  );
}

/** What a row says about an engine's sign-in: its own, when the entry names one. */
function entryFacts(entry: ACPConnectionRegistryEntry): string {
  const listing = entry.publicRegistry;
  if (listing && !listing.hostLaunch)
    return (
      listing.unavailableReason ??
      `It can't run ${currentDeviceNoun().onStationComputer}.`
    );
  if (listing)
    return [
      listing.version ? `Version ${listing.version}` : null,
      listing.publishers.length > 0
        ? `by ${listing.publishers.join(', ')}`
        : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return entry.description ?? (entry.auth ? 'Its own sign-in' : '');
}

/** What a found engine says about itself: its version where it reports one, and that it signs in on its own. */
function foundFacts(entry: ACPConnectionRegistryEntry): string {
  const version = entry.publicRegistry?.version;
  return version ? `Version ${version} · its own sign-in` : 'Its own sign-in';
}

const accessChanged = 'Your access changed. Reopen the engine list.';

// Per-call callbacks detach when setup closes. A saved connection may still
// need an explicit Add receipt before it belongs to the operator.
function useAddNativeEngine({
  onSuccess,
  onError: failed,
}: {
  onSuccess: (saved: AgentConnectionViewData) => void;
  onError: (words: string, connection: AgentConnectionViewData) => void;
}) {
  const scope = useHostRequestAuthorityScope();
  const save = useSaveAgentConnectionMutation({ requestScope: scope });
  const claim = useMaterializeEngineAgentMutation({ requestScope: scope });
  return (connection: AgentConnectionViewData) => {
    if (!scope?.isCurrent()) return failed(accessChanged, connection);
    const onError = (error: Error) => {
      if (scope.isCurrent())
        failed(describeStationFailure(error).body, connection);
    };
    save.mutate(
      { connection, isNew: false },
      {
        onError,
        onSuccess: (saved) => {
          if (!scope.isCurrent()) return;
          if (!saved.addedBy) return onSuccess(saved);
          claim.mutate(
            { engineId: saved.id, explicitAdd: true },
            {
              onSuccess: () => {
                if (scope.isCurrent()) onSuccess(saved);
              },
              onError,
            },
          );
        },
      },
    );
  };
}

/** How many engines the first view of "Install one" shows before "Show N more". */
const INSTALL_SHOWN = 6;

/**
 * The Add engine page: engines Station found on this computer first, each one
 * click from Add; then the ones to install, with the public registry's listings
 * folded behind "Show N more"; then a custom engine. The groups are the same
 * rows as Add provider, so the two add flows read as one. Choosing an engine to
 * install opens its setup in place (`EngineAddFlow`).
 */
function EngineAddCatalog({
  notConnected,
  connections,
  commandEntries,
  added,
  onChoose,
  onOpenEngine,
}: {
  notConnected: NotConnectedEngine[];
  connections: AgentConnectionViewData[];
  commandEntries: ACPConnectionRegistryEntry[];
  /** The names of the engines Station already has, for the footer line. */
  added: readonly string[];
  onChoose: (choice: EngineAddChoice) => void;
  onOpenEngine: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [more, setMore] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addError, setAddError] = useState<{
    id: string;
    words: string;
    retry: () => void;
  } | null>(null);
  const hostName = computerName(useDevicePresentation());
  const requestScope = useHostRequestAuthorityScope();
  const saveNative = useAddNativeEngine({
    onSuccess: (saved) => {
      setAddingId(null);
      onOpenEngine(saved.id);
    },
    onError: (words, connection) => {
      setAddingId(null);
      setAddError({
        id: connection.id,
        words: `${connection.name} couldn't be added. ${words}`,
        retry: () => addFoundNative(connection),
      });
    },
  });
  const connectEntry = useConnectAndMaterializeEngineMutation({ requestScope });
  const { data: registryStatus, refetch: refetchRegistryStatus } =
    useACPPublicRegistrySource() as {
      data?: ACPPublicRegistrySourceStatus;
      refetch: () => unknown;
    };
  const searching = query.trim() !== '';
  const matches = (name: string, command = '', id = '') =>
    `${name} ${command} ${id}`
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  const visibleConnections = connections.filter((entry) =>
    matches(entry.name, '', entry.id),
  );
  const visibleNotConnected = notConnected.filter(({ connection }) =>
    matches(connection.name, connection.command, connection.id),
  );
  // An engine Station already saved (a failed add) has exactly one way back:
  // its "Not connected yet" item. It is never offered to add a second time.
  const savedIds = new Set(
    notConnected.map(
      ({ connection }) => connection.registryId ?? connection.id,
    ),
  );
  const visibleEntries = commandEntries.filter(
    (entry) =>
      matches(entry.name, entry.command, entry.id) && !savedIds.has(entry.id),
  );

  // Found: on this computer, nothing to install. One click adds it.
  const foundNative = visibleConnections.filter(isFoundNative);
  // A public registry listing is reviewed before it connects, so it is never a
  // one-click add: it sits with the registry's other listings.
  const foundEntries = visibleEntries.filter(
    (entry) =>
      entry.source !== 'registry' &&
      registryEntryDiscovery(entry) === 'detected-unconfigured',
  );
  const toInstallNative = visibleConnections.filter(
    (connection) => !foundNative.includes(connection),
  );
  const toInstallEntries = visibleEntries.filter(
    (entry) => entry.source !== 'registry' && !foundEntries.includes(entry),
  );
  const registryEntries = visibleEntries.filter(
    (entry) => entry.source === 'registry',
  );
  const installRows = [
    ...toInstallNative.map((connection) => ({ native: connection })),
    ...toInstallEntries.map((entry) => ({ entry })),
  ];
  const shown = searching ? installRows : installRows.slice(0, INSTALL_SHOWN);
  const folded = searching ? [] : installRows.slice(INSTALL_SHOWN);
  const foldedCount = folded.length + (searching ? 0 : registryEntries.length);
  const cannotRun = (searching ? [] : registryEntries).filter(
    (entry) => !entry.publicRegistry?.hostLaunch,
  ).length;
  const open = more || searching;
  // The subgroup holds the registry's source line, so an enabled registry that
  // listed nothing still shows it once "Show N more" is open: a failed read
  // says so there instead of the group vanishing.
  const showRegistry =
    open &&
    (registryEntries.length > 0 ||
      (registryStatus?.enabled === true && more && !searching));
  const hasCatalogEntries = connections.length > 0 || commandEntries.length > 0;
  const nothingMatches =
    searching &&
    foundNative.length +
      foundEntries.length +
      installRows.length +
      registryEntries.length +
      visibleNotConnected.length ===
      0;

  function addFoundNative(connection: AgentConnectionViewData) {
    if (addingId) return;
    setAddingId(connection.id);
    setAddError(null);
    saveNative(connection);
  }

  function addFoundEntry(entry: ACPConnectionRegistryEntry) {
    if (addingId) return;
    if (!requestScope?.isCurrent()) {
      setAddError({
        id: entry.id,
        words: accessChanged,
        retry: () => addFoundEntry(entry),
      });
      return;
    }
    setAddingId(entry.id);
    setAddError(null);
    connectEntry.mutate(entry.id, {
      onSuccess: () => {
        if (requestScope.isCurrent()) onOpenEngine(entry.id);
      },
      onError: (error) => {
        if (requestScope.isCurrent())
          setAddError({
            id: entry.id,
            words: `${entry.name} couldn't be added. ${describeEngineSetupFailure(error, hostName)}`,
            retry: () => addFoundEntry(entry),
          });
      },
      onSettled: () => setAddingId(null),
    });
  }

  const installRow = (row: (typeof installRows)[number]) =>
    'native' in row ? (
      <PageRow
        key={`native-${row.native.id}`}
        icon={
          <BrandIcon
            name={row.native.name}
            id={row.native.id}
            engineId={connectionEngineId(row.native)}
            size={24}
          />
        }
        title={row.native.name}
        description={nativePresentation(row.native).detail}
        onSelect={() => onChoose({ kind: 'native', connection: row.native })}
      />
    ) : (
      <PageRow
        key={row.entry.id}
        icon={
          <BrandIcon
            name={row.entry.name}
            id={row.entry.id}
            engineId={toEngineId(row.entry.id)}
            size={24}
          />
        }
        title={row.entry.name}
        description={entryFacts(row.entry) || undefined}
        onSelect={() => onChoose({ kind: 'command', entry: row.entry })}
      />
    );

  return (
    <div className="engine-catalog">
      <Field
        label="Find an engine"
        htmlFor="engine-catalog-search"
        className="engine-catalog__search"
      >
        <Input
          id="engine-catalog-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder='Search, e.g. "Claude", "Kiro", "goose"'
        />
      </Field>
      {nothingMatches ? (
        <FilteredEmpty
          query={query}
          noun="engines"
          onClear={() => setQuery('')}
        />
      ) : null}
      {!hasCatalogEntries && !searching && (
        <Empty
          variant="compact"
          label="Every supported engine is already listed"
          description="Connect a custom command below, or install another supported app."
        />
      )}
      {addError && (
        <ErrorState
          variant="compact"
          title={addError.words}
          // Once Station has saved the engine, the saved item below is the
          // one repair; a second Retry here would be a second way to one fix.
          action={
            savedIds.has(addError.id) ? undefined : (
              <Button size="sm" onClick={addError.retry}>
                Retry
              </Button>
            )
          }
        />
      )}
      {visibleNotConnected.length > 0 && (
        <PageGroup
          label="Not connected yet"
          description="Saved, but Station couldn't connect"
        >
          <PageGroupList>
            {visibleNotConnected.map(({ connection, custom }) => (
              <PageRow
                key={`not-connected-${connection.id}`}
                icon={
                  <ConnectionIcon
                    icon={connection.icon}
                    name={connection.name}
                    id={connection.id}
                    size={24}
                  />
                }
                title={connection.name}
                tag={
                  connection.status === 'slow' ? (
                    <Tag>{ACP_SLOW_LABEL}</Tag>
                  ) : undefined
                }
                description={
                  connection.lastError
                    ? describeEngineProbeFailure(
                        connection.lastError,
                        connection.name,
                      )
                    : "Station saved this engine but couldn't connect."
                }
                control={
                  <Button
                    size="sm"
                    aria-label={`Connect again ${connection.name}`}
                    onClick={() =>
                      onChoose({ kind: 'recheck', connection, custom })
                    }
                  >
                    Connect again
                  </Button>
                }
              />
            ))}
          </PageGroupList>
        </PageGroup>
      )}
      {foundNative.length + foundEntries.length > 0 && (
        <PageGroup
          label={`Found ${currentDeviceNoun().onStationComputer}`}
          description="Ready to add, nothing to install"
        >
          <PageGroupList>
            {foundNative.map((connection) => (
              <PageRow
                key={`found-native-${connection.id}`}
                icon={
                  <BrandIcon
                    name={connection.name}
                    id={connection.id}
                    engineId={connectionEngineId(connection)}
                    size={24}
                  />
                }
                title={connection.name}
                description="Its own sign-in"
                control={
                  <Button
                    size="sm"
                    pending={addingId === connection.id}
                    aria-label={`Add ${connection.name}`}
                    onClick={() => addFoundNative(connection)}
                  >
                    Add
                  </Button>
                }
              />
            ))}
            {foundEntries.map((entry) => (
              <PageRow
                key={`found-${entry.id}`}
                icon={
                  <BrandIcon
                    name={entry.name}
                    id={entry.id}
                    engineId={toEngineId(entry.id)}
                    size={24}
                  />
                }
                title={entry.name}
                description={foundFacts(entry)}
                control={
                  <Button
                    size="sm"
                    pending={addingId === entry.id}
                    aria-label={`Add ${entry.name}`}
                    onClick={() => addFoundEntry(entry)}
                  >
                    Add
                  </Button>
                }
              />
            ))}
          </PageGroupList>
        </PageGroup>
      )}
      {installRows.length + registryEntries.length > 0 && (
        <PageGroup
          label="Install one"
          description="Station runs the official install command after you confirm"
        >
          <PageGroupList>
            {shown.map(installRow)}
            {open && folded.map(installRow)}
          </PageGroupList>
          {foldedCount > 0 && !open && (
            <p className="engine-catalog__more">
              <Button
                size="sm"
                variant="ghost"
                tone="link"
                onClick={() => setMore(true)}
              >
                {`Show ${foldedCount} more`}
              </Button>
              {cannotRun > 0 && (
                <span className="engine-catalog__quiet">
                  {` · ${cannotRun} can't run here, each with the reason`}
                </span>
              )}
            </p>
          )}
          {showRegistry && (
            <PageGroup
              label="From the public registry"
              description="Listed by their publishers"
            >
              <PageGroupList>
                {registryEntries.map((entry) => (
                  <PageRow
                    key={entry.id}
                    data-catalog-id={`public-registry-entry-${entry.id}`}
                    icon={
                      <BrandIcon
                        name={entry.name}
                        id={entry.id}
                        engineId={toEngineId(entry.id)}
                        size={24}
                      />
                    }
                    title={entry.name}
                    description={entryFacts(entry) || undefined}
                    {...(entry.publicRegistry?.hostLaunch
                      ? {
                          onSelect: () => onChoose({ kind: 'command', entry }),
                        }
                      : {})}
                  />
                ))}
              </PageGroupList>
              {registryStatus ? (
                <PublicRegistrySourceLine
                  className="engine-catalog__quiet engine-catalog__source"
                  status={registryStatus}
                  refetch={refetchRegistryStatus}
                />
              ) : null}
            </PageGroup>
          )}
        </PageGroup>
      )}
      <PageGroup label="Your own">
        <PageGroupList>
          <PageRow
            title="Custom engine"
            description="Any app that speaks the agent protocol"
            onSelect={() => onChoose({ kind: 'custom' })}
          />
        </PageGroupList>
      </PageGroup>
      {added.length > 0 && (
        <p className="engine-catalog__quiet">
          Already added: {joinNames([...added])}.{' '}
          <InlineLink to="/customize/engines">Back to Engines</InlineLink>
        </p>
      )}
    </div>
  );
}

type NativeSetupStage = 'confirm' | 'checking' | 'result' | 'error';

/** The mark, name and one sentence a native engine's step names itself with. */
function nativeHeader(connection: AgentConnectionViewData) {
  return {
    id: connection.id,
    name: connection.name,
    engineId: connectionEngineId(connection),
  };
}

/**
 * A native engine's setup: confirm, then turn it on (the same save the
 * engine's own page makes), then its readiness from the saved connection.
 * Only an engine Station found gets here; one it did not find has the install
 * step first, and nothing is saved until it is on this computer.
 */
function NativeEngineSetup({
  connection,
  onRefresh,
  onBack,
  onDone,
  onOpenEngine,
}: {
  connection: AgentConnectionViewData;
  onRefresh: () => void;
  onBack: () => void;
  onDone: (connectionId?: string) => void;
  onOpenEngine: (id: string) => void;
}) {
  const host = hostLabel(useDevicePresentation());
  const [signingIn, setSigningIn] = useState(false);
  const [stage, setStage] = useState<NativeSetupStage>('confirm');
  const [saved, setSaved] = useState<AgentConnectionViewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const startChat = useStartChatWithEngine();
  const save = useAddNativeEngine({
    onSuccess: (result) => {
      setSaved(result);
      setStage('result');
    },
    onError: (words) => {
      setError(words);
      setStage('error');
    },
  });
  const installing = stage === 'confirm' && !isFoundNative(connection);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!installing) sectionRef.current?.focus({ preventScroll: true });
  }, [installing]);
  // A catalog refresh during the save can lose the detection result.
  // Once Add is pressed, the save owns the checking and result screens.
  if (installing)
    return (
      <NativeInstallStep
        connection={connection}
        onBack={onBack}
        onRefresh={onRefresh}
      />
    );
  const add = () => {
    setStage('checking');
    setError(null);
    save(connection);
  };
  const presentation = saved ? nativePresentation(saved) : null;
  const ready = presentation?.readiness === 'Ready';
  // A proxy or custom environment has its own credentials. The built-in
  // account sheet can only sign in the engine's default account.
  const signInCommand =
    presentation?.readiness === 'Sign in required' &&
    saved?.enabled &&
    !saved.config.proxyConnectionId &&
    !saved.config.configHome &&
    !saved.config.envConfigured?.length &&
    (saved.type === 'claude' || saved.type === 'codex')
      ? SIGN_IN_COMMANDS[saved.type]
      : undefined;
  const done = (
    <Button onClick={() => onDone(ready ? saved?.id : undefined)}>Done</Button>
  );
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="engine-setup page-measure"
      aria-label="Engine setup"
    >
      <EngineStepHeader
        engine={nativeHeader(connection)}
        // The checking and result stages say what is happening in their own
        // status block, so only the confirm stage needs a subtitle.
        subtitle={
          stage === 'confirm'
            ? 'Review what adding this engine changes.'
            : undefined
        }
      />
      <div className="engine-setup__body">
        {stage === 'confirm' && (
          <div className="acp-add-dialog__confirm">
            <p className="acp-add-dialog__confirm-lead">
              Add <strong>{connection.name}</strong> to this Station?
            </p>
            <ul className="acp-add-dialog__confirm-list">
              <li>
                Turns {connection.name} on for chats and agents on this Station.
              </li>
              <li>Checks whether it is ready to run work.</li>
            </ul>
            <p className="acp-add-dialog__confirm-note">
              You can remove it from its engine page.
            </p>
          </div>
        )}
        {stage === 'checking' && (
          <div className="acp-add-dialog__result" role="status">
            <strong>Checking</strong>
            <span>Checking {connection.name}…</span>
          </div>
        )}
        {stage === 'result' && presentation && (
          <div className="acp-add-dialog__result" role="status">
            <strong>{presentation.readiness}</strong>
            {!ready && !signInCommand && <span>{presentation.detail}</span>}
          </div>
        )}
        {stage === 'error' && (
          <div
            className="acp-add-dialog__result acp-add-dialog__result--error"
            role="alert"
          >
            <strong>Unavailable</strong>
            <span>{error}</span>
          </div>
        )}
        {startChat.notice ? (
          <p className="editor-help" role="status">
            {startChat.notice}
          </p>
        ) : null}
        <ActionRow
          className="engine-setup__actions"
          primaryFirst
          overflowLabel={`More actions for ${connection.name}`}
          secondary={
            stage === 'confirm' ? (
              <Button onClick={onBack}>Back</Button>
            ) : stage === 'checking' ? undefined : (
              done
            )
          }
          primary={
            stage === 'confirm' ? (
              <Button variant="primary" onClick={add}>
                {`Add ${connection.name}`}
              </Button>
            ) : stage === 'error' ? (
              <Button variant="primary" onClick={add}>
                Retry
              </Button>
            ) : stage === 'result' && ready && saved ? (
              <Button
                variant="primary"
                pending={startChat.pending}
                pendingLabel="Starting…"
                onClick={() => void startChat.start(saved.id, saved.name)}
              >
                {`Start a chat with ${saved.name}`}
              </Button>
            ) : stage === 'result' && signInCommand ? (
              <Button variant="primary" onClick={() => setSigningIn(true)}>
                Sign in
              </Button>
            ) : stage === 'result' && saved ? (
              <Button variant="primary" onClick={() => onOpenEngine(saved.id)}>
                Finish setup
              </Button>
            ) : undefined
          }
        />
        {signingIn && saved && signInCommand && (
          <EngineAccountSignInSheet
            engineId={saved.id}
            engineName={saved.name}
            command={signInCommand}
            hostName={host}
            messageKept={false}
            recheck={onRefresh}
            onClose={() => setSigningIn(false)}
            onNamedAccount={() => onOpenEngine(saved.id)}
            onSignedIn={() => {
              setSigningIn(false);
              onRefresh();
              onOpenEngine(saved.id);
            }}
          />
        )}
      </div>
    </section>
  );
}

/**
 * A native engine Station did not find (Claude Code, Codex and the like): the
 * same install review and re-check a command-backed engine has. Where Station
 * can run the installer, its confirm shows the exact command; where it cannot,
 * the step says to install it yourself and check again. Nothing is saved here:
 * once Station finds the engine the step becomes its add confirmation.
 */
function NativeInstallStep({
  connection,
  onBack,
  onRefresh,
}: {
  connection: AgentConnectionViewData;
  onBack: () => void;
  onRefresh: () => void;
}) {
  const host = hostLabel(useDevicePresentation());
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    sectionRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="engine-setup page-measure"
      aria-label="Engine setup"
    >
      <EngineStepHeader
        engine={nativeHeader(connection)}
        subtitle={`Not on ${host} yet.`}
      />
      <div className="engine-setup__body">
        <NativeEngineInstall
          addStep
          engineId={connectionEngineId(connection) ?? connection.id}
          engineName={connection.name}
          onChecked={onRefresh}
        />
        <ActionRow
          className="engine-setup__actions"
          primaryFirst
          overflowLabel={`More actions for ${connection.name}`}
          secondary={<Button onClick={onBack}>Back</Button>}
        />
      </div>
    </section>
  );
}

/** A built-in or custom command engine's setup, in place. */
function CommandEngineSetup({
  choice,
  onBack,
  onDone,
}: {
  choice: Exclude<EngineAddChoice, { kind: 'native' }>;
  onBack: () => void;
  onDone: (connectionId?: string) => void;
}) {
  const owner = useACPConnectionSetupOwner();
  const startChat = useStartChatWithEngine();
  return (
    <>
      <ACPConnectionSetupPanel
        {...owner}
        entry={choice.kind === 'command' ? choice.entry : null}
        {...(choice.kind === 'recheck'
          ? {
              editConnection: choice.connection,
              recheck: true,
              editable: choice.custom,
            }
          : {})}
        onBack={onBack}
        onDone={onDone}
        onStartChat={(connection) =>
          void startChat.start(connection.id, connection.name)
        }
        startChatPending={startChat.pending}
      />
      {startChat.notice ? (
        <p className="editor-help engine-setup__notice" role="status">
          {startChat.notice}
        </p>
      ) : null}
    </>
  );
}

/**
 * The focused Add engine journey. A deep link opens the chosen engine's setup;
 * Done returns to Engines with the connected engine selected.
 */
export function EngineAddFlow({
  initialChoiceId,
  catalogPending = false,
  catalogError,
  onRetryCatalog,
  notConnected,
  connections,
  commandEntries,
  added = [],
  onDone,
  onOpenEngine,
  onRefresh,
}: {
  initialChoiceId?: string;
  catalogPending?: boolean;
  catalogError?: unknown;
  onRetryCatalog?: () => void;
  notConnected: NotConnectedEngine[];
  connections: AgentConnectionViewData[];
  commandEntries: ACPConnectionRegistryEntry[];
  /** The names of the engines Station already has. */
  added?: readonly string[];
  onDone: (connectionId?: string) => void;
  onOpenEngine: (id: string) => void;
  /** Read the catalogue and connections again after Station looked for an engine. */
  onRefresh?: () => void;
}) {
  const [choice, setChoice] = useState<EngineAddChoice | null>(null);
  const handledChoiceId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!initialChoiceId || handledChoiceId.current === initialChoiceId) return;
    const resolved: EngineAddChoice | null =
      initialChoiceId === 'custom'
        ? { kind: 'custom' }
        : (() => {
            const entry = commandEntries.find(
              (candidate) => candidate.id === initialChoiceId,
            );
            if (entry) return { kind: 'command', entry };
            const connection = connections.find(
              (candidate) => candidate.id === initialChoiceId,
            );
            return connection ? { kind: 'native', connection } : null;
          })();
    // The catalogue may not have answered yet; try again when it does.
    if (!resolved) return;
    handledChoiceId.current = initialChoiceId;
    setChoice(resolved);
  }, [initialChoiceId, commandEntries, connections]);

  const back = () => setChoice(null);
  if (!choice) {
    if (catalogPending) return <SkeletonBlock />;
    if (catalogError)
      return (
        <ErrorState
          title="Couldn't load engine setup"
          action={<Button onClick={onRetryCatalog}>Retry</Button>}
        />
      );
    if (initialChoiceId && handledChoiceId.current !== initialChoiceId) {
      // The effect opens a known entry after render. Only a missing choice
      // needs recovery; never silently substitute a custom engine form.
      const known =
        initialChoiceId === 'custom' ||
        commandEntries.some((entry) => entry.id === initialChoiceId) ||
        connections.some((entry) => entry.id === initialChoiceId);
      if (!known)
        return (
          <ErrorState
            title="Engine not found"
            description="Choose an engine from this Station's catalog."
            action={<Button onClick={() => onDone()}>Browse engines</Button>}
          />
        );
    }
    return (
      <EngineAddCatalog
        notConnected={notConnected}
        connections={connections}
        commandEntries={commandEntries}
        added={added}
        onChoose={setChoice}
        onOpenEngine={onOpenEngine}
      />
    );
  }
  if (choice.kind === 'native') {
    // The catalogue's own copy is the live one: an engine found since the
    // choice was made turns the install step into its add confirmation.
    const live =
      connections.find((candidate) => candidate.id === choice.connection.id) ??
      choice.connection;
    return (
      <NativeEngineSetup
        key={live.id}
        connection={live}
        onBack={back}
        onDone={onDone}
        onOpenEngine={onOpenEngine}
        onRefresh={onRefresh ?? (() => undefined)}
      />
    );
  }
  return (
    <CommandEngineSetup
      key={
        choice.kind === 'custom'
          ? 'custom'
          : choice.kind === 'command'
            ? choice.entry.id
            : `recheck-${choice.connection.id}`
      }
      choice={choice}
      onBack={back}
      onDone={onDone}
    />
  );
}
