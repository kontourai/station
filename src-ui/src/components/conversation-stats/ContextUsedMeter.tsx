/**
 * How full a chat's context is, as a bar. The ring's popover and Details ›
 * Usage draw this one meter, so the two read the same.
 */
export function ContextUsedMeter({ percentage }: { percentage: number }) {
  return (
    <meter
      min={0}
      max={100}
      value={Math.min(100, percentage)}
      aria-label="Context used"
    />
  );
}
