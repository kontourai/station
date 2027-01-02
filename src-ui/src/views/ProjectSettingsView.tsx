import { OPEN_FACTORY_RUNS_PREVIEW_ID } from '@kontourai/station-contracts/open-factory-run';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { PROJECT_OPEN_FACTORY_PREVIEW_ID } from '@kontourai/station-contracts/project-open-factory';
import { PROJECT_ROOM_COORDINATOR_PREVIEW_ID } from '@kontourai/station-contracts/project-room-coordinator';
import { PROJECT_GOAL_MAX_CHARS } from '@kontourai/station-contracts/project-session-context';
import { PULL_REQUEST_FEEDBACK_PREVIEW_ID } from '@kontourai/station-contracts/pull-request-feedback';
import {
  useGitStatusQuery,
  useProjectLayoutsQuery,
  useUpdateProjectMutation,
} from '@kontourai/station-sdk';
import { getProject } from '@kontourai/station-sdk/client';
import { useProjectSharingEnablement } from '@kontourai/station-sdk/project-access';
import { useProjectRoomCoordinatorCapability } from '@kontourai/station-sdk/project-room-coordinator';
import {
  getProjectPullRequestFeedbackDefaults,
  writeProjectPullRequestFeedbackDefaults,
} from '@kontourai/station-sdk/pull-request-feedback';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  AccountIdentityConflict,
  isAccountIdentityConflict,
} from '../components/AccountIdentityConflict';
import { Button } from '../components/Button';
import { CopyEngineChatsRow } from '../components/CopyEngineChatsRow';
import { DraftSaveBar } from '../components/DraftSaveBar';
import { InlineLink } from '../components/InlineLink';
import { SettingsGlyph } from '../components/icons/Glyph';
import { LazyBoundary } from '../components/LazyBoundary';
import { normalizeWorkingDirectory } from '../components/modals/project-form-utils';
import { PageSection } from '../components/PageSection';
import { projectIconInputProblem } from '../components/project-icon/ProjectIconPicker';
import { SectionNavigation } from '../components/SectionNavigation';
import { Empty, ErrorState, SkeletonBlock } from '../components/state';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useNavigation } from '../contexts/NavigationContext';
import { useScopedProjectQuery } from '../contexts/ProjectsContext';
import { useConfirmedWrite } from '../hooks/useConfirmedWrite';
import { useIsMobile } from '../hooks/useIsMobile';
import { useProjectSettingsCapabilities } from '../hooks/useProjectSettingsCapabilities';
import { useSecondStation } from '../hooks/useSecondStation';
import { useSectionNavigation } from '../hooks/useSectionNavigation';
import { useSurfaceVisibility } from '../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { isProjectShared } from '../lib/project-sharing';
import { visibleProjectViews } from '../lib/project-views';
import { workspaceModeCopy } from '../lib/workspace-mode-copy';
import { CustomizeDetailTitle } from './customize/CustomizeDetailTitle';
import { CopiedChatsRow } from './project-settings/CopiedChatsRow';
import { ProjectSettingsPhoneNav } from './project-settings/ProjectSettingsPhoneNav';
import {
  type AgentFeedbackSwitches,
  useAgentFeedbackDefaults,
  useProjectPullRequestContext,
} from './project-settings/pull-request-settings-queries';
import type { ProjectForm, SetProjectField } from './project-settings/types';
import {
  buildProjectForm,
  buildProjectSavePayload,
} from './project-settings/utils';
import { stationSectionPath } from './station/station-sections';
import './editor-layout.css';
import './ProjectSettingsView.css';

const SECTIONS = [
  ['general', 'General'],
  ['workspace', 'Workspace'],
  ['chat-defaults', 'Chat defaults'],
  ['tools', 'Tools', 'panel'],
  ['views', 'Views'],
  ['pull-requests', 'Pull requests'],
  ['people', 'People'],
  ['memory', 'Memory', 'panel'],
  ['usage', 'Usage', 'panel'],
  ['coordinator', 'Coordinator', 'panel'],
  ['schedules', 'Schedules', 'panel'],
  ['task-connections', 'Task connections', 'panel'],
  ['open-factory', 'Factory', 'panel'],
  ['open-factory-runs', 'Factory runs', 'panel'],
] as const;
const SECTION_IDS = SECTIONS.map(([id]) => id);
function sectionHeadingId(section: string) {
  const anchor = SECTIONS.find(([key]) => key === section)?.[2];
  return anchor === 'panel'
    ? `section-${section}-heading`
    : `section-${section}`;
}

