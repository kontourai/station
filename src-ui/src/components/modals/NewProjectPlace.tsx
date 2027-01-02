import { useId, useState } from 'react';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import type { useNewProjectModalState } from '../../hooks/useNewProjectModalState';
import type { NewProjectPlace as Place } from '../../hooks/useNewProjectPlace';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { Button } from '../Button';
import { PathAutocomplete } from '../PathAutocomplete';

const PROBLEMS = {
  'missing-parent': 'That folder isn’t there.',
  'not-writable': 'Station can’t write there. Choose another folder.',
  'inside-station':
    'That is where Station keeps its own data. Choose another folder.',
};

const inside = (parent: string, name: string) =>
  `${parent}${parent.includes('\\') ? '\\' : '/'}${name}`;

/**
 * The folder Station makes for a new Project, said before it is made: one line
 * under the name, with a way to have it elsewhere.
 */
export function NewProjectPlace({
  state,
  place,
  nameTaken,
  onUseFolder,
}: {
  state: ReturnType<typeof useNewProjectModalState>;
  place: Place;
  /** Said at the button; another name changes this folder too. */
  nameTaken: boolean;
  /** Works in a folder that is there already, instead of making one. */
  onUseFolder?: (path: string) => void;
}) {
  const { draft } = state;
  const station = useActiveStationName();
  const fieldId = useId();
  const lineId = useId();
  const taken = nameTaken ? undefined : place.taken;
  const [changing, setChanging] = useState(draft.parentFolder !== null);
  const elsewhere = station && !isLoopbackOrigin(state.apiBase);
  return (
    <>
      {changing && (
        <div className="editor-field new-project-modal__parent">
          <label className="editor-label" htmlFor={fieldId}>
            Folder
          </label>
          <PathAutocomplete
            autoFocus
            id={fieldId}
            value={draft.parentFolder ?? place.parent}
            onChange={draft.setParentFolder}
            placeholder={place.parent}
            className="editor-input path-autocomplete__input new-project-modal__working-dir-input"
            browsable
            gitTags
            browseLabel="Browse…"
            aria-invalid={place.problem ? true : undefined}
            aria-describedby={lineId}
          />
        </div>
      )}
      <p
        className={`new-project-modal__place${place.problem ? ' new-project-modal__place--problem' : ''}`}
        id={lineId}
        role={place.problem || taken ? 'status' : undefined}
      >
        {place.problem ? (
          <span>{PROBLEMS[place.problem]}</span>
        ) : (
          <span>
            Goes to{' '}
            <code className="new-project-modal__place-path">
              {/* No folder is promised for a name that can't be used. */}
              {nameTaken ? place.parent : place.folder}
            </code>
            {elsewhere && ` on ${station}`}
          </span>
        )}
        {(taken || !changing || place.usual) && (
          <span className="new-project-modal__place-more">
            {taken && <span>{taken} is taken.</span>}
            {taken && onUseFolder && (
              <Button
                variant="ghost"
                tone="link"
                onClick={() => onUseFolder(inside(place.parent, taken))}
              >
                Use it instead
              </Button>
            )}
            {changing ? (
              place.usual && (
                <Button
                  variant="ghost"
                  tone="link"
                  onClick={() => {
                    draft.setParentFolder(place.usual!);
                    setChanging(false);
                  }}
                >
                  Use {place.usual}
                </Button>
              )
            ) : (
              <Button
                variant="ghost"
                tone="link"
                onClick={() => setChanging(true)}
              >
                Change
              </Button>
            )}
          </span>
        )}
      </p>
    </>
  );
}
