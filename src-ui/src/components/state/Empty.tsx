// The empty-state primitive is the shared @kontourai/ui primitive; this wraps
// it once so every migrated view imports from one discoverable, Station-owned
// path (mirrors the existing `../Skeleton` re-export pattern) and can ask for
// the family's one extra form, `mark="glyph"`.
//
// The stylesheet is Station's drawing of it: a row in a list, centred only for
// an empty pane, never a dashed frame (visual system section 3).
import {
  Empty as KitEmpty,
  type EmptyProps as KitEmptyProps,
} from '@kontourai/ui/react';
import './state-family.css';

export interface EmptyProps extends KitEmptyProps {
  /**
   * `"glyph"` is for a narrow list (the sidebar): no badge box, a bare mark in
   * the row's leading slot and the label in body type. An empty row in such a
   * list passes no `icon`, so it reads as one more muted line.
   */
  mark?: 'badge' | 'glyph';
}

export function Empty({ mark, className, ...props }: EmptyProps) {
  const classes = [className, mark === 'glyph' ? 'empty--glyph' : undefined]
    .filter(Boolean)
    .join(' ');
  return <KitEmpty {...props} className={classes || undefined} />;
}
