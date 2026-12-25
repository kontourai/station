import {
  PROJECT_MEMORY_NOTE_BODY_MAX_CHARS,
  PROJECT_MEMORY_NOTE_TITLE_MAX_CHARS,
  type ProjectMemoryNoteSummary,
} from '@kontourai/station-contracts/project-session-context';
import {
  createProjectMemoryNote,
  deleteProjectMemoryNote,
  getProjectMemoryNote,
  listProjectMemory,
  updateProjectMemoryNote,
} from '@kontourai/station-sdk/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { EditGlyph, TrashGlyph } from '../../components/icons/Glyph';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import {
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonList,
} from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import { userFacingErrorMessage } from '../../utils/errorText';
import { relativeTimeAgoFromIso } from '../../utils/relativeTime';

type Draft = { id?: string; title: string; body: string };

function authorLine(note: ProjectMemoryNoteSummary, now: number): string {
  const by =
    note.updatedBy.kind === 'agent'
      ? `${note.updatedBy.label} (agent)`
      : note.updatedBy.label;
  return `${by}, ${relativeTimeAgoFromIso(note.updatedAt, now)}`;
}

/**
 * #5065: the Project's memory notes. Agents save them when asked or
 * corrected; every new Session in the Project reads their titles as
 * background. Changes apply at once and reach new Sessions.
 */
export function MemorySection({ slug }: { slug: string }) {
  const authority = useHostRequestAuthorityScope();
  if (!authority)
    return (
      <PageSection
        id="section-memory"
        title="Memory"
        className="project-settings__section"
      >
        <Empty label="Connect to this Station to see Project notes" />
      </PageSection>
    );
  return (
    <ProjectNotes
      key={JSON.stringify([authority.apiBase, authority.authorityKey, slug])}
      slug={slug}
      authority={authority}
    />
  );
}

