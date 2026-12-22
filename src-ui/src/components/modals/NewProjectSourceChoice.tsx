import { useId } from 'react';
import type { NewProjectSource } from '../../hooks/useNewProjectDraft';
import { useLocale } from '../../i18n/LocaleContext';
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
  const locale = useLocale();
  const name = useId();
  const choices = [
    {
      value: 'empty',
      title: locale.ui('Start empty'),
      description: locale.message('project.empty', { station: stationName }),
      Icon: PlusGlyph,
      offered: true,
    },
    {
      value: 'folder',
      title: locale.ui('A folder'),
      description: locale.message('project.folder', { station: stationName }),
      Icon: FolderGlyph,
      offered: offerFolder,
    },
    {
      value: 'clone',
      title: locale.ui('Clone from Git'),
      description: locale.ui('GitHub, GitLab or any Git URL'),
      Icon: DownloadGlyph,
      offered: offerClone,
    },
  ] as const;
  return (
    <fieldset
      {...locale.textProps}
      className={`new-project-modal__intents${compact ? ' new-project-modal__intents--compact' : ''}`}
    >
      <legend {...locale.textProps} className="editor-label">
        {locale.ui('Where does the work live?')}
      </legend>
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
