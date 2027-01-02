import { taskPlan } from '@kontourai/station-contracts/task-review';
import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import { useRef, useState } from 'react';
import { AnchoredMenu } from '../AnchoredMenu';
import { IconButton } from '../IconButton';
import {
  ChecklistGlyph,
  DiffGlyph,
  DocumentGlyph,
  MoreGlyph,
  TrashGlyph,
} from '../icons/Glyph';
import { inItsPlace, latePart } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import './TaskReferences.css';

const TaskReferences = latePart(
  () => import('./TaskReferences'),
  inItsPlace(
    'Task references',
    <SkeletonBlock label="Loading Task references" />,
  ),
);
const sources = [
  { kind: 'context', title: 'Task context', glyph: DocumentGlyph },
  { kind: 'requirement', title: 'Link requirement', glyph: ChecklistGlyph },
  { kind: 'pages', title: 'Compare pages', glyph: DiffGlyph },
] as const;
type Source = (typeof sources)[number];
export type ReferenceKind = Source['kind'];

export default function TaskReferenceMenu({
  onAdd,
  onDiscard,
  disabled = false,
  ...task
}: {
  taskId: string;
  taskCreatedAt: string;
  projectSlug: string;
  context?: TaskRoomContextSnapshot | null;
  draft: string;
  disabled?: boolean;
  onAdd(request: string): void;
  onDiscard(): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [choice, setChoice] = useState<Source>();
  const open = !!anchor && !disabled;
  const plan = open
    ? taskPlan(task.context?.text || task.context?.description || '')
    : undefined;
  return (
    <>
      <IconButton
        ref={trigger}
        aria-label="Task references"
        className="room-composer__tool task-references-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={({ currentTarget }) =>
          setAnchor(
            open
              ? null
              : (currentTarget.closest<HTMLElement>('.room-composer__frame') ??
                  currentTarget),
          )
        }
      >
        <MoreGlyph />
      </IconButton>
      {open && (
        <AnchoredMenu
          label="Task references"
          anchorRef={trigger}
          anchor={anchor}
          placement="start"
          className="menu-surface task-references-menu"
          onClose={() => setAnchor(null)}
        >
          {sources.map((source) => {
            if (source.kind === 'requirement' && !plan?.checklist.length)
              return null;
            return (
              <button
                type="button"
                key={source.kind}
                role="menuitem"
                className="menu-row"
                aria-haspopup="dialog"
                onClick={() => {
                  setAnchor(null);
                  setChoice(source);
                }}
              >
                <span className="menu-row__glyph">
                  <source.glyph />
                </span>
                {source.title}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            className="menu-row task-references-menu__discard"
            aria-haspopup="dialog"
            onClick={() => {
              setAnchor(null);
              onDiscard();
            }}
          >
            <span className="menu-row__glyph">
              <TrashGlyph />
            </span>
            Discard draft
          </button>
        </AnchoredMenu>
      )}
      {choice && !disabled && (
        <TaskReferences
          {...task}
          kind={choice.kind}
          title={choice.title}
          onClose={() => setChoice(undefined)}
          onAdd={(request) => {
            setChoice(undefined);
            onAdd(request);
          }}
        />
      )}
    </>
  );
}