function ProjectNotes({
  slug,
  authority,
}: {
  slug: string;
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const client = useQueryClient();
  const [filter, setFilter] = useState('');
  const titleInput = useRef<HTMLInputElement>(null);
  const initial = useRef<Draft | null>(null);
  const titleId = useId();
  const bodyId = useId();
  const key = [
    'project-memory',
    authority.apiBase,
    authority.authorityKey,
    slug,
  ];
  const list = useQuery({
    queryKey: key,
    retry: false,
    queryFn: ({ signal }) =>
      listProjectMemory(authority.apiBase, slug, {
        requestScope: authority,
        signal,
      }),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const editing = !!draft;
  useEffect(() => {
    if (editing) titleInput.current?.focus();
  }, [editing]);
  const { guard, DiscardModal } = useUnsavedGuard(
    !!draft &&
      (draft.title !== initial.current?.title ||
        draft.body !== initial.current?.body),
  );
  function startEditing(value: Draft) {
    initial.current = value;
    setDraft(value);
  }
  const [forgetting, setForgetting] = useState<ProjectMemoryNoteSummary | null>(
    null,
  );
  const open = useMutation({
    retry: false,
    mutationFn: (id: string) =>
      getProjectMemoryNote(authority.apiBase, slug, id, {
        requestScope: authority,
      }),
    onSuccess: (note) =>
      startEditing({ id: note.id, title: note.title, body: note.body }),
  });
  const save = useMutation({
    retry: false,
    mutationFn: (value: Draft) =>
      value.id
        ? updateProjectMemoryNote(
            authority.apiBase,
            slug,
            value.id,
            { title: value.title, body: value.body },
            { requestScope: authority },
          )
        : createProjectMemoryNote(
            authority.apiBase,
            slug,
            { title: value.title, body: value.body },
            { requestScope: authority },
          ),
    onSuccess: () => {
      setDraft(null);
      setFilter('');
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const forget = useMutation({
    retry: false,
    mutationFn: (id: string) =>
      deleteProjectMemoryNote(authority.apiBase, slug, id, {
        requestScope: authority,
      }),
    onSuccess: () => {
      setForgetting(null);
      void client.invalidateQueries({ queryKey: key });
    },
  });
  const notes = list.data?.notes ?? [];
  const query = filter.trim().toLowerCase();
  const visible = notes.filter(
    (note) =>
      note.title.toLowerCase().includes(query) ||
      note.updatedBy.label.toLowerCase().includes(query),
  );
  const now = Date.now();

  return (
    <PageSection
      id="section-memory"
      className="project-settings__section"
      title="Memory"
      description="New chats see note titles. Agents open notes as needed."
      actions={
        draft ? undefined : (
          <Button
            onClick={() => {
              open.reset();
              save.reset();
              startEditing({ title: '', body: '' });
            }}
            disabled={!list.data || list.isError || open.isPending}
          >
            Add note
          </Button>
        )
      }
    >
      <DiscardModal />
      {draft && (
        <form
          className="project-settings__memory-editor content-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.title.trim() && !save.isPending) save.mutate(draft);
          }}
        >
          <label htmlFor={titleId} className="page-row__label">
            Title
          </label>
          <input
            ref={titleInput}
            disabled={save.isPending}
            id={titleId}
            className="editor-input"
            type="text"
            maxLength={PROJECT_MEMORY_NOTE_TITLE_MAX_CHARS}
            value={draft.title}
            placeholder="The release moved to Friday"
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
          />
          <label htmlFor={bodyId} className="page-row__label">
            Note
          </label>
          <textarea
            disabled={save.isPending}
            id={bodyId}
            className="editor-input project-settings__memory-textarea"
            rows={5}
            maxLength={PROJECT_MEMORY_NOTE_BODY_MAX_CHARS}
            value={draft.body}
            onChange={(event) =>
              setDraft({ ...draft, body: event.target.value })
            }
          />
          {save.isError && (
            <ErrorState
              variant="compact"
              title="Couldn't save the note"
              description={userFacingErrorMessage(save.error)}
            />
          )}
          <div className="project-settings__memory-actions">
            <Button
              type="submit"
              variant="primary"
              disabled={save.isPending || !draft.title.trim()}
            >
              {save.isPending ? 'Saving…' : 'Save note'}
            </Button>
            <Button
              onClick={() => guard(() => setDraft(null))}
              disabled={save.isPending}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}
      {!editing && !list.isError && (notes.length > 1 || filter) && (
        <div className="page__search-row project-settings__memory-filter">
          <input
            type="search"
            className="editor-input"
            aria-label="Filter notes by title or author"
            placeholder="Filter by title or author"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <span role="status" className="project-settings__memory-meta">
            {query
              ? `${visible.length} of ${notes.length}`
              : `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`}
          </span>
        </div>
      )}
      {editing ? null : list.isLoading ? (
        <SkeletonList count={3} label="Loading memory" />
      ) : list.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn't load memory"
          description={userFacingErrorMessage(list.error)}
          action={<Button onClick={() => void list.refetch()}>Retry</Button>}
        />
      ) : notes.length === 0 ? (
        <Empty
          label="Nothing saved yet"
          description="Ask an agent in this Project to remember a decision, requirement or pitfall."
        />
      ) : !visible.length ? (
        <FilteredEmpty
          query={filter}
          noun="notes"
          onClear={() => setFilter('')}
        />
      ) : (
        <ul className="project-settings__memory-list">
          {visible.map((note) => (
            <PageRow
              as="li"
              key={note.id}
              className="page-row--control-inline"
              label={note.title}
              description={authorLine(note, now)}
              control={
                <>
                  <Button
                    variant="ghost"
                    title="Edit note"
                    onClick={() => {
                      save.reset();
                      open.mutate(note.id);
                    }}
                    disabled={open.isPending}
                    aria-label={`Edit note: ${note.title}`}
                  >
                    <EditGlyph />
                  </Button>
                  <Button
                    variant="ghost"
                    title="Delete note"
                    disabled={open.isPending}
                    onClick={() => setForgetting(note)}
                    aria-label={`Delete note: ${note.title}`}
                  >
                    <TrashGlyph />
                  </Button>
                </>
              }
            />
          ))}
        </ul>
      )}
      {open.isError && (
        <ErrorState
          variant="compact"
          title="Couldn't open the note"
          description={userFacingErrorMessage(open.error)}
          action={
            <Button onClick={() => open.mutate(open.variables!)}>Retry</Button>
          }
        />
      )}
      <ConfirmModal
        isOpen={!!forgetting}
        title="Delete this note?"
        message={`New chats no longer get “${forgetting?.title ?? ''}”. Chats that started with it keep its title.`}
        confirmLabel="Delete"
        variant="danger"
        pending={forget.isPending}
        error={forget.isError ? userFacingErrorMessage(forget.error) : null}
        onConfirm={() => forgetting && forget.mutate(forgetting.id)}
        onCancel={() => {
          setForgetting(null);
          forget.reset();
        }}
      />
    </PageSection>
  );
}
