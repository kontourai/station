import { Empty, FilteredEmpty } from '../state';
import type { useInboxPanelController } from './useInboxPanelController';

export function InboxSearchEmpty({
  query,
  scope,
  setQuery,
  elsewhere = 0,
}: Pick<
  ReturnType<typeof useInboxPanelController>,
  'query' | 'scope' | 'setQuery'
> & {
  /** Chats the filter hides that do match. */
  elsewhere?: number;
}) {
  const project = scope.projectChoices.get(scope.effectiveValue);
  return (
    <FilteredEmpty
      query={query}
      title={
        project
          ? `No chats match “${query.trim()}” in ${project.label}`
          : `No chats match “${query.trim()}”`
      }
      clearLabel={
        project
          ? elsewhere > 0
            ? `Show ${elsewhere} in other Projects`
            : 'Search all projects'
          : 'Clear search'
      }
      onClear={() => {
        if (project) scope.onChange('all');
        else setQuery('');
      }}
    />
  );
}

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
