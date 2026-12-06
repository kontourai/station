/**
 * Names in a sentence, with no serial comma: "", "A", "A and B", "A, B and C".
 * The one helper for every list of names the UI joins (engines, providers).
 */
export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
