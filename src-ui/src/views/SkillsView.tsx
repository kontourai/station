import {
  SKILL_CHANGED_CODE,
  type Skill,
  type SkillWriteRefusal,
  type SkillWriteRefusalReason,
} from '@kontourai/station-contracts/catalog';
import {
  resolveSkillCommandName,
  skillCommandNameError,
} from '@kontourai/station-contracts/skill-command';
import { serializeSkillMarkdown } from '@kontourai/station-contracts/skill-markdown';
import {
  type SkillImportFile,
  type SkillImportResultRow,
  useCreateLocalSkillMutation,
  useImportSkills,
  useRunSkill,
  useSkillQuery,
  useSkillsQuery,
  useUninstallSkillMutation,
  useUpdateLocalSkillMutation,
} from '@kontourai/station-sdk';
import { useSetupImportSourcesQuery } from '@kontourai/station-sdk/setup-imports-query';
import { applyReturnFocus } from '@kontourai/station-shared/return-focus';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { agentPagePath } from '../app-shell/agent-routes';
import {
  skillDetailPath,
  skillNameForSelection,
} from '../app-shell/skill-routes';
import { ActionOverflowMenu } from '../components/ActionOverflowMenu';
import { ActionRow } from '../components/ActionRow';
import { Button } from '../components/Button';
import { ChangedElsewhereLine } from '../components/ChangedElsewhere';
import { DetailHeader } from '../components/DetailHeader';
import { FilterChips } from '../components/FilterChips';
import { InlineLink } from '../components/InlineLink';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { ImportSkillsModal } from '../components/modals/ImportSkillsModal';
import { ReplaceNewerDialog } from '../components/modals/ReplaceNewerDialog';
import { SkillRunModal } from '../components/modals/SkillRunModal';
import { PageSection } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import { destinationIcon } from '../components/project-sidebar/destination-icons';
import { SplitPaneLayout } from '../components/SplitPaneLayout';
import { CodexPromptImportDialog } from '../components/setup/CodexPromptImportDialog';
import { ErrorState, SkeletonBlock } from '../components/state';
import { Tag } from '../components/Tag';
import { useAgents } from '../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../contexts/ApiBaseContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import { useNavigation } from '../contexts/NavigationContext';
import { useToast } from '../contexts/ToastContext';
import { useLaunchChat } from '../hooks/useActiveChatSessions';
import { useCloseShortcut } from '../hooks/useCloseShortcut';
import { useIsMobile } from '../hooks/useIsMobile';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { useUrlSelection } from '../hooks/useUrlSelection';
import { skillUsers } from '../lib/agentAttachments';
import { stationViewReadQueryOptions } from '../lib/queryDefaults';
import type { SkillFilter } from '../types';
import { userFacingErrorMessage } from '../utils/errorText';
import { formatDateTime } from '../utils/relativeTime';
import { describeStationFailure } from '../utils/stationFailure';
import { SkillCommandSection } from './skills/SkillCommandSection';
import { SkillContentPreview } from './skills/SkillContentPreview';
import {
  buildSkillFilename,
  buildSkillListItems,
  buildSkillPayload,
  EMPTY_SKILL_FORM,
  filterSkills,
  formatSkillDetailStats,
  formCommandWord,
  formVariables,
  rebaseSkillForm,
  SKILL_FIELD_LABEL,
  SKILLS_SUBTITLE,
  type SkillForm,
  type SkillFormField,
  skillAddedAt,
  skillDetailToForm,
  skillFieldText,
  skillSourceLabel,
} from './skills/skill-view-utils';
import './editor-layout.css';
import './page-layout.css';
import './skills-view.css';

/**
 * What to DO about each refusal — keyed by the server's reason code, because the
 * remedies are not the same sentence. A plugin-served prompt has no registry
 * entry to install; a name that cannot be a directory name needs a rename, not
 * an install. Appending one fixed remedy to every reason made the closed union
 * real in the type and unrealised in the product (review medium).
 *
 * A `Record` over the union rather than a lookup with a default, so adding a
 * reason code fails to COMPILE until someone decides what to say about it.
 */
const SKILL_WRITE_REMEDY: Record<SkillWriteRefusalReason, string> = {
  'served-in-place': 'The plugin that provides it is what to change.',
  'canonical-package': 'Install it into your workspace to author it here.',
  'outside-writable-root': 'Install it into your workspace to author it here.',
  'unresolvable-name': 'Rename it to author it here.',
  'directory-name-mismatch':
    "Rename the directory, or the skill's own name, so the two match.",
  'containment-unreadable':
    'Check the path it sits at — a broken link or an unreadable folder is in the way.',
};

/**
 * The refusal sentence: WHAT is wrong, in Station's own words, then WHAT TO DO,
 * chosen by the reason code.
 *
 * `reason` arrives over HTTP from a server that may be NEWER than this build —
 * this change itself adds reason codes the previous build does not know, so a
 * desktop app on that build meeting this server is the live case, not a
 * hypothetical. Two
 * ways an unrecognised code used to reach the reader as prose, both closed
 * here: a plain lookup rendered `undefined`, and a lookup for an INHERITED key
 * (`constructor`, `toString`) rendered JavaScript source — native-code strings
 * and an object constructor, straight into a paragraph the reader takes for
 * Station's explanation. `Object.hasOwn` is what makes the table's own keys the
 * only ones that answer; the `Record` type keeps the union exhaustive at
 * COMPILE time, and neither guard weakens that.
 *
 * An unrecognised code drops the remedy and keeps the description. Save is
 * withheld either way — `editableLocal` reads `writable === true` and never
 * this text.
 */
