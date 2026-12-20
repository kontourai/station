import {
  type KeyboardShortcut,
  orderShortcuts,
  type ShortcutWhen,
} from '../contexts/KeyboardShortcutsContext';

// Shortcut ids follow a "<group>.<action>" convention (e.g. `dock.toggle`,
// `app.settings`). The cheatsheet groups by that prefix, but the raw prefix
// ("app", "dock") makes for unfriendly section headers — this maps each known
// namespace to a human label. Unmapped ids fall back to "Other".
const CATEGORY_LABELS: Record<string, string> = {
  app: 'General',
  plugin: 'Plugins',
  'command-palette': 'General',
  nav: 'Navigation',
  dock: 'Chat & dock',
  chat: 'Chat & dock',
  theme: 'Appearance',
};

// Friendly display order; categories not listed here sort alphabetically after
// these, so unknown namespaces still render deterministically (not by Map order).
const CATEGORY_ORDER = [
  'General',
  'Navigation',
  'Chat & dock',
  'Appearance',
  'Plugins',
];

export function categoryLabel(id: string): string {
  const prefix = id.includes('.') ? id.slice(0, id.indexOf('.')) : id;
  return CATEGORY_LABELS[prefix] ?? CATEGORY_LABELS[id] ?? 'Other';
}

interface ShortcutGroup {
  label: string;
  items: KeyboardShortcut[];
}

// Groups shortcuts under friendly category labels in a stable order. Item order
// within a group is preserved (registration order), so the surface is
// deterministic regardless of registry iteration order.
export function groupShortcuts(shortcuts: KeyboardShortcut[]): ShortcutGroup[] {
  const byLabel = new Map<string, KeyboardShortcut[]>();
  for (const shortcut of shortcuts) {
    const label = categoryLabel(shortcut.id);
    const items = byLabel.get(label) ?? [];
    items.push(shortcut);
    byLabel.set(label, items);
  }

  return Array.from(byLabel.entries())
    .sort(([a], [b]) => {
      const ia = CATEGORY_ORDER.indexOf(a);
      const ib = CATEGORY_ORDER.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    })
    .map(([label, items]) => ({ label, items }));
}

function areDirectComplements(left?: ShortcutWhen, right?: ShortcutWhen) {
  return (
    (typeof left === 'string' &&
      !!right &&
      typeof right === 'object' &&
      'not' in right &&
      right.not === left) ||
    (typeof right === 'string' &&
      !!left &&
      typeof left === 'object' &&
      'not' in left &&
      left.not === right)
  );
}

/**
 * Enabled shortcuts sharing a chord, including lower-priority entries whose
 * suppression should remain explainable (archive#2576).
 */
interface ShortcutConflict {
  chord: string;
  shortcuts: KeyboardShortcut[];
  /** True when priorities tie, so which one fires is registration order. */
  ambiguous: boolean;
}

export function findShortcutConflicts(
  shortcuts: Iterable<KeyboardShortcut>,
): ShortcutConflict[] {
  const byChord = new Map<string, KeyboardShortcut[]>();
  for (const shortcut of shortcuts) {
    if (shortcut.disabled || !shortcut.key) continue;
    const chord = [
      ...[...shortcut.modifiers].sort(),
      shortcut.key.toLowerCase(),
    ].join('+');
    const bucket = byChord.get(chord);
    if (bucket) bucket.push(shortcut);
    else byChord.set(chord, [shortcut]);
  }
  const conflicts: ShortcutConflict[] = [];
  for (const [chord, bucket] of byChord) {
    if (bucket.length < 2) continue;
    const top = Math.max(...bucket.map((s) => s.priority ?? 0));
    const topShortcuts = bucket.filter((s) => (s.priority ?? 0) === top);
    const ambiguous =
      topShortcuts.length > 1 &&
      !(
        topShortcuts.length === 2 &&
        areDirectComplements(topShortcuts[0].when, topShortcuts[1].when)
      );
    conflicts.push({ chord, shortcuts: orderShortcuts(bucket), ambiguous });
  }
  return conflicts.sort((a, b) => a.chord.localeCompare(b.chord));
}
