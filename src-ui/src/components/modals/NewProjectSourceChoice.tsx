import { useId } from 'react';
import type { NewProjectSource } from '../../hooks/useNewProjectDraft';
import { DownloadGlyph, FolderGlyph, PlusGlyph } from '../icons/Glyph';

/**
 * "Where does the work live?": three equal choices. A client of a remote
 * Station offers no folder (the host keeps the folders), so it sees two.
 */
export function NewProjectSourceChoice({
  value,
  stationName,
  offerFolder,
  offerClone,
  compact,
  onChange,
}: {
  value: NewProjectSource;
  stationName: string;
  offerFolder: boolean;
  offerClone: boolean;
  /** On a phone, once one is picked, the choices shrink to icon tiles. */
  compact: boolean;
  onChange: (source: NewProjectSource) => void;
}) {
  const name = useId();
  const choices = [
    {
      value: 'empty',
      title: 'Start empty',
      description: `A new, empty workspace on ${stationName}`,
      Icon: PlusGlyph,
      offered: true,
    },
    {
      value: 'folder',
      title: 'A folder',
      description: `A folder already on ${stationName}`,
      Icon: FolderGlyph,
      offered: offerFolder,
    },
    {
      value: 'clone',
      title: 'Clone from Git',
      description: 'GitHub, GitLab or any Git URL',
      Icon: DownloadGlyph,
      offered: offerClone,
    },
  ] as const;
  return (
    <fieldset
      className={`new-project-modal__intents${compact ? ' new-project-modal__intents--compact' : ''}`}
    >
      <legend className="editor-label">Where does the work live?</legend>
      <div className="new-project-modal__intent-grid">
        {choices
          .filter((choice) => choice.offered)
          .map(({ value: choice, title, description, Icon }) => (
            <label key={choice} className="new-project-modal__intent">
              <input
                type="radio"
                name={name}
                value={choice}
                checked={value === choice}
                onChange={() => onChange(choice)}
              />
              <Icon className="new-project-modal__intent-icon" />
              <span>
                <strong>{title}</strong>
                <small>{description}</small>
              </span>
            </label>
          ))}
      </div>
    </fieldset>
  );
}
