/** A Station that keeps trying is written down again only this often. */
export const STATION_REFUSAL_RECORD_EVERY_MS = 10 * 60_000;
/** Different addresses written down for one Station in that time. */
const MAX_ADDRESSES = 50;
const MORE_ADDRESSES = 'more addresses than are written down here';

interface StationRefusal {
  deviceId: string;
  /** Its pattern: no id, name or query. */
  address: string;
  /** What was refused at an address that is open otherwise. */
  what?: string;
}

/**
 * What other Stations tried and may not do, for the security record. It
 * alerts nobody.
 */
export class StationRefusals {
  /** When each line was last written down, by connection. */
  readonly #written = new Map<string, Map<string, number>>();

  constructor(
    private readonly write: (attempt: {
      deviceId: string;
      address: string;
    }) => void,
    private readonly now: () => number = Date.now,
  ) {}

  add({ deviceId, address, what }: StationRefusal): void {
    const at = this.now();
    const lines = this.#written.get(deviceId) ?? new Map<string, number>();
    this.#written.set(deviceId, lines);
    for (const [line, last] of lines)
      if (at - last >= STATION_REFUSAL_RECORD_EVERY_MS) lines.delete(line);
    // Refusals further in are few and fixed, and say the most: a Station that
    // tries every address first must not keep them out of the record.
    const line =
      what !== undefined
        ? `${address} (${what})`
        : lines.has(address) || lines.size < MAX_ADDRESSES
          ? address
          : MORE_ADDRESSES;
    if (lines.has(line)) return;
    lines.set(line, at);
    this.write({ deviceId, address: line });
  }
}
