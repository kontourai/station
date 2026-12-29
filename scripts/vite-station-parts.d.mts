export const PAUSES_MS: number[];
export const LINK_MS: number;
export const STILL_MS: number;
interface StationParts {
  takeOut(link: HTMLLinkElement): string;
  piece(url: string): Promise<unknown>;
  module<T>(base: () => Promise<T>, pieces: string[]): Promise<T>;
}
export function stationParts(pauses: readonly number[]): StationParts;
export const stationPieces: StationParts;