function skillWriteRefusalNote(refusal: SkillWriteRefusal): string {
  const remedy = Object.hasOwn(SKILL_WRITE_REMEDY, refusal.reason)
    ? SKILL_WRITE_REMEDY[refusal.reason]
    : undefined;
  return remedy ? `${refusal.detail} ${remedy}` : refusal.detail;
}

function skillMutationRefusal(error: unknown): SkillWriteRefusal | undefined {
  if (
    !(error instanceof Error) ||
    !('code' in error) ||
    error.code !== 'skill-not-owned' ||
    !('details' in error)
  )
    return;
  const details = error.details;
  if (
    !details ||
    typeof details !== 'object' ||
    !('reason' in details) ||
    typeof details.reason !== 'string' ||
    !('packageDirectory' in details) ||
    typeof details.packageDirectory !== 'string' ||
    !Object.hasOwn(SKILL_WRITE_REMEDY, details.reason)
  )
    return;
  return {
    reason: details.reason as SkillWriteRefusalReason,
    detail: 'The skill package was read-only when Station checked.',
    packageDirectory: details.packageDirectory,
  };
}

const FILTERS: readonly { value: SkillFilter | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'written', label: 'Written by you' },
  { value: 'added', label: 'Added using Browse' },
  { value: 'apps', label: 'From apps' },
  { value: 'command', label: 'Has a command' },
];

