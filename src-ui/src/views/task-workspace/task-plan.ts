export function taskPlan(source: string) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(newline);
  const locateSection = (heading: RegExp) => {
    const start = lines.findIndex((line) => heading.test(line));
    if (start < 0) return undefined;
    const end = lines.findIndex(
      (line, index) => index > start && /^#{1,6}\s/.test(line),
    );
    return {
      start: start + 1,
      lines: lines.slice(start + 1, end < 0 ? undefined : end),
    };
  };
  const goalSection = locateSection(/^#{1,6}\s+Goal\s*#*\s*$/i);
  const doneSection =
    locateSection(/^#{1,6}\s+Done when\s*#*\s*$/i) ??
    locateSection(/^#{1,6}\s+Checklist\s*#*\s*$/i);
  const firstHeading = lines.findIndex((line) => /^#{1,6}\s/.test(line));
  const prose = lines
    .slice(0, firstHeading < 0 ? undefined : firstHeading)
    .join('\n')
    .trim();
  const goal = (goalSection?.lines.join('\n').trim() ?? prose).split(
    /\n\s*\n/,
  )[0];
  const checklist =
    doneSection?.lines.flatMap((line, index) => {
      const match = /^(\s*(?:[-*+]|\d+\.)\s+)(?:\[([ xX])\]\s+)?(.+)$/.exec(
        line,
      );
      return match
        ? [
            {
              index: doneSection.start + index,
              prefix: match[1] ?? '',
              done:
                match[2] === undefined ? null : match[2].toLowerCase() === 'x',
              text: match[3],
            },
          ]
        : [];
    }) ?? [];

  function section(name: 'Decisions' | 'Blockers') {
    const heading =
      name === 'Decisions'
        ? /^#{1,6}\s+Decisions\s*#*\s*$/i
        : /^#{1,6}\s+Blockers\s*#*\s*$/i;
    return locateSection(heading)?.lines.join('\n').trim();
  }
  return { goal, checklist, doneSection, lines, newline, section };
}
