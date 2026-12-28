import { Fragment, useEffect, useRef, useState } from 'react';
import './StationPath.css';

/** The end of a path is what a person recognizes: `…/code/trail-notes`. */
function pathEnd(path: string): string | undefined {
  const parts = path.split(/[/\\]/).filter(Boolean);
  if (parts.length < 4) return undefined;
  const separator = path.includes('/') ? '/' : '\\';
  return ['…', ...parts.slice(-2)].join(separator);
}

/** A host-owned folder; its raw path stays selectable and copyable. */
export function StationPath({
  path,
  stationName = 'This Station',
  className,
  short = false,
}: {
  path: string;
  stationName?: string;
  className?: string;
  /**
   * In a sentence for everybody: only the end of the path. The whole of it,
   * and whose it is, stand behind a press or the pointer.
   */
  short?: boolean;
}) {
  // Opened, it is plain text: inside a button it could not be selected.
  const [whole, setWhole] = useState(false);
  const opened = useRef<HTMLElement>(null);
  useEffect(() => {
    if (whole) opened.current?.focus();
  }, [whole]);
  const end = short ? pathEnd(path) : undefined;
  const value = (
    <code
      ref={opened}
      className="station-path__value"
      dir="ltr"
      tabIndex={end && whole ? -1 : undefined}
    >
      <span dir="ltr">
        {(end && !whole ? end : path).split(/(?<=[/\\])/).map((part, index) => (
          <Fragment key={index}>
            {part}
            <wbr />
          </Fragment>
        ))}
      </span>
    </code>
  );
  return (
    <span
      className={['station-path', className].filter(Boolean).join(' ')}
      title={`${stationName}: ${path}`}
    >
      {!short && <span className="station-path__host">{stationName}</span>}
      {end && !whole ? (
        <button
          type="button"
          className="station-path__more"
          aria-label={path}
          aria-expanded={false}
          onClick={() => setWhole(true)}
        >
          {value}
        </button>
      ) : (
        value
      )}
    </span>
  );
}