export function SkillsView({
  basePath = '/skills',
  filter,
  browse,
}: {
  basePath?: string;
  filter?: SkillFilter;
  browse?: ReactNode;
}) {
  const { selectedId: rawSelectedId } = useUrlSelection(basePath);
  const selectedId = skillNameForSelection(rawSelectedId);
  const [search, setSearch] = useState('');
  const [isCreating, setIsCreating] = useState(rawSelectedId === 'new');
  const [isEditing, setIsEditing] = useState(false);
  const [pendingCreatedSkill, setPendingCreatedSkill] = useState<string | null>(
    null,
  );
  const [showRunModal, setShowRunModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showCodexImport, setShowCodexImport] = useState(false);
  // Offered only when this Station can read a Codex prompts folder. The
  // check is operator-only, so anyone else simply does not see the entry.
  const codexPromptsAvailable =
    useSetupImportSourcesQuery(stationViewReadQueryOptions).data?.some(
      (source) => source.id === 'codex-prompts' && source.available,
    ) ?? false;
  const [importResults, setImportResults] = useState<
    SkillImportResultRow[] | null
  >(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [writeFailure, setWriteFailure] = useState<{
    selection: string | null;
    authorityKey: string | undefined;
    refusal: SkillWriteRefusal;
  }>();
  const splitPaneSelectedId = isCreating ? '__new__' : selectedId;
  const [form, setForm] = useState<SkillForm>(EMPTY_SKILL_FORM);
  const formRef = useRef(form);
  formRef.current = form;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  // The saved version the draft started from, and the draft last sent.
  const baseRef = useRef<{ name: string; form: SkillForm } | null>(null);
  const submittedRef = useRef<SkillForm | undefined>(undefined);
  const [changedElsewhere, setChangedElsewhere] = useState<{
    fields: readonly SkillFormField[];
    comparing: boolean;
  } | null>(null);
  const selectionRef = useRef(rawSelectedId);
  selectionRef.current = rawSelectedId;
  const { navigate, pathname } = useNavigation();
  const { showToast } = useToast();
  const { apiBase } = useApiBase();
  const requestAuthorityScope = useHostRequestAuthorityScope();
  const mutationRefusal =
    writeFailure?.selection === rawSelectedId &&
    writeFailure?.authorityKey === requestAuthorityScope?.authorityKey
      ? writeFailure?.refusal
      : undefined;
  const select = useCallback(
    (id: string) =>
      navigate(skillDetailPath(id, basePath), filter ? { filter } : undefined),
    [basePath, filter, navigate],
  );
  const deselect = useCallback(
    () => navigate(basePath, filter ? { filter } : undefined),
    [basePath, filter, navigate],
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const removalFrameRef = useRef<number | null>(null);
  const removalAttemptRef = useRef(0);
  const removalScopeRef = useRef({ rawSelectedId, pathname, apiBase, filter });
  const [removal, setRemoval] = useState<{
    scope: typeof removalScopeRef.current;
    authority: typeof requestAuthorityScope;
    trigger: HTMLElement;
  } | null>(null);
  if (
    removalScopeRef.current.rawSelectedId !== rawSelectedId ||
    removalScopeRef.current.pathname !== pathname ||
    removalScopeRef.current.apiBase !== apiBase ||
    removalScopeRef.current.filter !== filter
  ) {
    removalScopeRef.current = { rawSelectedId, pathname, apiBase, filter };
  }
  useEffect(
    () => () => {
      removalAttemptRef.current += 1;
      if (removalFrameRef.current !== null)
        cancelAnimationFrame(removalFrameRef.current);
    },
    [],
  );
  const agents = useAgents();
  const launchChat = useLaunchChat(apiBase);

  // SHELL-09: this read `const isLoading = false`, so for the ~2.2s the skills
  // query was in flight the list panel rendered its DEFINITIVE empty state —
  // "No installed skills yet", with a CTA to create one — and then replaced it
  // with 24 installed skills (reproduced 3/3). A loading flag nothing derives
  // is the label-vs-derivation defect in its purest form: the view had the
  // fact and threw it away. `isPending` is the initial-read signal (a
  // background refetch must NOT blank a populated list back to skeletons).
  //
  // The `= []` default is the second half of the same defect: a
  // FAILED read also settles with no data, so `isPending === false` plus an
  // empty array rendered "No installed skills yet" over a 500 — a definitive
  // claim about the user's Guidance that Station had not measured. `error` is
  // read here and handed to the pane, which renders the failure instead.
  const {
    data: localRaw = [],
    error: skillsError,
    isPending: isLoading,
    refetch: refetchSkills,
  } = useSkillsQuery();

  // `source: s.source || 'local'` used to sit here, coercing an unrecorded
  // source into a claim the server had declined to make — and `editableLocal`
  // read exactly that coerced value, so a package with no install record was
  // offered a Save on the strength of the coercion. Editability now derives
  // from the server's `writable` (#1655), and `source` is carried through as
  // sent: nothing in this view reads it any more (the row chip and the detail
  // heading both derive from `origin`).
  const localSkills: Skill[] = localRaw.map((s: any) => ({
    ...s,
    name: s.name || s.id,
    installedVersion: s.version,
    installed: true,
    updateAvailable: false,
  }));

  const skills = localSkills;

  const filtered = useMemo(
    () => filterSkills(skills, search, filter),
    [skills, search, filter],
  );

  // The band header and the row chip say the same derived thing on purpose:
  // the rail is short and the built-in band is long, so a row scrolled away
  // from its header still has to answer "where is this from?" on its own
  // (#1582 D6). Both read the one `source` the builder derived, so they cannot
  // disagree.
  const items = useMemo(
    () =>
      buildSkillListItems(filtered).map(({ source, ...item }) => ({
        ...item,
        section: source,
        badge: <Tag className="skill-source-chip">{source}</Tag>,
      })),
    [filtered],
  );

  // the CURRENT TAB's collection with no query
  // applied — so a tab that itself has zero matches (e.g. no skill is a
  // command yet) reads as genuinely empty, never as "your search matched
  // nothing" the moment a stale query also happens to be typed. Search
  // alone emptying a populated tab still routes to FilteredEmpty.
  const tabFiltered = useMemo(
    () => filterSkills(skills, '', filter),
    [skills, filter],
  );
  const selected = skills.find((skill) => skill.name === selectedId);
  const selectedSkillName =
    !isCreating && selected?.installed ? selected.name : undefined;
  // The detail pane's states derive from the DETAIL read, not the list
  // entry: the list only proves the skill exists, while the detail carries
  // the body the form edits. A guard on `!!selectedSkillName` keeps a
  // disabled/absent query (nothing selected, or the create form) from
  // reading as "loading".
  const {
    data: selectedSkillDetail,
    error: detailError,
    isPending: detailPending,
    refetch: refetchSkillDetail,
  } = useSkillQuery(selectedSkillName, {
    enabled: !!selectedSkillName,
  });
  const detailLoading = !!selectedSkillName && detailPending;
  const detailFailed = !!selectedSkillName && !!detailError;
  // No action may operate on a body that is not the selected skill's: while
  // the detail is in flight or failed, Test/Export/Duplicate/Save/Remove are
  // all gated on this
  const detailBusy = detailLoading || detailFailed;

  // A skill created from the commands list — or from Commands' "+ New
  // command" — starts as a command, because that is what the reader asked for.
  // Everywhere else a new skill is a plain skill until someone says otherwise.
  // Memoised because it is an effect dependency: a fresh object every render
  // would re-run that effect every render and wipe the form being typed into.
  const newSkillForm: SkillForm = useMemo(
    () => ({
      ...EMPTY_SKILL_FORM,
      commandEnabled: filter === 'command',
    }),
    [filter],
  );

  const createLocalMutation = useCreateLocalSkillMutation();
  const uninstallMutation = useUninstallSkillMutation();
  const updateLocalMutation = useUpdateLocalSkillMutation();
  const runSkillMutation = useRunSkill();
  function handleRemoveSkill(name: string) {
    const scope = removalScopeRef.current;
    const authority = requestAuthorityScope;
    const attempt = ++removalAttemptRef.current;
    if (removalFrameRef.current !== null) {
      cancelAnimationFrame(removalFrameRef.current);
      removalFrameRef.current = null;
    }
    uninstallMutation.mutate(name, {
      onSuccess: () => {
        showToast('Skill removed', { tone: 'success' });
        if (
          removalAttemptRef.current !== attempt ||
          removalScopeRef.current !== scope ||
          !authority?.isCurrent()
        )
          return;
        deselect();
        removalFrameRef.current = requestAnimationFrame(() => {
          removalFrameRef.current = null;
          const current = removalScopeRef.current;
          const search = searchInputRef.current;
          if (
            removalAttemptRef.current !== attempt ||
            !authority.isCurrent() ||
            current.rawSelectedId !== null ||
            current.pathname !== basePath ||
            current.apiBase !== scope.apiBase ||
            !search ||
            document.visibilityState !== 'visible' ||
            !document.hasFocus() ||
            document.querySelector('[aria-modal="true"], dialog[open]')
          )
            return;
          applyReturnFocus([search]);
        });
      },
      onError: (error) => {
        const refusal = skillMutationRefusal(error);
        if (
          refusal &&
          removalAttemptRef.current === attempt &&
          removalScopeRef.current === scope &&
          authority?.isCurrent() !== false
        ) {
          setWriteFailure({
            selection: rawSelectedId,
            authorityKey: authority?.authorityKey,
            refusal,
          });
        }
        showToast('The skill could not be removed.', { tone: 'error' });
      },
    });
  }
  // This view already owns the exact active Station origin. Passing it into
  // the write avoids a second, global SDK-base lookup between the click and
  // request dispatch — the dead path audited in #890 stalled before fetch.
  const importSkillsMutation = useImportSkills(apiBase);
  const { guard, DiscardModal } = useUnsavedGuard(dirty);
  useEffect(() => {
    if (!pendingCreatedSkill || dirty) return;
    setPendingCreatedSkill(null);
    select(pendingCreatedSkill);
  }, [pendingCreatedSkill, dirty, select]);

  useCloseShortcut(() => {
    if (isCreating || selectedId) {
      deselect();
      return;
    }
    navigate('/customize');
  });

  useEffect(() => {
    setIsCreating(rawSelectedId === 'new');
    setIsEditing(false);
    setWriteFailure(undefined);
  }, [rawSelectedId]);

  useEffect(() => {
    if (isCreating) {
      baseRef.current = null;
      setForm(newSkillForm);
      setDirty(false);
      setChangedElsewhere(null);
      return;
    }
    // A newer version of the skill being edited: another tab, person or agent
    // saved it, or a run was counted. The draft stays.
    const base = baseRef.current;
    if (
      selectedSkillDetail &&
      dirtyRef.current &&
      base !== null &&
      base.name === selectedSkillName
    ) {
      const saved = skillDetailToForm(selectedSkillDetail);
      const next = rebaseSkillForm({
        base: base.form,
        draft: formRef.current,
        saved,
        submitted: submittedRef.current,
      });
      baseRef.current = { name: base.name, form: saved };
      setForm(next.form);
      setDirty(next.dirty);
      setChangedElsewhere((current) => {
        // An earlier conflict stands until it is answered or disappears.
        const fields = [
          ...new Set([...(current?.fields ?? []), ...next.conflicts]),
        ].filter(
          (field) =>
            JSON.stringify(next.form[field]) !== JSON.stringify(saved[field]),
        );
        return fields.length
          ? { fields, comparing: current?.comparing ?? false }
          : null;
      });
      return;
    }
    baseRef.current =
      selectedSkillDetail && selectedSkillName
        ? {
            name: selectedSkillName,
            form: skillDetailToForm(selectedSkillDetail),
          }
        : null;
    submittedRef.current = undefined;
    setChangedElsewhere(null);
    // No detail for the selected skill yet (in flight or failed): the
    // previously edited skill's form is NOT this skill's form, so it is
    // cleared rather than left standing under the new selection. When the
    // detail resolves (or is already cached), it fills the form.
    setForm(
      selectedSkillDetail
        ? skillDetailToForm(selectedSkillDetail)
        : EMPTY_SKILL_FORM,
    );
    setDirty(false);
  }, [selectedSkillDetail, selectedSkillName, isCreating, newSkillForm]);

  async function handleSaveLocalSkill(replaceNewer = false) {
    // Saving now would replace a version this person has not seen.
    if (changedElsewhere && !replaceNewer) {
      setChangedElsewhere({ ...changedElsewhere, comparing: true });
      return;
    }
    if (!form.name.trim() || !form.body.trim()) {
      showToast('Name and body are required', { tone: 'warning' });
      return;
    }
    // archive#3737: the same rule the field shows and the HTTP schema
    // enforces. Pressing Save on a word the server will refuse used to be the
    // only way to find out, and the refusal was silent.
    const commandWord = formCommandWord(form);
    const commandWordError =
      form.commandEnabled && commandWord !== null
        ? skillCommandNameError(commandWord)
        : null;
    if (commandWordError) {
      showToast(commandWordError, { tone: 'warning' });
      return;
    }
    const payload = buildSkillPayload(form);
    const submittedForm = form;
    const submittedSelection = rawSelectedId;
    const authority = requestAuthorityScope;
    setWriteFailure(undefined);
    try {
      if (isCreating) {
        await createLocalMutation.mutateAsync(payload);
      } else {
        submittedRef.current = submittedForm;
        await updateLocalMutation.mutateAsync({
          ...payload,
          expectedRevision: selectedSkillDetail?.revision,
        });
      }
      showToast('Skill saved', { tone: 'success' });
      if (
        formRef.current !== submittedForm ||
        selectionRef.current !== submittedSelection
      )
        return;
      if (isCreating) setPendingCreatedSkill(payload.name);
      setDirty(false);
    } catch (error) {
      submittedRef.current = undefined;
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === SKILL_CHANGED_CODE
      ) {
        // The version this form was not told about. Reading it brings the
        // draft up to date and names what differs.
        await refetchSkillDetail();
        showToast('This skill was changed elsewhere. Your text is kept.');
        return;
      }
      const refusal = skillMutationRefusal(error);
      if (
        refusal &&
        !isCreating &&
        selectionRef.current === submittedSelection &&
        authority?.isCurrent() !== false
      ) {
        setWriteFailure({
          selection: submittedSelection,
          authorityKey: authority?.authorityKey,
          refusal,
        });
      }
      showToast(
        isCreating ||
          (error instanceof Error &&
            'status' in error &&
            error.status === 400 &&
            'details' in error &&
            error.details !== undefined)
          ? userFacingErrorMessage(error)
          : 'The changes could not be saved.',
        { tone: 'error' },
      );
    }
  }

  async function handleDuplicate() {
    const copy = `${form.name}-copy`;
    try {
      await createLocalMutation.mutateAsync({
        ...buildSkillPayload(form),
        name: copy,
        // Two skills cannot answer to one command word, and the server refuses
        // the clash. A copy is a draft, so it starts as a plain skill rather
        // than failing to save at all.
        command: { enabled: false },
      });
      select(copy);
      showToast('Skill duplicated', { tone: 'success' });
    } catch (error) {
      showToast(
        error instanceof Error
          ? userFacingErrorMessage(error)
          : 'Failed to duplicate skill',
        { tone: 'error' },
      );
    }
  }

  function handleExport() {
    const markdown = serializeSkillMarkdown({
      name: form.name,
      description: form.description,
      category: form.category,
      tags: form.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      ...(form.commandEnabled
        ? {
            command: {
              enabled: true,
              ...(form.commandName.trim()
                ? { name: form.commandName.trim() }
                : {}),
              global: form.commandGlobal,
            },
          }
        : {}),
      variables: formVariables(form),
      body: form.body,
    });
    const blob = new Blob([markdown], { type: 'text/markdown' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = buildSkillFilename(form.name);
    anchor.click();
    URL.revokeObjectURL(anchor.href);
  }

  async function handleRun(resolvedContent: string, agentSlug: string) {
    const agent = agents.find((entry) => entry.slug === agentSlug);
    if (!agent) return;
    setShowRunModal(false);
    const sessionId = await launchChat(agent.slug, agent.name, resolvedContent);
    activeChatsStore.updateChat(sessionId, { title: form.name || 'Skill' });
    if (selected) {
      await runSkillMutation.mutateAsync(selected.name).catch(() => undefined);
    }
  }

  function resetImportOutcome() {
    setImportResults(null);
    setImportError(null);
  }

  async function handleImport(files: SkillImportFile[]) {
    setImportError(null);
    try {
      const result = await importSkillsMutation.mutateAsync(files);
      setImportResults(result.results);
      await refetchSkills();
      const failed = result.results.length - result.imported;
      showToast(
        failed > 0
          ? `Imported ${result.imported} of ${result.results.length} — see the per-file results`
          : `Imported ${result.imported} skill${result.imported === 1 ? '' : 's'}`,
        { tone: failed > 0 ? 'warning' : 'success' },
      );
    } catch (error) {
      setImportError(userFacingErrorMessage(error));
    }
  }

  function updateForm(updates: Partial<SkillForm>) {
    setForm((current) => ({
      ...current,
      ...updates,
    }));
    setDirty(true);
  }

  function handleSelectSkill(id: string) {
    select(id);
  }

  function handleDeselectSkill() {
    deselect();
  }

  function handleAddSkill() {
    if (rawSelectedId !== 'new') {
      navigate(`${basePath}/new`, filter ? { filter } : undefined);
      return;
    }
    guard(() => {
      setForm(newSkillForm);
      setDirty(false);
    });
  }

  // The SERVER's writability decision, projected onto the listing and read
  // here — never re-derived (#1655). This read `selected.source === 'local'`,
  // which is the install record's statement about where a package CAME FROM
  // and not the question "may Station write it": a registry install in a
  // writable root is writable and read as read-only, while a `source: 'local'`
  // record in a plugin's root is read-only and was offered a Save that the
  // route answers 409. `=== true` and not `!== false` on purpose — a server
  // that did not state the decision has not granted it.
  const editableLocal =
    isCreating || (selected?.installed && selected.writable === true);
  // Same derivation as the list chip. It used to read `source === 'local'` and
  // print "Workspace-authored skill" for anything writable, which called a
  // machine-scoped skill a workspace one — the conflation #1582 D6 names. The
  // editability sentence below is a separate fact and keeps its own predicate.
  const sourceLabel = selected
    ? skillSourceLabel(selected.origin)
    : 'Source unrecorded';
  const writeRefusal = mutationRefusal ?? selected?.writeRefusal;
  const statsSummary =
    selected && selectedSkillDetail
      ? formatSkillDetailStats(selected, selectedSkillDetail.body ?? '')
      : undefined;
  const mobile = useIsMobile();
  const showEditor = isCreating || isEditing;
  const variables = formVariables(form);
  const commandWord = selected ? resolveSkillCommandName(selected) : null;
  const savePending =
    createLocalMutation.isPending || updateLocalMutation.isPending;
  const removeDisabled =
    detailBusy ||
    dirty ||
    savePending ||
    uninstallMutation.isPending ||
    !requestAuthorityScope;

  function toggleEditing() {
    if (!isEditing) {
      setIsEditing(true);
      return;
    }
    guard(() => {
      if (selectedSkillDetail) setForm(skillDetailToForm(selectedSkillDetail));
      setDirty(false);
      setIsEditing(false);
    });
  }

  const edit =
    !isCreating && selected && editableLocal ? (
      <Button
        size="sm"
        disabled={detailBusy || savePending}
        onClick={toggleEditing}
      >
        {isEditing ? 'Back to overview' : 'Edit'}
      </Button>
    ) : null;
  const use =
    selected && !showEditor ? (
      <Button
        size="sm"
        variant="primary"
        onClick={() => setShowRunModal(true)}
        disabled={detailBusy || !form.body.trim()}
      >
        Use
      </Button>
    ) : null;
  const attached = selected ? skillUsers(selected.name, agents) : [];
  const added = skillAddedAt(selected, selectedSkillDetail?.installedAt);

  return (
    <div className="pane-host skills-view">
      <PageFrameActions>
        <ActionOverflowMenu
          label="New skill"
          triggerText="New skill"
          triggerVariant="primary"
          actions={[
            { key: 'write', label: 'Write one', onSelect: handleAddSkill },
            {
              key: 'file',
              label: 'Import a .md file',
              disabled: importSkillsMutation.isPending,
              onSelect: () => {
                resetImportOutcome();
                setShowImportModal(true);
              },
            },
            ...(codexPromptsAvailable
              ? [
                  {
                    key: 'codex',
                    label: 'Import from Codex…',
                    onSelect: () => setShowCodexImport(true),
                  },
                ]
              : []),
            {
              key: 'browse',
              label: 'Browse published skills',
              onSelect: () => navigate('/skills', { tab: 'browse' }),
            },
          ]}
        />
      </PageFrameActions>
      {browse ?? (
        <SplitPaneLayout
          label="skills"
          title="Your skills"
          subtitle={SKILLS_SUBTITLE}
          items={items}
          loading={isLoading}
          error={skillsError}
          onRetry={() => void refetchSkills()}
          listErrorTitle="Couldn't load skills"
          selectedId={splitPaneSelectedId}
          onSelect={handleSelectSkill}
          onDeselect={handleDeselectSkill}
          onSearch={setSearch}
          searchValue={search}
          searchInputRef={searchInputRef}
          listFilteredEmptyNoun="skills"
          collectionEmpty={tabFiltered.length === 0}
          searchPlaceholder="Search skills…"
          listEmptyTitle={
            filter ? 'No skills match this filter' : 'No skills yet'
          }
          listEmptyDescription={
            filter ? undefined : 'Reusable instructions an agent can follow.'
          }
          emptyIcon={destinationIcon('guidance')}
          emptyTitle="Select a skill"
          listIntro={
            <div className="skill-library__filters">
              <FilterChips
                label="Filter skills"
                options={FILTERS}
                value={filter ?? 'all'}
                onSelect={(choice) =>
                  navigate(basePath, {
                    filter: choice === 'all' ? null : choice,
                  })
                }
              />
            </div>
          }
        >
          {(editableLocal || selected) && (
            <div className="skill-detail">
              <DetailHeader
                title={
                  isCreating
                    ? 'New skill'
                    : form.name || selected?.name || 'Edit skill'
                }
                subtitle={
                  changedElsewhere ? (
                    <ChangedElsewhereLine
                      thing="This skill"
                      onCompare={() =>
                        setChangedElsewhere({
                          ...changedElsewhere,
                          comparing: true,
                        })
                      }
                    />
                  ) : (
                    statsSummary
                  )
                }
                mobileFooter={
                  mobile && !showEditor ? (
                    <>
                      {edit}
                      {use}
                    </>
                  ) : undefined
                }
                badge={
                  dirty
                    ? { label: 'unsaved', variant: 'warning' as const }
                    : undefined
                }
              >
                <ActionRow
                  overflowLabel="More skill actions"
                  secondary={mobile && !showEditor ? null : edit}
                  primary={
                    showEditor && editableLocal ? (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => void handleSaveLocalSkill()}
                        disabled={savePending || detailBusy}
                        pending={savePending}
                        pendingLabel="Saving…"
                      >
                        {isCreating ? 'Create' : 'Save'}
                      </Button>
                    ) : mobile ? null : (
                      use
                    )
                  }
                  overflow={
                    !isCreating && selected
                      ? [
                          ...(isEditing
                            ? [
                                {
                                  key: 'try',
                                  label: 'Try draft in a new chat',
                                  disabled: detailBusy || !form.body.trim(),
                                  onSelect: () => setShowRunModal(true),
                                },
                              ]
                            : []),
                          ...(editableLocal
                            ? [
                                {
                                  key: 'duplicate',
                                  label: 'Duplicate',
                                  disabled: savePending || detailBusy,
                                  onSelect: () => void handleDuplicate(),
                                },
                              ]
                            : []),
                          {
                            key: 'export',
                            label: 'Export .md',
                            disabled: detailBusy || !form.body.trim(),
                            onSelect: handleExport,
                          },
                          {
                            key: 'remove',
                            label: 'Remove',
                            tone: 'danger' as const,
                            disabled: removeDisabled,
                            disabledReason: dirty
                              ? 'Save or discard your changes first.'
                              : undefined,
                            onSelect: (trigger) =>
                              setRemoval({
                                scope: removalScopeRef.current,
                                authority: requestAuthorityScope,
                                trigger,
                              }),
                          },
                        ]
                      : []
                  }
                />
              </DetailHeader>

              {detailFailed ? (
                <ErrorState
                  title="Couldn't load skill"
                  description={describeStationFailure(detailError).body}
                  action={
                    <Button size="sm" onClick={() => void refetchSkillDetail()}>
                      Retry
                    </Button>
                  }
                />
              ) : detailLoading ? (
                <SkeletonBlock label="Loading skill" />
              ) : (
                <>
                  {!isCreating && selected && (
                    <div className="agent-editor__section">
                      <div className="skill-detail__meta">
                        <span>{sourceLabel}</span>
                        {selected.origin === 'plugin' &&
                          selected.installedPluginName && (
                            <>
                              <span>
                                <bdi>{selected.installedPluginName}</bdi>
                              </span>
                              {selected.version && (
                                <span>
                                  Version <bdi>{selected.version}</bdi>
                                </span>
                              )}
                              {selected.pluginAuthor && (
                                <span>
                                  Listed author{' '}
                                  <bdi>{selected.pluginAuthor}</bdi>
                                </span>
                              )}
                            </>
                          )}
                      </div>
                      {selected.origin === 'plugin' &&
                        selected.installedPluginName && (
                          <p className="skill-detail__source-note">
                            Installed with this app. Removing the app removes
                            its skills for all agents.
                          </p>
                        )}
                      {/* WHAT is wrong comes from the server verbatim; WHAT TO
                        DO is chosen by the reason code, because the remedies
                        genuinely differ — a plugin-served prompt has no registry
                        entry to install, and telling its reader to install it is
                        advice that cannot be followed. The fallback covers a
                        server that stated no decision: Save is still withheld,
                        and saying so without a reason beats inventing one. */}
                      {(!editableLocal || mutationRefusal) && (
                        <>
                          <p className="skill-detail__source-note">
                            {writeRefusal
                              ? `${mutationRefusal ? '' : 'Read-only. '}${skillWriteRefusalNote(writeRefusal)}`
                              : 'This skill is read-only here. Browse skills to find more; create a new workspace skill to author one.'}
                          </p>
                          {/* The path is AUTHOR-CONTROLLED — a plugin names its
                            own directories and the last segment is usually the
                            skill's name — so it gets its own element, labelled
                            as a path and set in a monospace face. Spliced into
                            the sentence above it borrowed the grammar of
                            Station's own explanation, and review built one that
                            read as a session-expiry notice pointing the reader
                            at another domain (#1655 review low). React escapes
                            markup; framing was the whole attack. */}
                          {writeRefusal?.packageDirectory && (
                            <p className="skill-detail__source-path">
                              <span className="skill-detail__source-path-label">
                                Package directory
                              </span>
                              <code>{writeRefusal.packageDirectory}</code>
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {!showEditor && selected && (
                    <section
                      className="page-columns"
                      aria-label="Skill overview"
                    >
                      <div className="page-columns__main">
                        {form.description && (
                          <p className="page__subtitle">{form.description}</p>
                        )}
                        <SkillContentPreview
                          key={selected.name}
                          content={form.body}
                        />
                      </div>
                      <aside className="page-columns__aside">
                        <PageSection title="About" region>
                          <dl className="page-facts">
                            <dt>Command</dt>
                            <dd>
                              {commandWord ? (
                                <code>/{commandWord}</code>
                              ) : (
                                'None'
                              )}
                            </dd>
                            <dt>You’ll provide</dt>
                            <dd>
                              {variables.map(({ name }) => name).join(', ') ||
                                'No inputs'}
                            </dd>
                            <dt>Offered to</dt>
                            <dd>
                              {form.commandGlobal
                                ? 'Every agent'
                                : 'Agents you add it to'}
                            </dd>
                            <dt>Used by</dt>
                            <dd>
                              {attached.length ? (
                                // biome-ignore lint/a11y/noRedundantRoles: Safari needs an explicit list role when CSS removes its markers.
                                <ul className="skill-about-users" role="list">
                                  {attached.map((agent) => (
                                    <li key={agent.slug}>
                                      <InlineLink
                                        to={agentPagePath(agent.slug, 'skills')}
                                      >
                                        {agent.name}
                                      </InlineLink>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                'No agents yet'
                              )}
                            </dd>
                            {added && (
                              <>
                                <dt>Added</dt>
                                <dd>{formatDateTime(added)}</dd>
                              </>
                            )}
                          </dl>
                          {selected.commandDiagnostic && (
                            <p role="status" className="editor-error">
                              {selected.commandDiagnostic}
                            </p>
                          )}
                        </PageSection>
                      </aside>
                    </section>
                  )}

                  {showEditor && (
                    <fieldset
                      className="skill-editor__fields"
                      disabled={savePending}
                    >
                      <div className="agent-editor__section">
                        <div className="editor-field">
                          <label className="editor-label" htmlFor="skill-name">
                            Name
                          </label>
                          <input
                            id="skill-name"
                            className="editor-input"
                            value={form.name}
                            disabled={!isCreating}
                            onChange={(e) =>
                              updateForm({ name: e.target.value })
                            }
                          />
                        </div>
                        <div className="editor-field">
                          <label
                            className="editor-label"
                            htmlFor="skill-description"
                          >
                            Description
                          </label>
                          <input
                            id="skill-description"
                            className="editor-input"
                            value={form.description}
                            disabled={!editableLocal}
                            onChange={(e) =>
                              updateForm({ description: e.target.value })
                            }
                          />
                        </div>
                        <div className="editor-field">
                          <label className="editor-label" htmlFor="skill-body">
                            Body
                          </label>
                          <textarea
                            id="skill-body"
                            className="editor-textarea editor-textarea--tall editor-textarea--mono"
                            value={form.body}
                            disabled={!editableLocal}
                            onChange={(e) =>
                              updateForm({ body: e.target.value })
                            }
                          />
                        </div>
                      </div>

                      <SkillCommandSection
                        form={form}
                        editable={!!editableLocal}
                        commandDiagnostic={selected?.commandDiagnostic}
                        onChange={updateForm}
                      />

                      <div className="agent-editor__section">
                        <details className="editor__expandable">
                          <summary className="editor__expandable-header">
                            <span className="editor__section-title">
                              Metadata
                            </span>
                          </summary>
                          <div className="editor__expandable-content">
                            <div className="editor-field">
                              <label
                                className="editor-label"
                                htmlFor="skill-category"
                              >
                                Category
                              </label>
                              <input
                                id="skill-category"
                                className="editor-input"
                                value={form.category}
                                disabled={!editableLocal}
                                onChange={(e) =>
                                  updateForm({ category: e.target.value })
                                }
                              />
                            </div>
                            <div className="editor-field">
                              <label
                                className="editor-label"
                                htmlFor="skill-tags"
                              >
                                Tags
                              </label>
                              <input
                                id="skill-tags"
                                className="editor-input"
                                value={form.tags}
                                disabled={!editableLocal}
                                onChange={(e) =>
                                  updateForm({ tags: e.target.value })
                                }
                              />
                            </div>
                          </div>
                        </details>
                      </div>
                    </fieldset>
                  )}
                </>
              )}
            </div>
          )}
        </SplitPaneLayout>
      )}
      <SkillRunModal
        isOpen={showRunModal}
        skill={{ name: form.name, body: form.body }}
        variables={variables}
        agents={agents.map((agent) => ({
          slug: agent.slug,
          name: agent.name,
        }))}
        onRun={handleRun}
        onCancel={() => setShowRunModal(false)}
      />
      <ImportSkillsModal
        isOpen={showImportModal}
        pending={importSkillsMutation.isPending}
        results={importResults}
        error={importError}
        onChooseFiles={resetImportOutcome}
        onImport={(files) => void handleImport(files)}
        onOpenSkill={handleSelectSkill}
        onCancel={() => setShowImportModal(false)}
      />
      <CodexPromptImportDialog
        open={showCodexImport}
        onClose={() => setShowCodexImport(false)}
        existingSkillNames={skills.map((skill) => skill.name)}
      />
      {removal &&
        selected &&
        removal.scope === removalScopeRef.current &&
        removal.authority?.isCurrent() && (
          <ConfirmModal
            isOpen
            title={`Remove ${selected.name}?`}
            message="This permanently deletes the local skill and its files. Agents lose it in new chats."
            variant="danger"
            confirmLabel="Remove"
            confirmDisabled={removeDisabled}
            returnFocusTarget={removal.trigger}
            onCancel={() => setRemoval(null)}
            onConfirm={() => {
              setRemoval(null);
              if (removal.authority?.isCurrent())
                handleRemoveSkill(selected.name);
            }}
          />
        )}
      <DiscardModal />
      {changedElsewhere?.comparing && selectedSkillDetail && (
        <ReplaceNewerDialog
          isOpen
          what="skill"
          newer={changedElsewhere.fields.map((field) => ({
            label: SKILL_FIELD_LABEL[field],
            yours: skillFieldText(form[field]),
            text: skillFieldText(skillDetailToForm(selectedSkillDetail)[field]),
          }))}
          onReplace={() => {
            setChangedElsewhere(null);
            void handleSaveLocalSkill(true);
          }}
          onUseNewer={() => {
            const saved = skillDetailToForm(selectedSkillDetail);
            const next = { ...form };
            for (const field of changedElsewhere.fields)
              Object.assign(next, { [field]: saved[field] });
            setForm(next);
            setDirty(JSON.stringify(next) !== JSON.stringify(saved));
            setChangedElsewhere(null);
          }}
          onGoBack={() =>
            setChangedElsewhere({ ...changedElsewhere, comparing: false })
          }
        />
      )}
    </div>
  );
}
