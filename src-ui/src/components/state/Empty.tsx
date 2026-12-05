// The empty-state primitive is the shared @kontourai/ui primitive; re-export
// it so every migrated view imports from one discoverable, Station-owned
// path (mirrors the existing `../Skeleton` re-export pattern).
//
// The stylesheet is Station's drawing of it: a row in a list, centred only for
// an empty pane, never a dashed frame (visual system section 3).
import './state-family.css';

export { Empty, type EmptyProps } from '@kontourai/ui/react';
