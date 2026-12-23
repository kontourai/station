/**
 * Every declaration in a stylesheet as `{ property, value }`. Comments and
 * quoted strings are blanked first so neither a commented-out rule nor a
 * `url("#id")` reads as a value. A selector never counts: it ends at `{`,
 * and only text ending at `;` or `}` is a declaration.
 */
export function cssDeclarations(
  source,
  { positions = false, rules = false } = {},
) {
  const blank = (text) => text.replace(/[^\r\n]/g, ' ');
  const css = source
    .replace(/\/\*[\s\S]*?\*\//g, positions ? blank : ' ')
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (quoted) =>
      positions
        ? blank(quoted)
        : rules && /^["'](?:smcp|c2sc)["']$/.test(quoted)
          ? quoted
          : '""',
    );
  const declarations = [];
  const stack = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const char = css[i];
    if (char !== '{' && char !== '}' && char !== ';') continue;
    const raw = css.slice(start, i);
    const segment = raw.trim();
    const offset = start + raw.length - raw.trimStart().length;
    start = i + 1;
    if (char === '{') {
      if (rules)
        stack.push({
          selector: segment,
          declarations: [],
          parent: stack.at(-1),
        });
      continue;
    }
    const rule = rules ? stack.at(-1) : undefined;
    if (rules && char === '}') stack.pop();
    if (!segment || segment.startsWith('@')) continue;
    const colon = segment.indexOf(':');
    if (colon <= 0) continue;
    const declaration = {
      property: segment.slice(0, colon).trim().toLowerCase(),
      value: segment.slice(colon + 1).trim(),
      ...(positions && {
        offset,
        end: i - (raw.length - raw.trimEnd().length),
      }),
      ...(rules && { rule }),
    };
    declarations.push(declaration);
    if (rule)
      rule.declarations.push({
        property: declaration.property,
        value: declaration.value,
      });
  }
  return declarations;
}
