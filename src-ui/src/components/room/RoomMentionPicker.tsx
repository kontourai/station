import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../Button';
import { Empty, FilteredEmpty } from '../state';
import { RoomAvatar } from './RoomAvatar';

export interface RoomMentionCandidate {
  readonly id: string;
  readonly name: string;
  readonly agent: boolean;
  /** Shown after the name, such as an agent's handle. */
  readonly handle?: string;
  readonly description?: string;
  readonly ready: boolean;
  readonly unavailableReason?: string;
}

export interface RoomMentionQuery {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

const MAX_CANDIDATES = 8;

/** The `@query` the caret is inside, if any. */
export function findRoomMention(
  value: string,
  caret: number | null,
): RoomMentionQuery | undefined {
  if (caret === null) return undefined;
  const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
  return match
    ? { start: caret - match[1].length - 1, end: caret, query: match[1] }
    : undefined;
}

/**
 * Picker state for a room composer: which `@` query is open, the filtered
 * people and agents, and the keyboard rules (arrows move, Enter or Tab picks,
 * Escape closes, and so does a press outside the composer). Whoever can answer
 * comes first, so Enter picks somebody; on one who can't, it says why. The room
 * decides what picking does.
 */
export function useRoomMention({
  candidates,
  enabled,
  onPick,
}: {
  candidates: readonly RoomMentionCandidate[];
  enabled: boolean;
  onPick(candidate: RoomMentionCandidate, mention: RoomMentionQuery): void;
}) {
  const [mention, setMention] = useState<RoomMentionQuery>();
  const [active, setActive] = useState(0);
  const [refused, setRefused] = useState(false);
  const select = (index: number) => {
    setActive(index);
    setRefused(false);
  };
  const query = mention?.query.toLocaleLowerCase() ?? '';
  const filtered = candidates
    .filter((candidate) =>
      `${candidate.name} ${candidate.handle ?? candidate.id} ${candidate.description ?? ''}`
        .toLocaleLowerCase()
        .includes(query),
    )
    .sort((a, b) => Number(b.ready) - Number(a.ready))
    .slice(0, MAX_CANDIDATES);
  const selected = Math.min(active, Math.max(0, filtered.length - 1));
  const open = enabled && !!mention;
  const pick = (index: number) => {
    const candidate = filtered[index];
    if (!candidate || !mention) return;
    if (!candidate.ready) {
      setActive(index);
      setRefused(true);
      return;
    }
    setMention(undefined);
    onPick(candidate, mention);
  };
  return {
    mention,
    open,
    filtered,
    selected,
    /** The selected one was chosen and can't answer. */
    refused,
    pick,
    find(value: string, caret: number | null) {
      select(0);
      setMention(findRoomMention(value, caret));
    },
    openAt(position: number) {
      select(0);
      setMention({ start: position, end: position, query: '' });
    },
    close() {
      setMention(undefined);
    },
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (!open || event.nativeEvent.isComposing || event.keyCode === 229)
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setMention(undefined);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        select(
          Math.max(
            0,
            Math.min(
              filtered.length - 1,
              selected + (event.key === 'ArrowDown' ? 1 : -1),
            ),
          ),
        );
      } else if (
        (event.key === 'Enter' && !event.shiftKey) ||
        event.key === 'Tab'
      ) {
        if (!filtered.length) return;
        event.preventDefault();
        pick(selected);
      }
    },
  };
}

/** The conversation this composer writes to: the nearest one on screen. */
function conversationOf(list: HTMLElement) {
  for (
    let node = list.closest('.room-composer')?.parentElement;
    node;
    node = node.parentElement
  ) {
    const found = [...node.querySelectorAll<HTMLElement>('.room-conversation')]
      .filter((room) => room.getClientRects().length > 0)
      .at(-1);
    if (found) return found;
  }
}

/**
 * Room under the newest message for as long as the list lies over the
 * conversation. A reader at the end sees the messages move up once and come
 * back when it closes; for one reading further up nothing moves
 * (`RoomConversation` follows its end only then). While the list is open the
 * room never shrinks, so that typing a name moves nothing, and while agents are
 * still being found it is as high as the list can get.
 */