const ALIASES = {
  'basic-info': 'general',
  brief: 'general',
  danger: 'general',
  model: 'chat-defaults',
  models: 'chat-defaults',
  'new-chat': 'chat-defaults',
  agents: 'chat-defaults',
  'thread-execution': 'workspace',
  layouts: 'views',
  access: 'people',
  'agent-feedback': 'pull-requests',
};
const PREVIEWS = {
  coordinator: [
    PROJECT_ROOM_COORDINATOR_PREVIEW_ID,
    'Project Room coordinator',
  ],
  schedules: ['project-schedules', 'Project schedules'],
  'open-factory': [PROJECT_OPEN_FACTORY_PREVIEW_ID, 'Factory inspection'],
  'open-factory-runs': [
    OPEN_FACTORY_RUNS_PREVIEW_ID,
    'The Factory runs preview',
  ],
} as const;
/**
 * Sections whose preview has retired. A current host lists a graduated
 * entry for each, read as on; an older host still lists its own choice.
 * They are ordinary sections, not grouped under Previews.
 */
const RETIRED_PREVIEW_SECTIONS: ReadonlySet<string> = new Set([
  'coordinator',
  'schedules',
]);
/** Sections whose retired preview became a Station setting, and where it is. */
const SETTING_SECTIONS: Readonly<Record<string, string>> = {
  schedules: '/settings?view=agent-runs&highlight=project-schedules',
};
const loadGeneral = () => import('./project-settings/GeneralSection');
const loadWorkspace = () => import('./project-settings/WorkspaceSection');
const loadSharedTaskAgent = () =>
  import('./project-settings/SharedTaskAgentSetup').then(
    ({ SharedTaskAgentSetup }) => ({ default: SharedTaskAgentSetup }),
  );
const loadChat = () => import('./project-settings/ChatDefaultsSection');
const loadTools = () =>
  import('./project-settings/ToolsSection').then(({ ToolsSection }) => ({
    default: ToolsSection,
  }));
const loadViews = () => import('./project-settings/ViewsSection');
const loadPullRequests = () =>
  import('./project-settings/ProjectPullRequestSettings');
const loadPeople = () =>
  import('./project-settings/AccessSection').then(({ AccessSection }) => ({
    default: AccessSection,
  }));
const loadMemory = () =>
  import('./project-settings/MemorySection').then(({ MemorySection }) => ({
    default: MemorySection,
  }));
const loadUsage = () =>
  import('./project-settings/ProjectUsageSection').then(
    ({ ProjectUsageSection }) => ({ default: ProjectUsageSection }),
  );
const loadCoordinator = () =>
  import('./project-settings/RoomCoordinatorSection').then(
    ({ RoomCoordinatorSection }) => ({ default: RoomCoordinatorSection }),
  );
const loadSchedules = () =>
  import('./project-settings/ProjectSchedulesSection').then(
    ({ ProjectSchedulesSection }) => ({ default: ProjectSchedulesSection }),
  );
const loadTaskConnections = () =>
  import('./project-settings/TaskConnectionsSection').then(
    ({ TaskConnectionsSection }) => ({ default: TaskConnectionsSection }),
  );
const loadFactory = () =>
  import('./project-settings/ProjectOpenFactorySection').then(
    ({ ProjectOpenFactorySection }) => ({ default: ProjectOpenFactorySection }),
  );
const loadFactoryRuns = () =>
  import('./project-settings/ProjectOpenFactoryRunsSection').then(
    ({ ProjectOpenFactoryRunsSection }) => ({
      default: ProjectOpenFactoryRunsSection,
    }),
  );
const pending = <SkeletonBlock count={2} label="Loading settings" />;

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object')
    return false;
  const left = Object.entries(a);
  return (
    left.length === Object.keys(b).length &&
    left.every(
      ([key, value]) =>
        Object.hasOwn(b, key) && same(value, Reflect.get(b, key)),
    )
  );
}

/**
 * A phone's fields lose height when the save bar grows (a draft starts, a hint
 * or a refusal appears) or a keyboard opens. Keep the focused control in view
 * then. Typing alone never resizes them, and a textarea follows its own caret.
 */
