import { useRef } from 'react';
import { relativeTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import './ReplaceNewerDialog.css';

/** One changed field: its name on the page and, for a text, what it says. */
export interface NewerField {
  label: string;
  /** What is saved now. Left out for a change that is not text. */
  text?: string;
  /** What this person typed, shown beside it. */
  yours?: string;
}

/** One version, with the lines the other does not have picked out. */
function VersionText({ text, other }: { text: string; other?: string }) {
  if (!text) return <pre className="replace-newer__blank">Empty</pre>;
  const lines = text.split('\n');
  const others = new Set(other?.split('\n'));
  // Marking the only line there is would say nothing.
  const mark = other !== undefined && lines.length > 1;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a long text scrolls, and a keyboard has to reach it.
    <pre tabIndex={0}>
      {lines.map((line, index) => (
        <span key={index}>
          {mark && line && !others.has(line) ? <mark>{line}</mark> : line}
          {index < lines.length - 1 && '\n'}
        </span>
      ))}
    </pre>
  );
}

/**
 * Asked when Save would replace what another window, device or command saved
 * after this edit began. The one question for this, wherever something is
 * edited: nothing on the page moves, the versions can be read before choosing,
 * and going back keeps what was typed.
 */
export function ReplaceNewerDialog({
  isOpen,
  what,
  savedAt,
  newer,
  onGoBack,
  onUseNewer,
  onReplace,
}: {
  isOpen: boolean;
  /** What is newer, in the page's own word: instructions, settings, skill. */
  what: string;
  /** When the newer version was saved, as Station stored it. */
  savedAt?: string | undefined;
  newer: readonly NewerField[];
  onGoBack: () => void;
  /** Takes the newer version of these fields into the page, unsaved. */
  onUseNewer?: () => void;
  onReplace: () => void;
}) {
  const goBack = useRef<HTMLButtonElement>(null);
  const at = savedAt ? Date.parse(savedAt) : Number.NaN;
  const when = Number.isFinite(at)
    ? `Saved ${relativeTime(at, Date.now(), 'explicit')} somewhere else, while you were editing here.`
    : 'Saved somewhere else, while you were editing here.';
  const named = newer.filter((field) => field.text === undefined);
  if (!isOpen) return null;
  return (
    <Dialog
      role="alertdialog"
      title={`Replace the newer ${what}?`}
      subtitle={`${when} Going back keeps what you typed.`}
      size="lg"
      panelClassName="replace-newer-dialog"
      onClose={onGoBack}
      initialFocusRef={goBack}
      initialFocusPolicy="always"
      footer={
        <>
          <Button ref={goBack} variant="secondary" onClick={onGoBack}>
            Go back
          </Button>
          <Button variant="primary" onClick={onReplace}>
            Replace with mine
          </Button>
        </>
      }
    >
      <div className="replace-newer">
        {onUseNewer && (
          <p className="replace-newer__other">
            Don’t need yours?{' '}
            <Button variant="ghost" tone="link" onClick={onUseNewer}>
              Use the newer one
            </Button>
          </p>
        )}
        {named.length > 0 && (
          <p>Changed there: {named.map((field) => field.label).join(', ')}</p>
        )}
        {newer.map(({ label, text, yours }) =>
          text === undefined ? null : (
            <section key={label} aria-label={label}>
              <h4>{label}</h4>
              <div className="replace-newer__texts">
                {yours !== undefined && (
                  <figure>
                    <figcaption>Yours</figcaption>
                    <VersionText text={yours} other={text} />
                  </figure>
                )}
                <figure>
                  <figcaption>Saved elsewhere</figcaption>
                  <VersionText text={text} other={yours} />
                </figure>
              </div>
            </section>
          ),
        )}
      </div>
    </Dialog>
  );
}
