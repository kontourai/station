import { type ReactNode, useId } from 'react';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { DisclosureToggle } from '../DisclosureToggle';

/** Presentation only: the recorded root never inherits its children's controls. */
export function WorkItemFamily<T extends HomeWorkItem>({
  root,
  members,
  needsYou,
  open,
  onToggle,
  renderRow,
}: {
  root: T;
  members: readonly T[];
  needsYou: number;
  open: boolean;
  onToggle?: () => void;
  renderRow: (item: T) => ReactNode;
}) {
  const id = useId();
  const noun =
    root.kind === 'task'
      ? members.length === 1
        ? 'work chat'
        : 'work chats'
      : members.length === 1
        ? 'subtask'
        : 'subtasks';
  const summary = `${members.length} ${noun}${needsYou > 0 ? ` · ${needsYou} needs you` : ''}`;
  if (members.length === 0) return renderRow(root);
  return (
    <div className="inbox-row-family">
      {renderRow(root)}
      {!onToggle ? (
        <p className="inbox-row-family__summary">{summary}</p>
      ) : (
        <DisclosureToggle expanded={open} controls={id} onToggle={onToggle}>
          {summary}
        </DisclosureToggle>
      )}
      {open && (
        <section
          id={id}
          className="inbox-row-family__children"
          aria-label={`${root.kind === 'task' ? 'Work chats' : 'Subtasks'} of ${root.title}`}
        >
          {members.map((item) => (
            <div key={item.id}>{renderRow(item)}</div>
          ))}
        </section>
      )}
    </div>
  );
}
