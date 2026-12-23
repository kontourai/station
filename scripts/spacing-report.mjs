/**
 * Sums up what scripts/spacing-measure.mjs measured.
 *
 *   node scripts/spacing-report.mjs <measurement dir> [--json=<file>]
 *
 * One line per cause: the same kind of finding at the same component, with the
 * number of screens and widths it appears on, so a shared component stands out
 * from a single screen.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { json: { type: 'string' } },
});
const root = positionals[0];
const audits = ['desktop', 'phone'].flatMap((size) => {
  const directory = join(root, size);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => file.endsWith('.json'))
    .map((file) => ({
      file: join(directory, file.replace(/json$/, 'png')),
      ...JSON.parse(readFileSync(join(directory, file), 'utf8')),
    }));
});
const causes = new Map();
const components = new Map();
for (const { screen, audit, file } of audits) {
  for (const finding of audit.findings) {
    const key = [finding.kind, finding.host ?? '', finding.at].join(' | ');
    let cause = causes.get(key);
    if (!cause)
      causes.set(
        key,
        (cause = {
          key,
          kind: finding.kind,
          at: finding.at,
          host: finding.host,
          screens: new Set(),
          widths: {},
          px: [],
          examples: [],
        }),
      );
    cause.screens.add(screen);
    cause.widths[audit.width] = (cause.widths[audit.width] ?? 0) + 1;
    cause.px.push(finding.px);
    if (cause.examples.length < 40)
      cause.examples.push({
        screen,
        width: audit.width,
        file,
        detail: finding.detail,
        text: finding.text,
        box: finding.box,
        a: finding.a,
        b: finding.b,
        px: finding.px,
      });
  }
  for (const { key, pad, box } of audit.components) {
    if (!components.has(key)) components.set(key, new Map());
    const at = components.get(key);
    const value = `${pad} @${audit.width}`;
    if (!at.has(value)) at.set(value, { screens: new Set(), file, box });
    at.get(value).screens.add(screen);
  }
}
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const ranked = [...causes.values()]
  .map((cause) => ({
    ...cause,
    screens: [...cause.screens],
    median: median(cause.px),
  }))
  .sort((a, b) => b.screens.length - a.screens.length || b.median - a.median);
console.log(
  `${audits.length} measurements, ${new Set(audits.map((a) => a.screen)).size} screens, ${ranked.length} causes`,
);
for (const cause of ranked)
  console.log(
    `${String(cause.screens.length).padStart(3)} scr ${String(cause.median).padStart(5)}px ${cause.kind.padEnd(14)} ${cause.at}${cause.host ? ` in ${cause.host}` : ''} | ${JSON.stringify(cause.widths)} | ${cause.examples[0].detail} | ${cause.examples[0].screen}@${cause.examples[0].width}`,
  );
if (values.json)
  writeFileSync(
    values.json,
    JSON.stringify({
      causes: ranked,
      components: [...components].map(([key, at]) => ({
        key,
        paddings: [...at].map(([value, x]) => ({
          value,
          screens: [...x.screens],
          file: x.file,
          box: x.box,
        })),
      })),
      pages: audits.map(({ screen, audit, file }) => ({
        screen,
        file,
        width: audit.width,
        gutter: audit.gutter,
        unused: audit.unused,
        cut: audit.cut,
        findings: audit.findings.length,
      })),
    }),
  );
