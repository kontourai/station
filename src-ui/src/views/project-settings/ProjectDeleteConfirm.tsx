import type {
  ProjectDeletionCount,
  ProjectDeletionPreview,
} from '@kontourai/station-contracts/project-lifecycle';
import {
  useDeleteProjectMutation,
  useProjectDeletionPreviewQuery,
} from '@kontourai/station-sdk';
import { Fragment, useEffect, useState } from 'react';
import { Checkbox } from '../../components/Checkbox';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { userFacingErrorMessage } from '../../utils/errorText';
import './ProjectLifecycleSection.css';

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

type Counted = [
  count: ProjectDeletionCount | undefined,
  one: string,
  many?: string,
];

/** Only what there is. A count Station couldn't read is named, never left out or shown as 0. */
function named(rows: Counted[]): { lines: string[]; unknown: string[] } {
  return {
    lines: rows.flatMap(([count, one, many]) =>
      count ? [plural(count, one, many)] : [],
    ),
    unknown: rows.flatMap(([count, one, many]) =>
      count === null ? [many ?? `${one}s`] : [],
    ),
  };
}

/** Delete's confirmation: what goes, what stops, what stays. */
export function deletionPreviewLines(preview: ProjectDeletionPreview): {
  removes: string[];
  removesUnknown: string[];
  stops: string[];
  keeps: string[];
  keepsUnknown: string[];
  notes: string[];
} {
  const { removes, stops, keeps } = preview;
  const goes = named([
    [removes.knowledgeDocuments, 'knowledge document'],
    [removes.memoryNotes, 'memory note'],
    [removes.libraryFiles, 'Library file'],
    [removes.recordings, 'recording'],
    [removes.skills, 'Project skill'],
    [removes.layouts, 'saved view'],
    [removes.appData, 'app’s data', 'apps’ data'],
    [removes.knowledgeLibraries, 'knowledge library', 'knowledge libraries'],
    [removes.schedules, 'schedule'],
    [removes.otherFiles, 'other file'],
  ]);
  const running = named([[stops.runningSessions, 'running chat']]);
  const stays = named([
    [keeps.tasks, 'Task'],
    [keeps.sessions, 'chat'],
    [keeps.agents, 'agent'],
  ]);
  const channels = named([[keeps.channelMessages, 'channel message']]);
  const automations = named([[keeps.automations, 'automation']]);
  const libraries = keeps.knowledgeLibraries;
  return {
    removes: ['Project settings', ...goes.lines],
    removesUnknown: goes.unknown,
    stops: [...running.lines, ...running.unknown],
    keeps: [
      ...stays.lines,
      'the repository checkout, pushed branches and pull requests',
    ],
    keepsUnknown: [
      ...stays.unknown,
      ...channels.unknown,
      ...automations.unknown,
      ...(libraries === null ? ['knowledge libraries'] : []),
    ],
    notes: [
      ...channels.lines.map(
        (line) =>
          `${line} ${line.startsWith('1 ') ? 'stays' : 'stay'} stored, but can’t be opened without the Project.`,
      ),
      ...automations.lines.map(
        (line) => `${line} can’t start work here any more.`,
      ),
      ...(libraries ?? []).map(
        (name) =>
          `Your library “${name}” stays and can be disconnected under Customize > Knowledge.`,
      ),
    ],
  };
}

/** A Station without the route answers 404 (`StationHttpError.status`). */
function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { status?: unknown }).status === 404
  );
}

/** A count never leaves its noun behind on the line above. */
function Items({ items }: { items: string[] }) {
  return items.map((item, index) => (
    <Fragment key={item}>
      {index > 0 && ', '}
      {/^\d/.test(item) ? (
        <span className="project-lifecycle__count">{item}</span>
      ) : (
        item
      )}
    </Fragment>
  ));
}

/** What Station couldn't count, as the start of a sentence. */
function uncounted(kinds: string[]): string {
  const list = kinds.join(', ');
  return `${list.charAt(0).toUpperCase()}${list.slice(1)}. Station couldn’t count these.`;
}

const LONGEST_PAUSE_MS = 15_000;

