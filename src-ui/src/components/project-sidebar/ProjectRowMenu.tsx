import {
  useProjectLifecycleMutation,
  useUpdateProjectMutation,
} from '@kontourai/station-sdk';
import { getProject } from '@kontourai/station-sdk/client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import type { ProjectMetadata } from '../../contexts/ProjectsContext';
import { useToast } from '../../contexts/ToastContext';
import { useConfirmedWrite } from '../../hooks/useConfirmedWrite';
import type { ContextMenuPoint } from '../../hooks/useContextMenuGesture';
import { dismissOnEscape } from '../../hooks/useMenuFocus';
import { dispatchNewChatIntent } from '../../lib/newChatIntent';
import { ProjectDeleteConfirm } from '../../views/project-settings/ProjectDeleteConfirm';
import {
  ActionOverflowMenu,
  type OverflowAction,
  type OverflowMenuHandle,
} from '../ActionOverflowMenu';
import { Dialog } from '../Dialog';
import {
  ArchiveGlyph,
  ArrowDownGlyph,
  ArrowUpGlyph,
  ChecklistGlyph,
  CopyGlyph,
  DashboardGlyph,
  EditGlyph,
  NewChatGlyph,
  ReopenGlyph,
  SettingsGlyph,
  TrashGlyph,
} from '../icons/Glyph';
import { ProjectIconPicker } from '../project-icon/ProjectIconPicker';
import { WriteOutcome } from '../WriteOutcome';
import type { ProjectRowReorderProps } from './useProjectListReorder';