function keepFocusInView(fields: HTMLDivElement | null) {
  if (!fields || typeof ResizeObserver === 'undefined') return;
  let height = 0;
  const observer = new ResizeObserver(() => {
    const previous = height;
    height = fields.getBoundingClientRect().height;
    const focused = document.activeElement;
    if (
      height < previous &&
      fields.contains(focused) &&
      !(focused instanceof HTMLTextAreaElement)
    )
      focused?.scrollIntoView({ block: 'nearest' });
  });
  observer.observe(fields);
  return () => observer.disconnect();
}

type Save = {
  form: ProjectForm;
  changes: Record<string, unknown>;
  feedback?: AgentFeedbackSwitches;
};

export function ProjectSettingsView({ slug }: { slug: string }) {
  const authority = useHostRequestAuthorityScope();
  const query = useScopedProjectQuery(slug, { refetchOnMount: 'always' });
  const conflict = isAccountIdentityConflict(query.error);
  if (!query.data || conflict) {
    return (
      <div className="project-settings__body">
        {query.isError ? (
          authority && conflict ? (
            <AccountIdentityConflict
              apiBase={authority.apiBase}
              cause={query.error}
              onRecovered={() => void query.refetch()}
            />
          ) : (
            <ErrorState
              title="Couldn't load project settings"
              action={
                <Button onClick={() => void query.refetch()}>Retry</Button>
              }
            />
          )
        ) : (
          pending
        )}
      </div>
    );
  }
  return (
    <ProjectSettingsEditor
      key={JSON.stringify([slug, authority?.authorityKey])}
      project={query.data}
      onRefresh={() => void query.refetch()}
    />
  );
}

