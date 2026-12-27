import { useId, useState } from 'react';
import { DisclosureToggle } from '../DisclosureToggle';

const NAMED = 2;
const LISTED = 20;

/** In the order a person wants to know them. */
const REASONS: ReadonlyArray<readonly [reason: string, words: string]> = [
  ['secret', 'May hold a secret'],
  ['closed', 'Station may not open it'],
  ['large', 'Too large to show'],
  ['full', 'More than fits here'],
  ['link', 'A link, or linked from elsewhere'],
  ['staged', 'Staged, but the folder has it as in the last commit'],
  ['unclear', 'Git lists a change, but shows none'],
  ['changed', 'Changed during the reading'],
  ['name', 'Has a name Station can’t read'],
];

const listed = (paths: readonly string[], count: number) =>
  `${paths.slice(0, count).join(', ')}${
    paths.length > count
      ? ` and ${(paths.length - count).toLocaleString()} more`
      : ''
  }`;

/** The files a patch leaves out: their names, and behind a click why. */
export function UndrawnFiles({
  paths,
  reasons = {},
}: {
  paths: readonly string[];
  reasons?: Readonly<Record<string, string>>;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const groups = REASONS.map(([reason, words]) => ({
    words,
    paths: paths.filter((path) => reasons[path] === reason),
  })).filter((group) => group.paths.length > 0);
  return (
    <div className="diff-panel__note">
      <p className="diff-panel__line">Not shown: {listed(paths, NAMED)}</p>
      {groups.length > 0 ? (
        <>
          <DisclosureToggle
            expanded={open}
            onToggle={() => setOpen((value) => !value)}
            controls={id}
          >
            Details
          </DisclosureToggle>
          {open ? (
            <dl id={id} className="diff-panel__reasons">
              {groups.map((group) => (
                <div key={group.words}>
                  <dt>{group.words}</dt>
                  <dd>{listed(group.paths, LISTED)}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