function useMessagesAbove(
  list: RefObject<HTMLElement | null>,
  open: boolean,
  loading: boolean,
) {
  const waiting = useRef(loading);
  waiting.current = loading;
  useLayoutEffect(() => {
    const element = list.current;
    const room = open && element ? conversationOf(element) : undefined;
    const messages = room?.querySelector('.room-conversation__scroller');
    if (!element || !room || !messages) return;
    let covered = 0;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const most = Number.parseFloat(getComputedStyle(element).maxHeight);
      const top =
        waiting.current && most
          ? Math.min(box.top, box.bottom - most)
          : box.top;
      const next = Math.ceil(messages.getBoundingClientRect().bottom - top);
      if (next <= covered) return;
      covered = next;
      room.style.setProperty('--room-covered', `${next}px`);
    };
    measure();
    const size =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(measure);
    size?.observe(element);
    return () => {
      size?.disconnect();
      room.style.removeProperty('--room-covered');
    };
  }, [list, open]);
}

const FINDING = 'Finding agents…';

const reasonOf = (candidate: RoomMentionCandidate) =>
  candidate.unavailableReason ?? 'Unavailable';

/** The `@` list: people and agents together, agents marked. */
export function RoomMentionPicker({
  id,
  state,
  loading = false,
  failed = false,
  agents = true,
  onClearQuery,
}: {
  id: string;
  state: ReturnType<typeof useRoomMention>;
  loading?: boolean;
  failed?: boolean;
  /** False where only people can be mentioned. */
  agents?: boolean;
  onClearQuery(): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { open, close } = state;
  // The list lies over the newest messages, and a phone has no Escape: a press
  // anywhere outside the composer closes it. What is typed stays.
  useEffect(() => {
    if (!open) return;
    const onPress = (event: PointerEvent) => {
      const composer = list.current?.closest('.room-composer');
      if (event.target instanceof Node && !composer?.contains(event.target))
        close();
    };
    document.addEventListener('pointerdown', onPress);
    return () => document.removeEventListener('pointerdown', onPress);
  }, [open, close]);
  useMessagesAbove(list, open, loading);
  const { filtered, selected, mention } = state;
  // The arrows reach rows below the fourth.
  useEffect(() => {
    if (open)
      document
        .getElementById(`${id}-option-${selected}`)
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, id, selected]);
  if (!open || !mention) return null;
  const refused = state.refused ? filtered[selected] : undefined;
  const none = !loading && !filtered.length;
  const nothing = mention.query
    ? `No ${agents ? 'people or agents' : 'people'} match “${mention.query}”`
    : 'Nothing available';
  return (
    <div ref={list} className="room-mention-picker">
      {/* One region says what the list can't: the list itself may hold only
          its options, and is there only while it has some. */}
      <span className="sr-only" role="status">
        {refused
          ? `${refused.name}: ${reasonOf(refused)}`
          : loading
            ? FINDING
            : none
              ? nothing
              : ''}
      </span>
      {failed && (
        <p className="room-mention-picker__note" role="alert">
          Agent choices are unavailable.
        </p>
      )}
      {none &&
        (mention.query ? (
          <FilteredEmpty
            query={mention.query}
            title={nothing}
            onClear={onClearQuery}
          />
        ) : (
          <Empty variant="compact" label={nothing} />
        ))}
      {filtered.length > 0 && (
        <div
          id={id}
          role="listbox"
          aria-label={agents ? 'Mention a person or agent' : 'Mention a person'}
          className="room-mention-picker__options"
        >
          {filtered.map((candidate, index) => (
            <Button
              key={`${candidate.agent ? 'agent' : 'person'}:${candidate.id}`}
              id={`${id}-option-${index}`}
              role="option"
              tabIndex={-1}
              variant="ghost"
              className="room-mention-picker__option"
              aria-selected={selected === index}
              // Not `disabled`: choosing one that can't answer says why.
              aria-disabled={!candidate.ready}
              data-refused={refused === candidate || undefined}
              // Keep focus (and the caret) in the field while picking.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => state.pick(index)}
            >
              <RoomAvatar name={candidate.name} agent={candidate.agent} />
              <span className="room-mention-picker__text">
                <span className="room-mention-picker__name">
                  <span className="room-mention-picker__label">
                    {candidate.name}
                  </span>
                  {/* Whitespace keeps the accessible name readable; flex
                  layout does not draw it. */}
                  {candidate.agent && ' '}
                  {candidate.agent && (
                    <span className="room-row__badge">Agent</span>
                  )}
                </span>{' '}
                <span className="room-mention-picker__description">
                  {[
                    candidate.agent
                      ? `@${candidate.handle ?? candidate.id}`
                      : '',
                    candidate.ready
                      ? candidate.description
                      : reasonOf(candidate),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </Button>
          ))}
        </div>
      )}
      {loading && (
        <p className="room-mention-picker__finding" aria-hidden="true">
          {FINDING}
        </p>
      )}
    </div>
  );
}
