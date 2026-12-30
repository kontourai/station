import {
  useConnectionsQuery,
  useGlobalKnowledgeStatusQuery,
  useSaveModelConnectionMutation,
  useTestVectorDbConnectionMutation,
} from '@kontourai/station-sdk';
import { useId, useRef, useState } from 'react';
import { getPathForView } from '../app-shell/routing';
import { Button } from '../components/Button';
import { DisclosureToggle } from '../components/DisclosureToggle';
import { InlineLink } from '../components/InlineLink';
import {
  BrainGlyph,
  CheckGlyph,
  CloseGlyph,
  FolderGlyph,
} from '../components/icons/Glyph';
import { useScopedRecallAuthority } from '../components/KnowledgeSourceSearch';
import { PageGroup, PageGroupList } from '../components/PageGroup';
import { PageRow } from '../components/PageRow';
import { PageSection } from '../components/PageSection';
import { StatusChip } from '../components/StatusChip';
import {
  Empty,
  ErrorState,
  Skeleton,
  SkeletonBlock,
} from '../components/state';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useScopedProjectsQuery } from '../contexts/ProjectsContext';
import { useCloseShortcut } from '../hooks/useCloseShortcut';
import { useOverflows } from '../hooks/useOverflows';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { modelProviderDisplayLabel } from '../utils/modelProviderDisplay';
import { plural } from '../utils/plural';
import { relativeTimeAgoFromIso } from '../utils/relativeTime';
import {
  describeStationFailure,
  describeWriteFailure,
} from '../utils/stationFailure';
import {
  findModelConnectionById,
  getKnowledgeInventory,
} from './connectionInventory';
import {
  KnowledgeSearchPanel,
  useKnowledgeSources,
  YOUR_KNOWLEDGE_PATH,
} from './KnowledgeSearchPanel';
import { LeftoverLibraries } from './LeftoverLibraries';
import './KnowledgeConnectionView.css';
import './editor-layout.css';

const searchExplanation =
  'Station turns project files and your saved notes into a search index agents can look things up in.';
const chooseModel = 'Choose a search model';

/** Project links shown until the person asks for all of them. */
const MAX_PROJECT_LINKS = 12;

/** The addresses of one project's knowledge, where its files are chosen. */
function projectKnowledgePath(slug: string): string {
  return `${getPathForView({ type: 'project-edit', slug })}?section=knowledge`;
}

type Directory = { station: string; storeId: string; dataDir: string };

