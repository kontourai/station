import { defaultStorage } from '@kontourai/station-connect';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';

function readSearches(key: string): string[] {
  try {
    const value: unknown = JSON.parse(defaultStorage.get(key) ?? '[]');
    return Array.isArray(value)
      ? value
          .filter(
            (item): item is string =>
              typeof item === 'string' && item.length > 0 && item.length <= 160,
          )
          .slice(0, 12)
      : [];
  } catch {
    return [];
  }
}

/** Only explicit saves persist. No results or issue bodies are stored. */
export function IssueSearches({
  scope,
  query,
  onSelect,
}: {
  scope: string;
  query: string;
  onSelect: (query: string) => void;
}) {
  const key = 'station-issue-searches:' + scope;
  const [saved, setSaved] = useState(() => readSearches(key));
  const [failed, setFailed] = useState(false);
  const active = saved.includes(query);
  function toggle() {
    const next = active
      ? saved.filter((entry) => entry !== query)
      : [...saved, query];
    const serialized = JSON.stringify(next);
    defaultStorage.set(key, serialized);
    const ok = defaultStorage.get(key) === serialized;
    setFailed(!ok);
    if (ok) setSaved(next);
  }
  if (!saved.length && !query) return null;
  return (
    <>
      <div className="issue-import__filters">
        {saved.length > 0 && (
          <Select
            aria-label="Saved searches"
            value={active ? query : ''}
            onChange={(event) => onSelect(event.target.value)}
          >
            <option value="">Saved searches</option>
            {saved.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </Select>
        )}
        {query && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!active && saved.length >= 12}
            onClick={toggle}
          >
            {active
              ? 'Remove search'
              : saved.length >= 12
                ? '12 searches saved'
                : 'Save search'}
          </Button>
        )}
      </div>
      {failed && (
        <ErrorState
          variant="compact"
          title="Couldn’t save searches on this device"
          onRetry={toggle}
        />
      )}
    </>
  );
}