export function ProjectRowMenu({
  project,
  reorder,
  request,
  phone,
  onNavigate,
}: {
  project: ProjectMetadata;
  reorder?: ProjectRowReorderProps;
  request: { point?: ContextMenuPoint | null };
  phone: boolean;
  onNavigate?: () => void;
}) {
  const menu = useRef<OverflowMenuHandle>(null);
  const { navigate, setLayout } = useNavigationActions();
  const toast = useToast(true);
  const scope = useHostRequestAuthorityScope();
  const lifecycle = useProjectLifecycleMutation(project.slug, scope);
  const update = useUpdateProjectMutation();
  const [editing, setEditing] = useState<'name' | 'icon'>();
  const [deleteTrigger, setDeleteTrigger] = useState<HTMLElement>();
  const archived = project.lifecycle?.state === 'archived';
  const path = `/projects/${encodeURIComponent(project.slug)}`;
  const showMenu = useEffectEvent(({ point }: typeof request) => {
    menu.current?.open(point, point === undefined || phone ? [] : { path });
  });
  useEffect(() => {
    showMenu(request);
  }, [request]);
  const rename = useConfirmedWrite({
    write: (name: string) =>
      update.mutateAsync({ slug: project.slug, name, requestScope: scope }),
    readBack: async (name) => {
      if (!scope?.isCurrent()) return 'unknown';
      return (
        await getProject(scope.apiBase, project.slug, { requestScope: scope })
      ).name === name
        ? 'applied'
        : 'absent';
    },
    onSaved: () => setEditing(undefined),
  });

  function changeArchive(restore: boolean) {
    if (!scope?.isCurrent()) return;
    void lifecycle.mutateAsync(restore ? 'unarchive' : 'archive').then(
      () => {
        toast?.showToast(
          `${project.name} ${restore ? 'restored' : 'archived'}`,
          undefined,
          6000,
          restore
            ? undefined
            : [{ label: 'Undo', onClick: () => changeArchive(true) }],
          'success',
        );
      },
      () =>
        toast?.showToast(
          restore ? "Couldn't restore project" : "Couldn't archive project",
          { tone: 'error' },
        ),
    );
  }

  const actions: OverflowAction[] = [
    {
      key: 'chat',
      label: 'New chat in project',
      glyph: <NewChatGlyph />,
      onSelect: () => {
        onNavigate?.();
        if (!dispatchNewChatIntent({ selection: { context: project.slug } }))
          navigate('/chats', { project: project.slug });
      },
    },
    {
      key: 'task',
      label: 'New task',
      glyph: <ChecklistGlyph />,
      onSelect: () => {
        onNavigate?.();
        setLayout(project.slug, 'tasks', { newTask: true });
      },
    },
    {
      key: 'rename',
      label: 'Rename',
      glyph: <EditGlyph />,
      separatorBefore: true,
      onSelect: () => setEditing('name'),
    },
    {
      key: 'icon',
      label: 'Change icon',
      glyph: <DashboardGlyph />,
      onSelect: () => setEditing('icon'),
    },
    {
      key: 'settings',
      label: 'Project settings',
      glyph: <SettingsGlyph />,
      onSelect: () => {
        navigate(`${path}/settings`);
        onNavigate?.();
      },
    },
    ...(project.workingDirectory
      ? [
          {
            key: 'copy',
            label: 'Copy folder path',
            glyph: <CopyGlyph />,
            onSelect: () => {
              void navigator.clipboard
                .writeText(project.workingDirectory!)
                .then(
                  () =>
                    toast?.showToast('Folder path copied', { tone: 'success' }),
                  () =>
                    toast?.showToast("Couldn't copy folder path", {
                      tone: 'error',
                    }),
                );
            },
          },
        ]
      : []),
    {
      key: 'up',
      label: 'Move up',
      glyph: <ArrowUpGlyph />,
      separatorBefore: true,
      disabled: !reorder || reorder.index === 0,
      onSelect: () => reorder?.moveBy?.(-1),
    },
    {
      key: 'down',
      label: 'Move down',
      glyph: <ArrowDownGlyph />,
      disabled: !reorder || reorder.index + 1 >= reorder.count,
      onSelect: () => reorder?.moveBy?.(1),
    },
    {
      key: 'archive',
      label: archived ? 'Unarchive' : 'Archive',
      glyph: archived ? <ReopenGlyph /> : <ArchiveGlyph />,
      separatorBefore: true,
      disabled: lifecycle.isPending,
      onSelect: () => changeArchive(archived),
    },
    {
      key: 'delete',
      label: 'Delete…',
      glyph: <TrashGlyph />,
      tone: 'danger',
      onSelect: setDeleteTrigger,
    },
  ];

  return (
    <>
      <ActionOverflowMenu
        actions={actions}
        label={`${project.name} actions`}
        triggerClassName={`sidebar__project-actions${phone ? ' sidebar__project-actions--touch' : ''}`}
        presentation={phone ? 'sheet' : 'menu'}
        sheetClassName="project-row-actions-sheet"
        handleRef={menu}
      />
      {editing === 'name' && (
        <ProjectRenameInput
          name={project.name}
          write={rename}
          onClose={() => {
            rename.reset();
            setEditing(undefined);
          }}
        />
      )}
      {editing === 'icon' && (
        <Dialog
          title="Change icon"
          closeLabel="Close"
          onClose={() => setEditing(undefined)}
        >
          <ProjectIconPicker
            idPrefix={`icon-${project.slug}`}
            name={project.name}
            value={project.icon ?? ''}
            iconDisabled={project.iconDisabled}
            onChange={(icon, iconDisabled) =>
              update.mutate(
                { slug: project.slug, icon, iconDisabled, requestScope: scope },
                {
                  onSuccess: () => setEditing(undefined),
                  onError: () =>
                    toast?.showToast("Couldn't update project icon", {
                      tone: 'error',
                    }),
                },
              )
            }
            onUseDetected={() =>
              update.mutate(
                {
                  slug: project.slug,
                  icon: '',
                  iconDisabled: false,
                  requestScope: scope,
                },
                {
                  onSuccess: () => setEditing(undefined),
                  onError: () =>
                    toast?.showToast("Couldn't update project icon", {
                      tone: 'error',
                    }),
                },
              )
            }
            candidates={[]}
            fetching={false}
          />
        </Dialog>
      )}
      {deleteTrigger && (
        <ProjectDeleteConfirm
          name={project.name}
          slug={project.slug}
          open
          returnFocusTarget={deleteTrigger}
          onClose={() => setDeleteTrigger(undefined)}
          onDeleted={() => {
            setDeleteTrigger(undefined);
            navigate('/');
            onNavigate?.();
          }}
        />
      )}
    </>
  );
}

function ProjectRenameInput({
  name,
  write,
  onClose,
}: {
  name: string;
  write: ReturnType<typeof useConfirmedWrite<string>>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const pending =
    write.state.kind === 'saving' || write.state.kind === 'checking';
  return (
    <form
      className="sidebar__project-rename"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = value.trim();
        if (!trimmed || pending) return;
        if (trimmed === name) onClose();
        else void write.run(trimmed);
      }}
    >
      <input
        ref={input}
        aria-label="Project name"
        value={value}
        disabled={pending}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => dismissOnEscape(event, onClose)}
      />
      <WriteOutcome
        state={write.state}
        onCheck={write.check}
        onRetry={write.retry}
      />
    </form>
  );
}
