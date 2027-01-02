/** The names in `wanted` that `present` does not hold, each as often. */
export function missingFrom(
  wanted: readonly string[],
  present: readonly string[],
) {
  const left = [...present];
  return wanted.filter((name) => {
    const at = left.indexOf(name);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}
