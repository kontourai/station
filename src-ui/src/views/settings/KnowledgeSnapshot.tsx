import { KNOWLEDGE_SNAPSHOTS } from '@kontourai/station-contracts/knowledge-store';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { useCopyToClipboardToast } from '../../hooks/useCopyToClipboardToast';

export function KnowledgeSnapshot() {
  const [id, setId] = useState<string>('github');
  const source =
    KNOWLEDGE_SNAPSHOTS.find((item) => item.id === id) ??
    KNOWLEDGE_SNAPSHOTS[0];
  const copy = useCopyToClipboardToast(true);
  // Only fixed examples go to the clipboard. Never interpolate a host path or credentials.
  const command = `station knowledge snapshot ${source.id} ${source.reference}`;
  return (
    <details className="knowledge-store-section__details">
      <summary>Copy from GitHub, Notion or another source</summary>
      <div className="content-stack">
        <div className="settings__row-controls">
          <Select
            aria-label="Copy from"
            value={id}
            onChange={(event) => setId(event.target.value)}
          >
            {KNOWLEDGE_SNAPSHOTS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </Select>
          <Button variant="ghost" onClick={() => void copy(command)}>
            Copy command
          </Button>
        </div>
        <span>{source.settings}</span>
        <code className="knowledge-store-section__path">{command}</code>
        <p className="settings__field-hint">
          Replace the example on this Station, run it in a terminal, then choose
          the new folder above. Copies stay here even if access changes.
        </p>
      </div>
    </details>
  );
}
