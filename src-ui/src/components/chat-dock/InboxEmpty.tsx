import { useLocale } from '../../i18n/LocaleContext';
import { Empty, FilteredEmpty } from '../state';
import type { useInboxPanelController } from './useInboxPanelController';

export function InboxSearchEmpty({
  query,
  scope,
  setQuery,
}: Pick<
  ReturnType<typeof useInboxPanelController>,
  'query' | 'scope' | 'setQuery'
>) {
  const locale = useLocale();
  const project = scope.projectChoices.get(scope.effectiveValue);
  return (
    <FilteredEmpty
      query={query}
      title={
        project
          ? locale.message('inbox.noProjectResults', {
              query: query.trim(),
              project: project.label,
            })
          : locale.message('inbox.noResults', { query: query.trim() })
      }
      clearLabel={
        project ? locale.ui('Search all projects') : locale.ui('Clear search')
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
  const locale = useLocale();
  return filtered ? (
    <FilteredEmpty
      query=""
      title={locale.ui('Nothing matches this filter')}
      description=""
      clearLabel={locale.ui('Show all')}
      onClear={onShowAll}
    />
  ) : (
    <Empty variant="compact" label={locale.ui('No chats yet')} />
  );
}
