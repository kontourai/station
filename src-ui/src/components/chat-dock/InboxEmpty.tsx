import { Empty, FilteredEmpty } from '../state';

/**
 * What an empty dock list says, on the desktop dock and the phone sheet alike:
 * one phrase for a list with nothing in it, and a filtered-empty row with a
 * way back when a scope or filter hid what is there.
 */
export function InboxEmpty({
  filtered,
  onShowAll,
}: {
  /** A scope or filter is narrowing the list, so "nothing" may be its doing. */
  filtered: boolean;
  onShowAll: () => void;
}) {
  return filtered ? (
    <FilteredEmpty
      query=""
      title="Nothing matches this filter"
      description=""
      clearLabel="Show all"
      onClear={onShowAll}
    />
  ) : (
    <Empty variant="compact" label="No chats yet" />
  );
}
