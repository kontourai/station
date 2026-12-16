/** Format the same six digits for display and digit-by-digit reading. */
export function formatMatchNumber(value: string): {
  visual: string;
  spoken: string;
} {
  const first = value.slice(0, 3);
  const last = value.slice(3);
  return {
    visual: `${first} ${last}`,
    spoken: `${[...first].join(' ')}, ${[...last].join(' ')}`,
  };
}

export function pendingMatchNumberDescription(value: string): string {
  return `Waiting for approval. Your number is ${formatMatchNumber(value).spoken}.`;
}