/** The counts, read again with growing pauses until every one of them is known. */
function useDeletionCounts(slug: string, enabled: boolean) {
  const preview = useProjectDeletionPreviewQuery(slug, { enabled });
  const { refetch } = preview;
  const lines = preview.data && deletionPreviewLines(preview.data);
  const incomplete =
    enabled &&
    !isNotFound(preview.error) &&
    (preview.isError ||
      Boolean(lines?.removesUnknown.length || lines?.keepsUnknown.length));
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!incomplete) {
      setTries(0);
      return;
    }
    const timer = setTimeout(
      () => void refetch().finally(() => setTries((count) => count + 1)),
      Math.min(1000 * 2 ** tries, LONGEST_PAUSE_MS),
    );
    return () => clearTimeout(timer);
  }, [incomplete, tries, refetch]);
  return preview;
}

function ProjectDeletionSummary({
  preview,
}: {
  preview: ReturnType<typeof useProjectDeletionPreviewQuery>;
}) {
  const lines = preview.data ? deletionPreviewLines(preview.data) : undefined;
  const previewMissing = isNotFound(preview.error);
  return lines ? (
    <>
      <dl className="project-lifecycle__counts">
        <dt>Removes</dt>
        <dd>
          <Items items={lines.removes} />
        </dd>
        {lines.removesUnknown.length > 0 && (
          <>
            <dt>Also removes</dt>
            <dd>{uncounted(lines.removesUnknown)}</dd>
          </>
        )}
        {lines.stops.length > 0 && (
          <>
            <dt>Stops</dt>
            <dd>
              <Items items={lines.stops} />
            </dd>
          </>
        )}
        <dt>Keeps</dt>
        <dd>
          <Items items={lines.keeps} />
        </dd>
        {lines.keepsUnknown.length > 0 && (
          <>
            <dt>Also keeps</dt>
            <dd>{uncounted(lines.keepsUnknown)}</dd>
          </>
        )}
      </dl>
      {lines.notes.length > 0 && (
        <ul className="project-lifecycle__notes">
          {lines.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </>
  ) : preview.isError && !previewMissing ? (
    <p className="editor-error">
      Station couldn’t count what this removes. It’s trying again.
    </p>
  ) : previewMissing ? (
    <p className="station-dialog__message">
      Removes everything saved with the Project, such as documents, memory notes
      and Library files. This Station can’t count them. Tasks, chats, the
      checkout, pushed branches and pull requests stay.
    </p>
  ) : (
    <p className="project-lifecycle__status" role="status">
      Counting what this removes…
    </p>
  );
}

export function ProjectDeletionPreviewDetails({ slug }: { slug: string }) {
  const preview = useDeletionCounts(slug, true);
  return <ProjectDeletionSummary preview={preview} />;
}

/** Whether Delete takes more than the Project's own settings with it. */
function hasContent(preview: ProjectDeletionPreview | undefined): boolean {
  if (!preview) return true;
  const lines = deletionPreviewLines(preview);
  return (
    lines.removes.length > 1 ||
    lines.removesUnknown.length > 0 ||
    lines.stops.length > 0
  );
}

export function ProjectDeleteConfirm({
  slug,
  name,
  open,
  returnFocusTarget,
  onClose,
  onDeleted,
}: {
  slug: string;
  name: string;
  open: boolean;
  returnFocusTarget?: HTMLElement;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const deleteMutation = useDeleteProjectMutation();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const preview = useDeletionCounts(slug, open);
  // The tick is for these counts. If they change, it has to be set again.
  const shown = preview.data ? JSON.stringify(preview.data) : 'uncounted';
  const [accepted, setAccepted] = useState<string | null>(null);
  const counting = !preview.data && !preview.isError;
  const needsTick = !counting && hasContent(preview.data);
  async function deleteProject() {
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync(slug);
      onDeleted();
    } catch (failure) {
      setDeleteError(userFacingErrorMessage(failure));
    }
  }

  return (
    <ConfirmModal
      isOpen={open}
      returnFocusTarget={returnFocusTarget}
      title="Delete Project"
      overlayClassName="responsive-sheet"
      message={`Delete "${name}"? This can’t be undone.`}
      details={
        <>
          <ProjectDeletionSummary preview={preview} />
          {needsTick && (
            <div className="project-lifecycle__accept">
              <Checkbox
                checked={accepted === shown}
                disabled={deleteMutation.isPending}
                onChange={(checked) => setAccepted(checked ? shown : null)}
              >
                Delete all of this for good
              </Checkbox>
            </div>
          )}
        </>
      }
      confirmLabel="Delete"
      confirmDisabled={counting || (needsTick && accepted !== shown)}
      variant="danger"
      pending={deleteMutation.isPending}
      error={deleteError}
      onConfirm={() => void deleteProject()}
      onCancel={() => {
        setDeleteError(null);
        setAccepted(null);
        onClose();
      }}
    />
  );
}
