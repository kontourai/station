import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import { lazy, Suspense, useRef, useState } from 'react';
import { taskPlan } from '../../views/task-workspace/task-plan';
import { AnchoredMenu } from '../AnchoredMenu';
import { IconButton } from '../IconButton';
import {
  BranchGlyph,
  ChecklistGlyph,
  CodeGlyph,
  DiffGlyph,
  EditGlyph,
  NewChatGlyph,
  SparkleGlyph,
  TrashGlyph,
} from '../icons/Glyph';
import { SkeletonBlock } from '../state';
import {
  fitsTaskDraft,
  type TaskChoice,
  taskChoices,
  taskRequests,
} from './guide-requests';
import './BuildGuide.css';

const TaskBuildGuide = lazy(() => import('./TaskBuildGuide'));
const actions = [
  ['build', CodeGlyph],
  ['verify', ChecklistGlyph],
  ['brief', EditGlyph],
  ['refine', DiffGlyph],
  ['split', BranchGlyph],
  ['fresh', NewChatGlyph],
] as const;

export default function TaskGuideActions({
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
  const [choice, setChoice] = useState<TaskChoice>();
  const open = !!anchor && !disabled;
  const plan = open
    ? taskPlan(task.context?.text || task.context?.description || '')
    : undefined;
  return (
    <>
      <IconButton
        ref={trigger}
        aria-label="Build guide"
        className="room-composer__tool build-guide-trigger"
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
        <SparkleGlyph />
      </IconButton>
      {open && (
        <AnchoredMenu
          label="Build guide"
          anchorRef={trigger}
          anchor={anchor}
          placement="start"
          className="menu-surface build-guide-menu"
          onClose={() => setAnchor(null)}
        >
          {actions.map(([key, Glyph]) => {
            if (key === 'verify' && !plan?.checklist.length) return null;
            const dialog =
              key === 'verify' || key === 'refine' || key === 'fresh';
            const item = dialog ? taskChoices[key] : taskRequests[key];
            const full = !dialog && !fitsTaskDraft(task.draft, item.request);
            return (
              <button
                type="button"
                key={key}
                role="menuitem"
                className="menu-row"
                disabled={full}
                title={
                  full ? 'Shorten the draft to add this request.' : undefined
                }
                aria-haspopup={dialog ? 'dialog' : undefined}
                onClick={() => {
                  setAnchor(null);
                  if (dialog) setChoice(key);
                  else onAdd(item.request);
                }}
              >
                <span className="menu-row__glyph">
                  <Glyph />
                </span>
                {item.label}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            className="menu-row build-guide-menu__discard"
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
        <Suspense fallback={<SkeletonBlock label="Loading build guide" />}>
          <TaskBuildGuide
            {...task}
            step={choice}
            onClose={() => setChoice(undefined)}
            onAdd={(request) => {
              setChoice(undefined);
              onAdd(request);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
