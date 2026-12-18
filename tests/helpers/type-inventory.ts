/**
 * The type a page actually draws: every visible run of text with its computed
 * family, size, weight and line height, and the role it plays.
 *
 * `collectTypeSamples` runs in the page (pass it to `page.evaluate`); the rest
 * runs in Node. A role is read from the element, never from the token its
 * stylesheet names, so two owners that give one role two sizes show up as two
 * rows however each got there.
 */

export interface TypeSample {
  /** `text`, a field's `value` or its `placeholder`. */
  kind: 'text' | 'value' | 'placeholder';
  text: string;
  /** The element and its ancestors, nearest first: `tag.class.class`. */
  path: string[];
  /** The first family of the computed stack. */
  family: string;
  /** The first family of the stack that is a loaded web font, if any. */
  drawn: string | null;
  size: number;
  weight: number;
  /** In px; `null` for `normal`. */
  lineHeight: number | null;
  uppercase: boolean;
}

/** In-page: every visible text run under `root`, with its computed type. */
export function collectTypeSamples(rootSelector: string | null): TypeSample[] {
  const root =
    (rootSelector && document.querySelector(rootSelector)) || document.body;
  const loaded = new Set(
    [...document.fonts]
      .filter((face) => face.status === 'loaded')
      .map((face) => face.family.replace(/^["']|["']$/g, '')),
  );
  const families = (stack: string) =>
    stack.split(',').map((name) => name.trim().replace(/^["']|["']$/g, ''));
  const path = (element: Element) => {
    const parts: string[] = [];
    for (
      let current: Element | null = element;
      current && current !== document.body && parts.length < 7;
      current = current.parentElement
    ) {
      const classes = [...current.classList].slice(0, 4).join('.');
      const role = current.getAttribute('role');
      parts.push(
        current.tagName.toLowerCase() +
          (classes ? `.${classes}` : '') +
          (role ? `[role=${role}]` : ''),
      );
    }
    return parts;
  };
  const drawn = (element: Element) => {
    // Clipped to a point (a screen-reader label) or not rendered at all.
    if (
      !element.checkVisibility({ checkOpacity: true, visibilityProperty: true })
    )
      return false;
    for (
      let current: Element | null = element;
      current && current !== document.body;
      current = current.parentElement
    ) {
      const box = current.getBoundingClientRect();
      const style = getComputedStyle(current);
      if (
        style.overflow !== 'visible' &&
        (box.width <= 1 || box.height <= 1) &&
        style.display !== 'inline'
      )
        return false;
    }
    return true;
  };
  const sample = (
    element: Element,
    kind: TypeSample['kind'],
    text: string,
    pseudo?: string,
  ): TypeSample => {
    const style = getComputedStyle(element, pseudo);
    const stack = families(style.fontFamily);
    const line = Number.parseFloat(style.lineHeight);
    return {
      kind,
      text: text.replace(/\s+/g, ' ').trim().slice(0, 60),
      path: path(element),
      family: stack[0] ?? '',
      drawn: stack.find((name) => loaded.has(name)) ?? null,
      size: Math.round(Number.parseFloat(style.fontSize) * 100) / 100,
      weight: Number(style.fontWeight),
      lineHeight: Number.isNaN(line) ? null : Math.round(line * 100) / 100,
      uppercase: style.textTransform === 'uppercase',
    };
  };
  const samples: TypeSample[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    const text = node.textContent ?? '';
    if (!element || !text.trim()) continue;
    if (element.closest('script, style, noscript, svg, option, textarea'))
      continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (range.getClientRects().length === 0 || !drawn(element)) continue;
    samples.push(sample(element, 'text', text));
  }
  for (const field of root.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(
    'textarea, select, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=hidden], [type=color])',
  )) {
    if (!drawn(field)) continue;
    const value =
      field instanceof HTMLSelectElement
        ? (field.selectedOptions[0]?.textContent ?? '')
        : field.value;
    if (value.trim()) samples.push(sample(field, 'value', value));
    const placeholder = field.getAttribute('placeholder');
    if (placeholder)
      samples.push(sample(field, 'placeholder', placeholder, '::placeholder'));
  }
  return samples;
}

/** The roles a text run can play. Order is the report's order. */
export const TYPE_ROLES = [
  'hero',
  'page title',
  'bar title',
  'dialog title',
  'section title',
  'home section title',
  'row title',
  'row meta',
  'body/prose',
  'field text',
  'placeholder',
  'button label',
  'choice label',
  'chip/badge',
  'caption/hint',
  'monospace/code',
  'tab label',
  'menu row',
  'tool row',
  'toast',
  'glyph',
  'other',
] as const;
export type TypeRole = (typeof TYPE_ROLES)[number];

/**
 * One rule: `self` is tested on the sample's own element (`tag.class[role=…]`),
 * `within` on the element and its ancestors joined with ` < `, nearest first.
 */
export interface RoleRule {
  role: TypeRole;
  kind?: TypeSample['kind'];
  text?: RegExp;
  self?: RegExp;
  within?: RegExp;
}

/** The first rule every part of which matches; `other` when none does. */
export function roleOf(
  sample: TypeSample,
  rules: readonly RoleRule[],
): TypeRole {
  const within = sample.path.join(' < ');
  const rule = rules.find(
    (candidate) =>
      (!candidate.kind || candidate.kind === sample.kind) &&
      (!candidate.text || candidate.text.test(sample.text)) &&
      (!candidate.self || candidate.self.test(sample.path[0] ?? '')) &&
      (!candidate.within || candidate.within.test(within)),
  );
  return rule?.role ?? 'other';
}

/** `13/19.5 400 DM Sans`: one type combination as a short key. */
export function typeKey(sample: TypeSample) {
  const line = sample.lineHeight === null ? 'normal' : sample.lineHeight;
  return `${sample.size}/${line} ${sample.weight} ${sample.drawn ?? sample.family}`;
}

export type RoleSample = TypeSample & { role: TypeRole; screen: string };

/** Distinct type combinations per group, each with its count and an example. */
export function typeTable(
  samples: readonly RoleSample[],
  group: (sample: RoleSample) => string,
) {
  const table = new Map<
    string,
    Map<string, { count: number; example: string; where: string }>
  >();
  for (const sample of samples) {
    const row = table.get(group(sample)) ?? new Map();
    table.set(group(sample), row);
    const cell = row.get(typeKey(sample)) ?? {
      count: 0,
      example: sample.text,
      where: sample.path[0] ?? '',
    };
    cell.count += 1;
    row.set(typeKey(sample), cell);
  }
  return table;
}

/** A markdown table of `typeTable`, groups in `order` and then as found. */
export function typeMarkdown(
  table: ReturnType<typeof typeTable>,
  heading: string,
  order: readonly string[] = [],
) {
  const groups = [
    ...order.filter((name) => table.has(name)),
    ...[...table.keys()].filter((name) => !order.includes(name)),
  ];
  const lines = [
    `| ${heading} | size/line weight family | count | example |`,
    '| --- | --- | --- | --- |',
  ];
  for (const name of groups)
    for (const [key, cell] of [...table.get(name)!].sort(
      (a, b) => Number.parseFloat(b[0]) - Number.parseFloat(a[0]),
    ))
      lines.push(
        `| ${name} | ${key} | ${cell.count} | ${cell.example.replaceAll('|', '/')} (\`${cell.where}\`) |`,
      );
  return lines.join('\n');
}
