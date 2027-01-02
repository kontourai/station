/**
 * Station itself, for the owner: work Station starts of its own accord that is
 * nobody's chat, such as trying out a connection the owner just set up. The
 * rule for other people's runs (`coding-engine-for-others.ts`) knows this value
 * by name; a run that names nobody at all is refused there.
 *
 * Only Station's own code can make one: a request's body can't carry an
 * instance of this class. It is never a stand-in for a person who is on record,
 * or should be. Work for a chat, a schedule, a rule or a webhook names the
 * owner of that instead, and when nobody is on record, nothing starts.
 */
export class StationItself {
  /** Nothing else has this shape, for the type checker either. */
  readonly #made = true;

  private constructor(readonly what: StationsOwnStart) {}

  static forOwner(what: StationsOwnStart): StationItself {
    return new StationItself(what);
  }

  static is(value: unknown): value is StationItself {
    return typeof value === 'object' && value !== null && #made in value;
  }
}

/** All there is of it. Add one only for work that belongs to nobody's record. */
export type StationsOwnStart = 'connection-test';