export function KnowledgeConnectionView() {
  const { navigate } = useNavigation();

  const authority = useScopedRecallAuthority();
  const sources = useKnowledgeSources(authority);
  const connectionsQuery = useConnectionsQuery();
  const statusQuery = useGlobalKnowledgeStatusQuery();
  const projectsQuery = useScopedProjectsQuery();
  const connections = connectionsQuery.data ?? [];
  const status = statusQuery.data;
  // A shared member's catalogue can hold views that carry no name to show.
  const namedProjects = (
    (projectsQuery.data ?? []) as ReadonlyArray<unknown>
  ).filter(
    (project): project is { slug: string; name: string } =>
      typeof (project as { slug?: unknown })?.slug === 'string' &&
      typeof (project as { name?: unknown })?.name === 'string',
  );
  const [allProjectsShown, setAllProjectsShown] = useState(false);
  const projects = allProjectsShown
    ? namedProjects
    : namedProjects.slice(0, MAX_PROJECT_LINKS);
  const hiddenProjectCount = namedProjects.length - projects.length;

  const {
    vectorDb: fallbackVectorDb,
    embeddingProvider: fallbackEmbedding,
    blockedEmbedding,
  } = getKnowledgeInventory(connections);
  // The status and connection list can refresh separately. Never substitute
  // a different editable store for one the index explicitly named.
  const selectedStore = status?.vectorDb
    ? findModelConnectionById(connections, status.vectorDb.id)
    : fallbackVectorDb;
  const vectorDb = selectedStore?.capabilities.includes('vectordb')
    ? selectedStore
    : null;
  const host = useHostRequestAuthorityScope();
  const station = JSON.stringify([host?.apiBase, host?.authorityKey]);
  const embeddingProvider =
    findModelConnectionById(connections, status?.embedding?.id) ??
    fallbackEmbedding;

  const details = useRef<HTMLDivElement>(null);
  const detailsId = useId();
  const needsMore = useOverflows(details);
  const [showAll, setShowAll] = useState(false);
  // Keep the same button through the render before overflow is measured again.
  const [moreFocused, setMoreFocused] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedId = useId();
  // Save, test and their late replies belong to a store, even if the next
  // connection has the same directory. Keep the edit until it is resolved.
  const [draft, setDraft] = useState<Directory | null>(null);
  const [justSaved, setJustSaved] = useState<
    (Directory & { readAt: number }) | null
  >(null);
  const matchesStore = (value: Directory) =>
    value.station === station && value.storeId === vectorDb?.id;
  // A finished save is the saved directory until the connections are read again.
  const savedDataDir =
    justSaved &&
    matchesStore(justSaved) &&
    justSaved.readAt === connectionsQuery.dataUpdatedAt
      ? justSaved.dataDir
      : ((vectorDb?.config.dataDir as string | undefined) ?? '');
  const changedStore = draft !== null && !matchesStore(draft);
  const editingDataDir = draft?.dataDir ?? savedDataDir;
  const dirty = changedStore || editingDataDir !== savedDataDir;

  const [tested, setTested] = useState<Directory | null>(null);
  const testMutation = useTestVectorDbConnectionMutation();
  const testIsCurrent =
    !dirty &&
    tested &&
    matchesStore(tested) &&
    tested.dataDir === savedDataDir &&
    testMutation.variables === tested.storeId;

  // Set by the press itself. The mutation reports its own state a moment later,
  // when a second press or an edit could already have arrived.
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);
  const submitted = useRef<Directory | null>(null);
  const saveMutation = useSaveModelConnectionMutation({
    onError: (error) => {
      submitted.current = null;
      setSaving(false);
      setSaveError(error);
    },
    onSuccess: () => {
      const saved = submitted.current;
      submitted.current = null;
      setSaving(false);
      if (!saved) return;
      setJustSaved({ ...saved, readAt: connectionsQuery.dataUpdatedAt });
      // Keep any newer edit, even if its directory text matches another store.
      setDraft((current) =>
        current?.station === saved.station &&
        current.storeId === saved.storeId &&
        current.dataDir === saved.dataDir
          ? null
          : current,
      );
    },
  });

  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  useCloseShortcut(() => navigate('/customize'));

  const searchOn = Boolean(status?.embedding?.enabled);
  const stats = status?.stats;
  const searchModel = embeddingProvider
    ? typeof embeddingProvider.config.model === 'string' &&
      embeddingProvider.config.model
      ? embeddingProvider.config.model
      : embeddingProvider.name
    : null;
  // Search is off because a model that could make embeddings cannot be used as
  // saved: name it and send the person to fix it, instead of reading as if
  // none was ever chosen.
  const blocked = searchOn ? null : blockedEmbedding;
  const changeSearchModelTarget = blocked ?? embeddingProvider;
  const changeSearchModelPath = changeSearchModelTarget
    ? getPathForView({
        type: 'connections-model-edit',
        id: changeSearchModelTarget.id,
      })!
    : getPathForView({ type: 'connections-models' })!;

  const loading =
    connectionsQuery.isLoading ||
    statusQuery.isLoading ||
    (!status && !statusQuery.isError);
  const failed = connectionsQuery.isError || statusQuery.isError;
  const heading = authority ? 'Agent index' : 'Agents can search your files';

  return (
    <>
      <div
        className={
          authority ? 'knowledge-status' : 'knowledge-status page-columns'
        }
      >
        <div className="page-columns__main">
          {sources && (
            <KnowledgeSearchPanel
              key={JSON.stringify([
                sources.authority.apiBase,
                sources.authority.authorityKey,
              ])}
              sources={sources}
              indexReady={!failed && searchOn}
            />
          )}
          <div className="knowledge-status__slot">
            {/* The same wrapping header, action and three fact rows size every
                result. The measuring copy never exposes a second control. */}
            <div className="knowledge-status__measure" inert aria-hidden="true">
              <PageSection
                title={
                  <span className="knowledge-status__title">
                    <span data-label={heading} />
                    <StatusChip tone="neutral">
                      <span data-label="Off" />
                    </StatusChip>
                  </span>
                }
                description={
                  authority ? undefined : (
                    <span data-label={searchExplanation} />
                  )
                }
                actions={
                  <Button disabled>
                    <span data-label={chooseModel} />
                  </Button>
                }
              >
                <div className="page-facts page-facts--measure" />
              </PageSection>
            </div>
            {loading ? (
              <Skeleton variant="block" height="100%" />
            ) : failed || !status ? (
              <ErrorState
                variant={authority ? 'compact' : 'prominent'}
                title="Couldn't load Knowledge."
                description="Station could not read whether search is on."
                action={
                  <Button
                    size="sm"
                    onClick={() => {
                      void connectionsQuery.refetch();
                      void statusQuery.refetch();
                    }}
                  >
                    Retry
                  </Button>
                }
              />
            ) : (
              <div
                className="knowledge-status__result"
                ref={details}
                data-expanded={showAll || undefined}
              >
                <PageSection
                  id={detailsId}
                  className="knowledge-status__status"
                  headingAs="h2"
                  title={
                    <span className="knowledge-status__title">
                      {heading}
                      <StatusChip tone={searchOn ? 'positive' : 'neutral'}>
                        {searchOn ? 'On' : 'Off'}
                      </StatusChip>
                    </span>
                  }
                  description={
                    authority
                      ? blocked
                        ? `Check the connection for ${blocked.name}.`
                        : undefined
                      : searchOn
                        ? searchExplanation
                        : blocked
                          ? `No search model is ready, so search is off. ${blocked.name} can't be used until it's fixed.`
                          : 'Search is off until Station has a model that can make search embeddings.'
                  }
                  actions={
                    <Button onClick={() => navigate(changeSearchModelPath)}>
                      {searchOn
                        ? 'Change search model'
                        : blocked
                          ? 'Fix search model'
                          : chooseModel}
                    </Button>
                  }
                >
                  <dl className="page-facts">
                    <dt>Search model</dt>
                    <dd>
                      {blocked ? (
                        <>
                          {blocked.name}
                          <span className="knowledge-status__quiet">
                            {' · Not ready'}
                          </span>
                        </>
                      ) : searchModel ? (
                        <>
                          {searchModel}
                          {embeddingProvider && (
                            <span className="knowledge-status__quiet">
                              {' · '}
                              {modelProviderDisplayLabel(
                                embeddingProvider.type,
                              )}
                            </span>
                          )}
                        </>
                      ) : (
                        'None chosen'
                      )}
                    </dd>
                    <dt>Indexed</dt>
                    <dd>
                      {stats?.totalChunks ? (
                        <>
                          {`${stats.totalChunks.toLocaleString()} ${stats.totalChunks === 1 ? 'piece' : 'pieces'}`}
                          {stats.indexedProjectCount !== undefined &&
                            stats.indexedProjectCount > 0 && (
                              <span className="knowledge-status__quiet">
                                {' · from '}
                                {plural(stats.indexedProjectCount, 'project')}
                              </span>
                            )}
                        </>
                      ) : (
                        'Nothing yet'
                      )}
                    </dd>
                    {stats?.lastIndexedAt && (
                      <>
                        <dt>Last updated</dt>
                        <dd>
                          {relativeTimeAgoFromIso(stats.lastIndexedAt)}
                          {stats.lastIndexedProjectName && (
                            <span className="knowledge-status__quiet">
                              {' · '}
                              {stats.lastIndexedProjectName}
                            </span>
                          )}
                        </dd>
                      </>
                    )}
                  </dl>
                  {(needsMore || showAll || moreFocused) && (
                    <div className="knowledge-status__more">
                      <Button
                        variant="ghost"
                        tone="link"
                        size="sm"
                        aria-controls={detailsId}
                        aria-expanded={showAll}
                        onFocus={() => setMoreFocused(true)}
                        onBlur={() => setMoreFocused(false)}
                        onClick={() => setShowAll(!showAll)}
                      >
                        {showAll ? 'Show less' : 'Show all'}
                      </Button>
                    </div>
                  )}
                </PageSection>
              </div>
            )}
          </div>

          <PageGroup label="What gets searched">
            <PageGroupList>
              <PageRow
                icon={<FolderGlyph />}
                title="Project knowledge"
                description="Files and rules each project chooses · set in each project"
              >
                {projects.length > 0 ? (
                  <ul className="knowledge-status__projects">
                    {projects.map((project) => (
                      <li key={project.slug}>
                        <InlineLink
                          to={projectKnowledgePath(project.slug)}
                          className="knowledge-status__link"
                        >
                          {project.name}
                        </InlineLink>
                      </li>
                    ))}
                    {hiddenProjectCount > 0 && (
                      <li>
                        <Button
                          variant="ghost"
                          tone="link"
                          className="knowledge-status__link"
                          onClick={() => setAllProjectsShown(true)}
                        >
                          {`Show all ${namedProjects.length}`}
                        </Button>
                      </li>
                    )}
                  </ul>
                ) : null}
              </PageRow>
              <PageRow
                icon={<BrainGlyph />}
                title="Your knowledge"
                description="Notes and memories that follow you across projects"
                control={
                  !sources?.needsSetup && (
                    <InlineLink
                      to={YOUR_KNOWLEDGE_PATH}
                      className="knowledge-status__link"
                    >
                      Open in Settings
                    </InlineLink>
                  )
                }
              />
            </PageGroupList>
          </PageGroup>

          <LeftoverLibraries
            projects={
              projectsQuery.isSuccess && !projectsQuery.isPlaceholderData
                ? (projectsQuery.data as { id: string; slug: string }[])
                : undefined
            }
          />

          <div className="page-disclosure">
            <DisclosureToggle
              expanded={advancedOpen}
              onToggle={() => setAdvancedOpen((value) => !value)}
              controls={advancedId}
            >
              Advanced
              <span className="knowledge-status__quiet">
                {' · where the index is stored'}
              </span>
            </DisclosureToggle>
            {advancedOpen && (
              <div id={advancedId}>
                {loading ? (
                  <SkeletonBlock count={1} label="Loading index storage" />
                ) : failed ? (
                  <ErrorState
                    variant="compact"
                    title="Couldn't load index storage"
                    description="Retry the Knowledge status above."
                  />
                ) : changedStore ? (
                  <ErrorState
                    variant="compact"
                    title="The index store changed"
                    description={
                      draft.station === station ? (
                        <>
                          Your edit belongs to the previous store.{' '}
                          <code>{draft.dataDir}</code>
                        </>
                      ) : (
                        'Your edit belongs to a different Station connection.'
                      )
                    }
                    action={
                      <Button
                        disabled={saving}
                        onClick={() =>
                          guard(() => {
                            setDraft(null);
                            setSaveError(null);
                          })
                        }
                      >
                        Discard edit
                      </Button>
                    }
                  />
                ) : vectorDb ? (
                  <div className="knowledge-view__card">
                    <PageRow
                      className="knowledge-view__card-header"
                      title={vectorDb.name}
                      description={modelProviderDisplayLabel(vectorDb.type)}
                      status={
                        <StatusChip
                          tone={vectorDb.enabled ? 'positive' : 'neutral'}
                        >
                          {vectorDb.enabled ? 'Enabled' : 'Disabled'}
                        </StatusChip>
                      }
                    />
                    <div className="knowledge-view__field">
                      <label
                        className="editor-label"
                        htmlFor="knowledge-data-directory"
                      >
                        Data directory
                      </label>
                      <input
                        id="knowledge-data-directory"
                        className="editor-input"
                        type="text"
                        value={editingDataDir}
                        onChange={(e) => {
                          const dataDir = e.target.value;
                          setDraft(
                            !saving && dataDir === savedDataDir
                              ? null
                              : { station, storeId: vectorDb.id, dataDir },
                          );
                          setSaveError(null);
                        }}
                      />
                    </div>
                    <div className="knowledge-view__actions">
                      <Button
                        onClick={() => {
                          if (
                            !draft ||
                            !matchesStore(draft) ||
                            submitted.current
                          )
                            return;
                          submitted.current = draft;
                          setTested(null);
                          setSaveError(null);
                          setSaving(true);
                          saveMutation.mutate({
                            connection: {
                              ...vectorDb,
                              config: {
                                ...vectorDb.config,
                                dataDir: draft.dataDir,
                              },
                            },
                            isNew: false,
                          });
                        }}
                        pending={saving}
                        outcome={saveError ? 'failed' : 'done'}
                        disabled={!dirty}
                      >
                        Save
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setTested({
                            station,
                            storeId: vectorDb.id,
                            dataDir: savedDataDir,
                          });
                          testMutation.mutate(vectorDb.id);
                        }}
                        pending={testMutation.isPending}
                        disabled={dirty || saving}
                      >
                        Test connection
                      </Button>
                      <span role="status">
                        {dirty && !saving ? (
                          <span className="knowledge-view__test-result knowledge-status__quiet">
                            Save to test this directory.
                          </span>
                        ) : testIsCurrent && testMutation.error ? (
                          <span className="knowledge-view__test-result knowledge-view__test-result--fail">
                            <CloseGlyph />{' '}
                            {describeStationFailure(testMutation.error).body}
                          </span>
                        ) : testIsCurrent && testMutation.data ? (
                          <span
                            className={`knowledge-view__test-result knowledge-view__test-result--${testMutation.data.healthy ? 'ok' : 'fail'}`}
                          >
                            {testMutation.data.healthy ? (
                              <>
                                <CheckGlyph /> Healthy
                              </>
                            ) : (
                              <>
                                <CloseGlyph /> Connection failed
                              </>
                            )}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    {saveError && (
                      <ErrorState
                        variant="compact"
                        title="Couldn't save the data directory"
                        description={describeWriteFailure(
                          saveError,
                          'save the data directory',
                        )}
                      />
                    )}
                  </div>
                ) : status?.vectorDb ? (
                  <PageRow
                    title={status.vectorDb.name}
                    description={
                      status.vectorDb.id === 'lancedb-builtin'
                        ? 'Built-in vector store. Station manages it, so there is nothing to configure here.'
                        : 'This store has no editable connection.'
                    }
                    status={
                      <StatusChip
                        tone={status.vectorDb.enabled ? 'positive' : 'neutral'}
                      >
                        {status.vectorDb.enabled ? 'Enabled' : 'Disabled'}
                      </StatusChip>
                    }
                  />
                ) : (
                  <Empty
                    variant="compact"
                    label="No vector database configured"
                    description="Station needs somewhere to store the index before agents can search."
                  />
                )}
              </div>
            )}
          </div>
        </div>
        {!authority && (
          <aside className="page-columns__aside">
            <PageSection title="If search is off" headingAs="h2">
              <p className="knowledge-status__quiet-block">
                Agents still work but cannot look things up. Turning it on needs
                a model that makes embeddings, such as Ollama or OpenAI.
              </p>
            </PageSection>
          </aside>
        )}
      </div>
      <DiscardModal />
    </>
  );
}
