// The two one-line notices about something that stays on screen. They share a
// file so that both are in the shell's first download: the bundler places whole
// files, the shell draws `HeldReadNote`, and the start box must be able to say
// that the Station is offline when nothing more can be downloaded.
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useOnline } from '../../hooks/useOnline';
import { messageTime } from '../../utils/relativeTime';
import { Button } from '../Button';
import {
  CheckGlyph,
  CloseGlyph,
  InfoGlyph,
  OfflineGlyph,
  TimeGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import './AttachedNotice.css';

export interface AttachedNoticeMessage {
  /**
   * One meaning each. `warning`: it didn't happen, and trying again or the
   * action beside it can still make it happen. `danger`: something is lost or
   * can't be done, and trying again won't change that. `success`: it happened.
   * `info`: news, nothing to do.
   */
  tone: 'warning' | 'danger' | 'success' | 'info';
  /** What happened, in a few words. Lists of names belong behind the action. */
  text: string;
  detail?: ReactNode;
  /** Words for whoever asks: only shown once Details is pressed. */
  behind?: ReactNode;
  /** The next step. */
  action?: {
    label: string;
    onClick: () => void;
    pending?: boolean;
    variant?: 'primary' | 'link';
  };
  onDismiss?: () => void;
  /**
   * How often the person has tried. It marks the notice as an answer to them:
   * it is brought into view, and a second failure is seen and heard.
   */
  attempt?: number;
  /** Seen again, but read out before: it is not announced a second time. */
  silent?: boolean;
}

/**
 * The person's tries at a read, for `attempt`. Its automatic tries do not
 * count: `pressedAt` is the read's failure count when Retry was first pressed.
 */
export function triesFrom(
  pressedAt: number | undefined,
  failures: number,
): number | undefined {
  return pressedAt === undefined ? undefined : failures - pressedAt + 1;
}

const TONE_GLYPH = {
  warning: WarningGlyph,
  danger: WarningGlyph,
  success: CheckGlyph,
  info: InfoGlyph,
};

/** What a press can land on, and what else must stay readable. */
const CONTROLS =
  'a[href],button,input,select,textarea,summary,[role="switch"],[tabindex="0"],[data-notice-stops]';
const MOST_LINES = 6;

/** What an element scrolls with, or is fixed with. */
function frame(element: Element) {
  let up = element.parentElement;
  while (up) {
    const { overflowY, position } = getComputedStyle(up);
    if (/auto|scroll/.test(overflowY) || position === 'fixed') break;
    up = up.parentElement;
  }
  return up;
}

/** Whether a line is hidden. Tall letters alone reach a little out of theirs. */
const isCut = (words: HTMLElement) =>
  words.scrollHeight > words.clientHeight + 6;

/** Whether the end of the first sentence, or of "Not saved:", is cut off. */
function cutsFirst(words: HTMLElement) {
  const text = words.querySelector('span')?.firstChild;
  if (!text || !isCut(words)) return false;
  const all = text.textContent ?? '';
  const end = all.search(/[.!?…:](?=\s)/) + 1 || all.length;
  const last = document.createRange();
  last.setStart(text, end - 1);
  last.setEnd(text, end);
  const at = last.getBoundingClientRect();
  const box = words.getBoundingClientRect();
  const middle = at.top + at.height / 2;
  // The "…" takes the end of the last line.
  return (
    middle > box.bottom ||
    (middle + at.height > box.bottom && at.right + at.height > box.right)
  );
}

/**
 * Keeps the strip off the next control: as many lines as there is room for
 * before it, or as its lowest height holds. Returns whether that cut the text.
 */
function useRoom(
  strip: RefObject<HTMLDivElement | null>,
  text: RefObject<HTMLDivElement | null>,
  {
    said,
    open,
    lines,
    up,
    stops,
  }: {
    said: string | undefined;
    open: boolean;
    lines: number | undefined;
    up: boolean;
    /** Never over the next control, not even to say what happened in full. */
    stops: boolean;
  },
) {
  const [cut, setCut] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once cut, the text is measured again with Details beside it.
  useLayoutEffect(() => {
    const element = strip.current;
    const words = text.current;
    if (!element || !words) return;
    const show = (most?: number) => {
      if (most)
        element.style.setProperty('--attached-notice-lines', String(most));
      element.toggleAttribute('data-clamped', Boolean(most));
    };
    const measure = () => {
      show();
      element.removeAttribute('data-tight');
      element.removeAttribute('data-short');
      if (said === undefined) return setCut(false);
      if (open) return;
      show(lines);
      let shown = lines ?? 0;
      const covers = (box: DOMRect) => {
        const own = element.getBoundingClientRect();
        return (
          box.right > own.left &&
          box.left < own.right &&
          (up
            ? box.bottom < own.bottom && box.bottom > own.top + 0.5
            : box.top > own.top && box.top < own.bottom - 0.5)
        );
      };
      // What scrolls by itself, or stays while this scrolls, is not next to it.
      const near = frame(element);
      const next = [...(near ?? document).querySelectorAll(CONTROLS)].flatMap(
        (control) => {
          const box = control.getBoundingClientRect();
          return covers(box) &&
            !element.parentElement?.contains(control) &&
            frame(control) === near
            ? [box]
            : [];
        },
      );
      const fill = () => {
        shown = 1;
        show(1);
        const least = element.offsetHeight;
        while (shown < (lines ?? MOST_LINES)) {
          show(shown + 1);
          // Fewer lines help only where they make it lower.
          if (element.offsetHeight > least && next.some(covers)) {
            show(shown);
            break;
          }
          shown += 1;
        }
        return element.offsetHeight;
      };
      if (next.length) {
        element.setAttribute('data-tight', '');
        const height = fill();
        // Its buttons no longer fit beside the text: Details goes first.
        if (next.some(covers)) {
          element.setAttribute('data-short', '');
          if (fill() >= height) {
            element.removeAttribute('data-short');
            fill();
          }
        }
      }
      // What happened is said in full: Details gives up its room for it, and
      // then the strip grows.
      if (shown && !stops && cutsFirst(words)) {
        element.setAttribute('data-short', '');
        while (shown < MOST_LINES && cutsFirst(words)) show(++shown);
      }
      setCut(isCut(words));
    };
    measure();
    if (typeof ResizeObserver === 'undefined' || !element.parentElement) return;
    const watch = new ResizeObserver(measure);
    watch.observe(element.parentElement);
    return () => watch.disconnect();
  }, [strip, text, said, open, lines, up, stops, cut]);
  return cut;
}

/**
 * What happened to one field, row or box, shown on it. Nothing else moves when
 * it comes, changes or goes, and the next control stays free to press: a text
 * with too little room before it ends in "…" and Details opens the rest.
 *
 * `place="line"` takes over a line that is always there; `children` is what
 * that line says otherwise. With `side="top"` it is the last line of a box it
 * must not leave: it grows up, and stops before the next control even where
 * that cuts what happened. `place="over"` is for a control without such a
 * line: it lies over what follows (`side="bottom"`) or precedes it, and its
 * parent must be `position: relative`. A text that needs more room grows over
 * neighbours that can't be pressed.
 *
 * Keep it mounted and pass `notice={null}`: a status region that is inserted
 * already filled is not reliably announced. The result of a write beside its
 * button is `WriteOutcome`; a failed read is `ReadFailure`.
 */
export function AttachedNotice({
  notice,
  place = 'line',
  side = 'bottom',
  lines,
  id,
  className,
  children,
}: {
  notice: AttachedNoticeMessage | null;
  place?: 'line' | 'over';
  /** For `over`: the edge of the parent it hangs from. For `line`: it grows. */
  side?: 'top' | 'bottom';
  /** The most lines of text before Details, also where there is more room. */
  lines?: number;
  /** Of the text, for the control it is about to be described by. */
  id?: string;
  className?: string;
  children?: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const attempt = notice?.attempt;
  const shown = notice !== null;
  const said = notice ? `${attempt ?? ''} ${notice.text}` : undefined;
  // Another message, or another try, starts closed again.
  const [opened, setOpened] = useState<string>();
  const open = shown && opened === said;
  const cut = useRoom(strip, words, {
    said,
    open,
    lines,
    up: side === 'top',
    stops: place === 'line' && side === 'top',
  });
  useEffect(() => {
    if (shown && attempt !== undefined)
      strip.current?.scrollIntoView?.({ block: 'nearest' });
  }, [shown, attempt]);
  const Glyph = notice && TONE_GLYPH[notice.tone];
  const primary = notice?.action?.variant === 'primary';
  const failed = notice?.tone === 'warning' || notice?.tone === 'danger';
  return (
    <div
      className={[
        'attached-notice',
        `attached-notice--${place}`,
        place === 'over' && `attached-notice--${side}`,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {place === 'line' && (
        <div className="attached-notice__rest" inert={shown}>
          {children}
        </div>
      )}
      <div
        ref={strip}
        className="attached-notice__strip"
        data-tone={notice?.tone}
        data-action={notice?.action?.variant}
      >
        {/* Replays with each attempt, apart from the region that is read out. */}
        {shown && (
          <span
            key={attempt}
            className="attached-notice__flash"
            aria-hidden="true"
          />
        )}
        {Glyph && (
          <span className="attached-notice__icon" aria-hidden="true">
            <Glyph />
          </span>
        )}
        <div
          ref={words}
          className="attached-notice__text"
          role="status"
          id={id}
          aria-live={notice?.silent ? 'off' : undefined}
        >
          {notice && (
            <>
              <span
                className={notice.detail ? 'attached-notice__title' : undefined}
              >
                {notice.text}
              </span>
              {failed && attempt !== undefined && attempt > 1 && (
                <span className="attached-notice__attempts">
                  {` Tried ${attempt} times.`}
                </span>
              )}
              {notice.detail && (
                <div className="attached-notice__detail">{notice.detail}</div>
              )}
              {open && notice.behind && (
                <div className="attached-notice__detail">{notice.behind}</div>
              )}
            </>
          )}
        </div>
        {notice && (open || cut || notice.behind) && (
          <Button
            variant="ghost"
            tone="link"
            size="sm"
            className="attached-notice__details"
            aria-expanded={open}
            onClick={() => setOpened(open ? undefined : said)}
          >
            {open ? 'Less' : 'Details'}
          </Button>
        )}
        {notice?.action && (
          <Button
            variant={primary ? 'primary' : 'ghost'}
            tone={primary ? undefined : 'link'}
            size={primary ? undefined : 'sm'}
            pending={notice.action.pending}
            onClick={notice.action.onClick}
          >
            {notice.action.label}
          </Button>
        )}
        {notice?.onDismiss && (
          <Button
            variant="ghost"
            size="sm"
            className="attached-notice__dismiss"
            aria-label="Dismiss"
            onClick={notice.onDismiss}
          >
            <CloseGlyph />
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Rows that are held from an earlier answer, one line under their list:
 * "From 4:52 PM · Refresh", or "Offline · from 4:52 PM" while the connection
 * is down ("Offline" alone when nothing was ever held, with no action: it asks
 * again by itself when the connection returns). The rows stay; this says how old they are and is the one place to
 * ask again. `failed` is a refresh that was refused or errored, not one that is
 * merely pending. A 14px mark leads the line (a clock, or a broken signal while
 * offline), so the state reads by shape as well as by ink.
 */
interface HeldReadNoteProps {
  /** When the held answer arrived (`dataUpdatedAt`). */
  since: number;
  failed?: boolean;
  retrying?: boolean;
  onRefresh?: () => void;
  className?: string;
}

export function HeldReadNote({
  since,
  failed = false,
  retrying = false,
  onRefresh,
  className,
  onHide,
}: HeldReadNoteProps & { onHide?: () => void }) {
  const online = useOnline();
  const time = since > 0 ? messageTime(since, Date.now()) : '';
  if (online && !failed) return null;
  const text = !online
    ? time
      ? `Offline · from ${time}`
      : 'Offline'
    : time
      ? `From ${time}`
      : "Couldn't refresh";
  return (
    <div
      className={`held-read-note${className ? ` ${className}` : ''}`}
      data-offline={online ? undefined : 'true'}
      role="status"
    >
      {/* Shape as well as colour: a clock for rows held from an earlier answer,
          a broken signal while the connection is down. */}
      <span className="held-read-note__glyph" aria-hidden="true">
        {online ? <TimeGlyph /> : <OfflineGlyph />}
      </span>
      <span className="held-read-note__time">{text}</span>
      {online && onRefresh && <span aria-hidden="true">·</span>}
      {online && onRefresh && (
        <Button
          variant="ghost"
          tone="link"
          size="sm"
          pending={retrying}
          onClick={onRefresh}
        >
          Refresh
        </Button>
      )}
      {onHide && (
        <Button variant="ghost" size="sm" onClick={onHide}>
          Hide until it changes
        </Button>
      )}
    </div>
  );
}
