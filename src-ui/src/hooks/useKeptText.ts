import { useEffect, useEffectEvent, useRef } from 'react';
import {
  dropText,
  type KeptText,
  keepText,
  leaveText,
  onTextReleased,
  type TextPlace,
  takeText,
  textTaken,
} from '../lib/kept-text';
import { sameStation, type WaitingStation } from '../lib/waiting-start';

/** What is typed is written down after a pause this long, and on leaving. */
const WRITE_AFTER_MS = 300;

/**
 * Keeps what somebody writes in a box that starts a chat, so that a reload, a
 * crash or an update of Station does not lose it. It is simply there again,
 * for the same person on the same Station. It goes with the text: when the
 * chat has started, or the text was deleted.
 */
export function useKeptText({
  place,
  alsoFrom,
  person,
  station,
  text,
  now,
  record,
  isEmpty,
  before,
  onFound,
  onRoom,
  onOtherPerson,
}: {
  place: TextPlace;
  /** Where this window may have written it instead; it is kept there. */
  alsoFrom?: TextPlace;
  /** Whose text it is (`textOwner`). */
  person: string | null;
  station: WaitingStation;
  text: string;
  /** Whatever else must be written at once when it changes. */
  now: string;
  record: () => KeptText;
  /** Read right before a text is put into the box. */
  isEmpty: () => boolean;
  /** Something nearer than the storage has the text. */
  before?: () => boolean;
  onFound: (kept: KeptText) => void;
  /** `false`: the device has no room for the text; a reload would lose it. */
  onRoom: (hasRoom: boolean) => void;
  /** Another person or Station: what is in the box is `before`'s, not theirs. */
  onOtherPerson: (before: WaitingStation) => void;
}) {
  const owner = useRef(station);
  const writer = useRef(person);
  const { address, namespace } = station;
  const written = text.trim() !== '';
  /** What the box still shows is about to go: never written down for them. */
  const notTheirs = useRef(false);
  const shownFrom = useRef<TextPlace>(undefined);
  /** Where the text in this box is kept. */
  const at = () => shownFrom.current ?? place;

  const watchOwner = useEffectEvent(() => {
    const same = sameStation(owner.current, station);
    // Signed out for a while: the next one to sign in may be somebody else.
    if (same) {
      owner.current = {
        address,
        namespace: namespace ?? owner.current.namespace,
      };
      writer.current = person ?? writer.current;
      return;
    }
    // It stays where it is kept, for whoever wrote it.
    const before = owner.current;
    leaveText(writer.current, at());
    shownFrom.current = undefined;
    owner.current = station;
    writer.current = person;
    notTheirs.current = true;
    onOtherPerson(before);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: compared whenever the Station's address or authority changes.
  useEffect(() => watchOwner(), [address, namespace]);

  const write = useEffectEvent((leaving?: true) => {
    if (!person || isEmpty() || notTheirs.current) return;
    if (!sameStation(owner.current, station)) return;
    onRoom(keepText(person, at(), record(), leaving) !== 'full');
  });
  const drop = useEffectEvent(() => {
    dropText(person, at());
    shownFrom.current = undefined;
    onRoom(true);
  });
  /** Only a text this box has shown can be deleted in it. */
  const shown = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` names what else is in the record.
  useEffect(() => {
    if (written) write();
    else if (shown.current) drop();
    shown.current = written;
  }, [written, now, address, namespace, place]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every change of the text starts the pause anew.
  useEffect(() => {
    notTheirs.current = false;
    if (!written) return;
    const timer = setTimeout(() => write(), WRITE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [text, written]);
  // Brought back as it was: it answers for its text again.
  const back = useEffectEvent(({ persisted }: PageTransitionEvent) => {
    if (persisted && !textTaken(person, at())) write();
  });
  useEffect(() => {
    const leave = () => write(true);
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', back);
    };
  }, []);

  // A page can build its box twice while it loads: what this one took and
  // never showed is there for the next one.
  const release = useEffectEvent(() => {
    if (isEmpty()) leaveText(person, at());
  });
  useEffect(() => () => release(), []);

  const find = useEffectEvent(() => {
    if (!isEmpty() || before?.()) return;
    let here = true;
    const wanted = () => here && isEmpty();
    void takeText(person, place, wanted).then(async (kept) => {
      if (kept) return onFound(kept);
      if (!person || !alsoFrom || !wanted()) return;
      const other = await takeText(person, alsoFrom, wanted, true);
      if (!other) return;
      shownFrom.current = alsoFrom;
      onFound(other);
    });
    return () => {
      here = false;
    };
  });
  // Two boxes for one place, for a moment: the first one had it.
  const again = useEffectEvent((released: TextPlace) => {
    if ([place, alsoFrom].includes(released) && isEmpty()) find();
  });
  useEffect(() => onTextReleased((released) => again(released)), []);
  return {
    /** Whose text the box holds. */
    owner,
    find,
    /** Its chat has started. */
    drop,
    /** For a page that goes away: the last words, too. */
    write,
    /** The same, for a box whose text the next one takes from the storage. */
    leave: () => {
      write(true);
      leaveText(person, at());
    },
  };
}
