/**
 * Whether a person can read what Station said, as opposed to an error a program
 * wrote: a system code, a path, an address, code, or several lines.
 */
export function isPlainReason(said: string): boolean {
  return (
    said.length > 0 &&
    !/[\n{}<>`\\]|\bE[A-Z]{4,}\b|\b\w*(?:Error|Exception):|:\/\/|(?:^|[\s"'(])~?\/\w|\b[a-z]+(?:_[a-z]+)+\b|\b[A-Z]:\\/.test(
      said,
    )
  );
}