function ProjectSettingsEditor({
  project,
  onRefresh,
}: {
  project: ProjectConfig;
  onRefresh(): void;
}) {
  const { slug } = project;
  const authority = useHostRequestAuthorityScope();
  const { navigate } = useNavigation();
  const mobile = useIsMobile();
  const { flags, previewsLoading } = useSurfaceVisibility();
  const secondStation = useSecondStation({ ask: true });
  const coordinator = useProjectRoomCoordinatorCapability(
    flags.has(PROJECT_ROOM_COORDINATOR_PREVIEW_ID),
  );
  const capability = useProjectSettingsCapabilities(
    authority?.apiBase,
    !!authority?.isCurrent(),
  );
  const graduated = capability.data?.instructions === true;
  const viewsOutdated = capability.data?.views === false;
  const editorRef = useRef<HTMLDivElement>(null);
  const scrollPanel = useCallback(
    () =>
      editorRef.current?.querySelector<HTMLElement>(
        '.project-settings__scroll',
      ),
    [],
  );
  const { activeSection, hasSection, hrefForSection, navigateToSection } =
    useSectionNavigation(SECTION_IDS, 'general', {
      scrollPanel: mobile ? scrollPanel : undefined,
      focusIdForSection: sectionHeadingId,
      sectionAliases: ALIASES,
    });
  const repository = useProjectPullRequestContext(
    slug,
    project.workingDirectory,
  );
  const context = repository.isFetching ? undefined : repository.data;
  const git = useGitStatusQuery(
    project.workingDirectory
      ? { projectSlug: slug, workingDir: project.workingDirectory }
      : null,
    {
      enabled: activeSection === 'pull-requests' && context?.available !== true,
    },
  );
  const forge =
    context?.available &&
    (context.provider === 'github' || context.provider === 'gitlab');
  const shared = isProjectShared(project);
  const sharing = useProjectSharingEnablement(slug, authority, !shared);
  const people =
    shared ||
    (sharing.data !== undefined && sharing.data.enable !== 'unavailable');
  const layouts = useProjectLayoutsQuery(slug, { enabled: mobile });
  const feedbackAvailable =
    flags.has(PULL_REQUEST_FEEDBACK_PREVIEW_ID) &&
    !!forge &&
    context.automation?.taskBranchDiscovery === true;
  const feedbackDefaults = useAgentFeedbackDefaults(
    slug,
    activeSection === 'pull-requests' && feedbackAvailable,
  );
  const [form, setForm] = useState<ProjectForm | null>(() =>
    buildProjectForm(project),
  );
  const [savedForm, setSavedForm] = useState(() => buildProjectForm(project));
  const [feedback, setFeedback] = useState<AgentFeedbackSwitches>();
  const [partial, setPartial] = useState(false);
  const mutation = useUpdateProjectMutation();
  const hydratedProject = useRef(project);
  const acceptedProject = useRef<ProjectConfig | undefined>(undefined);
  const changedFeedback =
    feedback &&
    !Object.entries(feedback).every(
      ([key, value]) =>
        feedbackDefaults.data &&
        Reflect.get(feedbackDefaults.data.settings, key) === value,
    )
      ? feedback
      : undefined;
  const dirty = !same(form, savedForm) || !!changedFeedback;

  useEffect(() => {
    if (hydratedProject.current === project || dirty) return;
    hydratedProject.current = project;
    const current = buildProjectForm(project);
    setForm(current);
    setSavedForm(current);
  }, [dirty, project]);

  function acceptProject(saved: ProjectConfig, input: Save) {
    const baseline = buildProjectForm(saved);
    setSavedForm(baseline);
    setForm((current) => (same(current, input.form) ? baseline : current));
  }

  async function readBack(input: Save) {
    if (!authority?.isCurrent()) return 'unknown';
    const saved = await getProject(authority.apiBase, slug, {
      requestScope: authority,
    });
    if (!authority.isCurrent()) return 'unknown';
    if (
      !Object.entries(input.changes).every(([field, expected]) => {
        if (field === 'rulesAdopted')
          return saved.legacyRulesResolution === 'copied';
        if (field === 'rulesDismissed')
          return saved.legacyRulesResolution === 'dismissed';
        // Only the no is stored; without it Station copies.
        if (field === 'copyEngineChats')
          return (saved.copyEngineChats !== false) === expected;
        const actual = Reflect.get(saved, field);
        return (
          same(actual, expected) ||
          (actual === undefined &&
            (expected === null ||
              expected === '' ||
              expected === false ||
              (field === 'defaultEnvironment' &&
                same(expected, { kind: 'current' }))))
        );
      })
    )
      return 'absent';
    acceptedProject.current = saved;
    if (input.feedback) {
      const current = await getProjectPullRequestFeedbackDefaults(
        authority.apiBase,
        slug,
        { requestScope: authority },
      );
      if (!authority.isCurrent()) return 'unknown';
      if (
        !Object.entries(input.feedback).every(
          ([field, value]) => Reflect.get(current.settings, field) === value,
        )
      ) {
        setPartial(Object.keys(input.changes).length > 0);
        return 'absent';
      }
    }
    return 'applied';
  }

  const write = useConfirmedWrite<Save, ProjectConfig | undefined>({
    write: async (input) => {
      if (!authority?.isCurrent())
        throw new Error('Station connection changed.');
      acceptedProject.current = undefined;
      setPartial(false);
      if (Object.keys(input.changes).length) {
        const saved: ProjectConfig = await mutation.mutateAsync({
          slug,
          ...input.changes,
          requestScope: authority,
        });
        if (!authority.isCurrent())
          throw new Error('Station connection changed.');
        hydratedProject.current = project;
        acceptProject(saved, input);
      }
      if (input.feedback) {
        try {
          await writeProjectPullRequestFeedbackDefaults(
            authority.apiBase,
            slug,
            input.feedback,
            { requestScope: authority },
          );
        } catch (error) {
          setPartial(Object.keys(input.changes).length > 0);
          throw error;
        }
      }
      if ((await readBack(input)) !== 'applied')
        throw new Error('Station did not confirm project settings.');
      return acceptedProject.current;
    },
    readBack,
    onSaved: (saved, input) => {
      if (!authority?.isCurrent()) return;
      const verified = saved ?? acceptedProject.current;
      if (verified) {
        hydratedProject.current = project;
        acceptProject(verified, input);
      }
      setFeedback(undefined);
      setPartial(false);
      if (input.feedback) void feedbackDefaults.refetch();
      onRefresh();
    },
  });

  function discard() {
    if (write.pending) return false;
    setForm(savedForm);
    setFeedback(undefined);
    setPartial(false);
    write.reset();
    return true;
  }
  const { DiscardModal } = useUnsavedGuard(dirty || write.pending, discard);
  const list = mobile && !hasSection;
  const openedSection = useRef<string | undefined>(undefined);
  // Leaving a section for the phone's list removes the focused control. Go to
  // the link that opened it, unless a dialog or the dock holds the focus.
  useLayoutEffect(() => {
    const opened = openedSection.current;
    openedSection.current = mobile && !list ? activeSection : undefined;
    const editor = editorRef.current;
    const focused = document.activeElement;
    if (
      !list ||
      !opened ||
      !editor ||
      (focused !== document.body && !editor.contains(focused))
    )
      return;
    const href = hrefForSection(opened);
    [...editor.querySelectorAll('a')]
      .find((link) => link.getAttribute('href') === href)
      ?.focus();
  }, [activeSection, hrefForSection, list, mobile]);
  if (!form) return pending;
  const setField: SetProjectField = (key, value) => {
    if (write.state.kind === 'refused' || write.state.kind === 'saved')
      write.reset();
    setForm((current) => (current ? { ...current, [key]: value } : current));
  };
  const blocked = !form.name.trim()
    ? 'Enter a project name.'
    : form.goal.length > PROJECT_GOAL_MAX_CHARS
      ? 'Shorten the goal to 200 characters.'
      : Math.max(
            form.views?.order?.length ?? 0,
            form.views?.hidden?.length ?? 0,
          ) > 64
        ? 'Keep at most 64 views in each list.'
        : form.icon !== savedForm.icon
          ? projectIconInputProblem(form.icon ?? '')
          : undefined;

  function save() {
    if (
      !form ||
      blocked ||
      write.pending ||
      !dirty ||
      write.state.kind === 'unconfirmed'
    )
      return;
    const options = {
      projectCoordination: true,
      agentInstructions: graduated,
      views: !viewsOutdated,
    };
    const payload = buildProjectSavePayload(
      form,
      normalizeWorkingDirectory(form.workingDirectory ?? ''),
      savedForm,
      options,
    );
    const baseline = buildProjectSavePayload(
      savedForm,
      normalizeWorkingDirectory(savedForm.workingDirectory ?? ''),
      savedForm,
      options,
    );
    const changes = Object.fromEntries(
      Object.entries(payload).filter(
        ([key, value]) =>
          value !== undefined && !same(Reflect.get(baseline, key), value),
      ),
    );
    void write.run({ form, changes, feedback: changedFeedback });
  }

  const settingsPath = `/projects/${encodeURIComponent(slug)}/settings`;
  const repositoryPending = !context && !repository.isError;
  const previewSection = PREVIEWS[activeSection as keyof typeof PREVIEWS];
  const previewAllowed = (id: keyof typeof PREVIEWS) =>
    flags.has(PREVIEWS[id][0]) &&
    (id !== 'coordinator' || coordinator.data === true);
  // Task connections need another Station to connect to; with one, the
  // section is not listed (its route stays and says why).
  const needsSecondStation =
    activeSection === 'task-connections' && !secondStation;
  const values: Record<string, string | undefined> = {
    general: form.name,
    workspace: [
      form.workingDirectory?.split(/[\\/]/).filter(Boolean).at(-1),
      form.defaultWorkspaceIsolation === 'inherit'
        ? 'Station default'
        : workspaceModeCopy[form.defaultWorkspaceIsolation].short,
    ]
      .filter(Boolean)
      .join(' · '),
    tools: form.toolDefaults?.mcpServers?.length
      ? `${form.toolDefaults.mcpServers.length} tool servers`
      : 'None',
    views: visibleProjectViews(layouts.data ?? [], form.views)
      .map(({ name }) => name)
      .join(', '),
    'pull-requests': form.pullRequestWatch?.enabled ? 'Watching' : 'Off',
  };
  const visible = SECTIONS.filter(([id]) =>
    id === 'pull-requests'
      ? repository.isError || !!forge
      : id === 'people'
        ? people
        : id === 'task-connections'
          ? secondStation
          : id in PREVIEWS
            ? previewAllowed(id as keyof typeof PREVIEWS)
            : true,
  );
  const firstPreview = visible.find(
    ([id]) => id in PREVIEWS && !RETIRED_PREVIEW_SECTIONS.has(id),
  )?.[0];
  const navigation = {
    label: 'Project settings sections',
    items: visible.map(([key, label]) => ({
      key,
      label,
      href: hrefForSection(key),
      value: values[key],
      groupLabel: key === firstPreview ? 'Previews' : undefined,
    })),
    activeKey: activeSection,
    showSelection: !list,
    onNavigate: navigateToSection,
  };
  const headingId = sectionHeadingId(activeSection);
  const title = SECTIONS.find(([id]) => id === activeSection)?.[1] ?? 'General';

  let unavailable: React.ReactNode;
  if (needsSecondStation) {
    unavailable = (
      <Empty
        label="Task connections need another Station"
        description="Save another Station on this device or pair it with this Station."
        action={
          <Button onClick={() => navigate(stationSectionPath('stations'))}>
            Add a Station
          </Button>
        }
      />
    );
  } else if (
    previewSection &&
    !previewAllowed(activeSection as keyof typeof PREVIEWS)
  ) {
    unavailable =
      previewsLoading ||
      (activeSection === 'coordinator' && coordinator.isPending) ? (
        pending
      ) : (
        <Empty
          label={`${previewSection[1]} is off`}
          description={
            SETTING_SECTIONS[activeSection]
              ? `Turn it on in Settings › Agent runs to use ${title} here.`
              : `Turn it on in Settings › Feature previews to use ${title} here.`
          }
          action={
            <Button
              onClick={() =>
                navigate(
                  SETTING_SECTIONS[activeSection] ??
                    '/settings?view=feature-previews&highlight=feature-previews',
                )
              }
            >
              {SETTING_SECTIONS[activeSection]
                ? 'Open Agent runs'
                : 'Enable it in Feature previews'}
            </Button>
          }
        />
      );
  } else if (
    activeSection === 'pull-requests' &&
    (!forge || repository.isError)
  ) {
    unavailable = repositoryPending ? (
      pending
    ) : repository.isError ? (
      <ErrorState
        title="Couldn't check the remote"
        action={
          <Button onClick={() => void repository.refetch()}>Retry</Button>
        }
      />
    ) : (
      <Empty
        label={
          (git.data?.isRepo === false && !git.data.folderMissing) ||
          !project.workingDirectory
            ? 'This folder has no Git repository'
            : 'No remote'
        }
        description={
          (git.data?.isRepo === false && !git.data.folderMissing) ||
          !project.workingDirectory
            ? 'Pull requests need a Git folder with a GitHub or GitLab remote.'
            : 'Push this repo to GitHub or GitLab to use pull requests.'
        }
        action={
          <Button onClick={() => navigateToSection('workspace')}>
            Choose a folder
          </Button>
        }
      />
    );
  } else if (activeSection === 'people' && !people) {
    unavailable = sharing.isPending ? (
      pending
    ) : (
      <Empty
        label="Sharing isn't set up"
        description="Add people to this Station first."
        action={
          <Button onClick={() => navigate(stationSectionPath('people'))}>
            Open Station › People
          </Button>
        }
      />
    );
  }

  const saveBar = (
    <DraftSaveBar
      dirty={dirty}
      state={write.state}
      onSave={save}
      onDiscard={discard}
      onCheck={() => void write.check()}
      onRetry={save}
      onFix={
        activeSection === 'general'
          ? undefined
          : () => navigateToSection('general')
      }
      saveBlockedReason={blocked}
      placement={mobile ? 'footer' : 'header'}
    />
  );
  const fields = { slug, form, setField };
  function renderSection() {
    switch (activeSection) {
      case 'workspace':
        return (
          <LazyBoundary
            load={loadWorkspace}
            componentProps={{
              ...fields,
              savedFolder: project.workingDirectory,
              repository: context,
              remoteDisplay: project.repositoryDisplay,
            }}
            pending={pending}
          />
        );
      case 'chat-defaults':
        return (
          <>
            <LazyBoundary
              load={loadChat}
              componentProps={{ ...fields, coordinationOn: true }}
              pending={pending}
            />
            {fields.form.workingDirectory && (
              <PageSection>
                <CopyEngineChatsRow
                  id="project-copy-engine-chats"
                  checked={fields.form.copyEngineChats}
                  onChange={(checked) =>
                    fields.setField('copyEngineChats', checked)
                  }
                />
                <CopiedChatsRow
                  project={slug}
                  projectName={savedForm.name}
                  copying={savedForm.copyEngineChats}
                  changing={
                    write.pending ||
                    fields.form.copyEngineChats !== savedForm.copyEngineChats ||
                    fields.form.workingDirectory !== savedForm.workingDirectory
                  }
                />
              </PageSection>
            )}
            {flags.has('shared-task-agents') && (
              <LazyBoundary
                load={loadSharedTaskAgent}
                componentProps={{ project }}
                surface={{
                  id: 'shared-task-agent-setup',
                  label: 'shared Task agent setup',
                }}
                pending={pending}
              />
            )}
          </>
        );
      case 'tools':
        return (
          <LazyBoundary
            load={loadTools}
            componentProps={{ slug, form: fields.form, setForm }}
            pending={pending}
          />
        );
      case 'views':
        return (
          <LazyBoundary
            load={loadViews}
            componentProps={{
              project,
              preferences: form?.views,
              onChange: (value) => setField('views', value),
              outdated: viewsOutdated,
              onRefresh,
            }}
            pending={pending}
          />
        );
      case 'pull-requests':
        return (
          <LazyBoundary
            load={loadPullRequests}
            componentProps={{
              available:
                context?.available === true &&
                context.automation?.feedback === true,
              watch: form?.pullRequestWatch,
              setField,
              feedback,
              defaults: feedbackAvailable ? feedbackDefaults : undefined,
              onFeedbackChange: setFeedback,
            }}
            pending={pending}
          />
        );
      case 'people':
        return (
          <LazyBoundary
            load={loadPeople}
            componentProps={{ slug, projectId: project.id }}
            pending={pending}
          />
        );
      case 'memory':
        return (
          <LazyBoundary
            load={loadMemory}
            componentProps={{ slug }}
            pending={pending}
          />
        );
      case 'usage':
        return (
          <LazyBoundary
            load={loadUsage}
            componentProps={{ slug }}
            pending={pending}
          />
        );
      case 'coordinator':
        return (
          <LazyBoundary
            load={loadCoordinator}
            componentProps={{
              slug,
              settings: project.roomCoordinator,
              onSaved: onRefresh,
            }}
            pending={pending}
          />
        );
      case 'task-connections':
        return (
          authority && (
            <LazyBoundary
              load={loadTaskConnections}
              componentProps={{
                scope: authority,
                slug,
                projectId: project.id,
                sources: () =>
                  navigate(`/projects/${encodeURIComponent(slug)}/files`),
              }}
              pending={pending}
            />
          )
        );
      case 'open-factory':
        return (
          authority && (
            <LazyBoundary
              load={loadFactory}
              componentProps={{ slug, projectId: project.id, authority }}
              pending={pending}
            />
          )
        );
      case 'open-factory-runs':
        return (
          authority && (
            <LazyBoundary
              load={loadFactoryRuns}
              componentProps={{ projectId: project.id, authority }}
              pending={pending}
            />
          )
        );
      case 'schedules':
        return (
          <LazyBoundary
            load={loadSchedules}
            componentProps={{
              projectId: project.id,
              projectName: fields.form.name,
              held: project.lifecycle !== undefined,
            }}
            pending={pending}
          />
        );
      default:
        return (
          <LazyBoundary
            load={loadGeneral}
            componentProps={{
              project,
              form: fields.form,
              savedForm,
              setForm,
              setField,
              // Only a confirmed lack of support should ask for an update.
              instructionsAvailable: capability.data?.instructions,
              graduated,
              pauseEnabled: true,
            }}
            pending={pending}
          />
        );
    }
  }

  return (
    <div
      ref={editorRef}
      className={`project-settings__editor page-columns${mobile ? ' project-settings__editor--phone' : ''}`}
    >
      {mobile ? (
        list && (
          <ProjectSettingsPhoneNav
            {...navigation}
            slug={slug}
            shared={shared}
            form={form}
          />
        )
      ) : (
        <SectionNavigation {...navigation} />
      )}
      <div className="page-columns__main project-settings__content">
        {!list && (
          <div
            ref={mobile ? keepFocusInView : undefined}
            className="project-settings__scroll"
          >
            {mobile && (
              <InlineLink
                to={settingsPath}
                navigateTo={() => navigateToSection('')}
                className="project-settings__back"
              >
                <span aria-hidden="true">‹ </span>Settings
              </InlineLink>
            )}
            <div className="project-settings__title">
              <h2 id={headingId} tabIndex={-1}>
                <CustomizeDetailTitle icon={<SettingsGlyph />} name={title} />
              </h2>
              {!mobile && !unavailable && saveBar}
            </div>
            {partial && (
              <p role="status">
                Some settings were saved. Unsaved changes are kept here until
                you retry.
              </p>
            )}
            {unavailable ?? (
              <fieldset
                className="project-settings__fields card-stack"
                aria-labelledby={headingId}
                disabled={write.pending}
              >
                {renderSection()}
              </fieldset>
            )}
          </div>
        )}
        {mobile && !unavailable && saveBar}
      </div>
      <DiscardModal />
    </div>
  );
}
