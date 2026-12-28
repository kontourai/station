/** GitHub's own tool (`gh`), which Station can fetch for itself. */

export type GitHubToolFailure =
  /** GitHub's download couldn't be reached, or stopped. */
  | 'unreachable'
  /** What arrived isn't what GitHub published. */
  | 'not-as-published'
  /** It couldn't be written on the Station's computer. */
  | 'not-saved';

export interface GitHubToolView {
  /** Whose copy Station finds and starts; absent when there is none. */
  found?: 'person' | 'station';
  /** What Station would fetch. */
  version: string;
  /** Its download, in bytes; absent when there is none for this computer. */
  bytes?: number;
  /** The number of the Station's one installation; a change sends it back. */
  number: string;
  /** While it is fetched: how much has arrived. */
  received?: number;
  /** It is being stopped. */
  ending?: true;
  /** What else is being installed now. */
  other?: string;
  /** Why the last try ended, when it wasn't stopped. */
  failure?: GitHubToolFailure;
}
