import type { KnowledgeStoreRootView } from '@kontourai/station-contracts/knowledge-store';
import {
  knowledgeRootIncarnationKey,
  useKnowledgeRootsQuery,
  useNavigation,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { isRelevantRoot } from './roots';
import { Empty, ErrorState, Skeleton } from './state';

function canCapture(root: KnowledgeStoreRootView) {
  return (
    !!root.registrationId &&
    (root.adapterId === 'kit-default-store' ||
      root.adapterId === 'kit-obsidian-store')
  );
}

/** Keep the manual choice separate from the live registration. A reused ID
 * must never select another store, even for a single render. */
export function useRootPicker(onChange: () => void, writable = false) {
  const selectedProject = useNavigation().selectedProject ?? null;
  const query = useKnowledgeRootsQuery({
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    staleTime: 0,
  });
  const [choice, setChoice] = useState<string | null>(null);
  const roots = (query.data ?? []).filter(
    (root) =>
      isRelevantRoot(root, selectedProject) && (!writable || canCapture(root)),
  );
  const root =
    !query.isError && query.isFetchedAfterMount
      ? roots.find(
          (candidate) => knowledgeRootIncarnationKey(candidate) === choice,
        )
      : undefined;
  const missing = choice !== null && !root;
  const select = (next: KnowledgeStoreRootView) => {
    setChoice(knowledgeRootIncarnationKey(next));
    onChange();
  };
  const refresh = () => void query.refetch();

  function picker() {
    if (!query.isFetchedAfterMount) {
      return (
        <div className="mn-root-picker" data-testid="mn-root-picker-loading">
          <Skeleton variant="line" className="mn-root-picker__skeleton" />
        </div>
      );
    }
    if (query.isError) {
      return (
        <ErrorState
          title="Could not load knowledge roots"
          description={
            query.error instanceof Error
              ? query.error.message
              : String(query.error)
          }
          action={
            <button
              type="button"
              className="button button--secondary"
              disabled={query.isFetching}
              onClick={refresh}
            >
              Retry
            </button>
          }
        />
      );
    }
    if (!roots.length) {
      return (
        <Empty
          variant="compact"
          label={
            writable
              ? 'No writable knowledge store available'
              : 'No personal or project knowledge root registered yet'
          }
          description={
            writable
              ? 'Connect a personal or project Kit store in Settings to save a transcript.'
              : 'Connect a personal or project store in Settings to browse records.'
          }
        />
      );
    }
    return (
      <div className="mn-field">
        <label className="mn-field__label" htmlFor="mn-root-select">
          Knowledge root
        </label>
        <select
          id="mn-root-select"
          data-testid="mn-root-select"
          className="mn-select"
          aria-describedby={missing ? 'mn-root-changed' : undefined}
          value={root?.id ?? ''}
          onChange={(event) => {
            const next = roots.find(
              (candidate) => candidate.id === event.target.value,
            );
            if (next) select(next);
          }}
        >
          <option value="" disabled>
            — select a personal or project root —
          </option>
          {roots.map((item) => (
            <option key={item.id} value={item.id}>
              {item.displayName} (
              {item.scope.kind === 'personal' ? 'personal' : 'project'})
            </option>
          ))}
        </select>
        {missing && (
          <span id="mn-root-changed" role="status">
            The selected store changed. Choose a store again.
          </span>
        )}
      </div>
    );
  }
  return { root, picker: picker(), refresh };
}
