export function taskPlan(source: string) {
  const lines = source.split('\n');
  const section = (name: string) => {
    const start = lines.findIndex((line) =>
      new RegExp(`^#{1,6}\\s+${name}\\s*#*\\s*$`, 'i').test(line),
    );
    if (start < 0) return undefined;
    const following = lines.slice(start + 1);
    const end = following.findIndex((line) => /^#{1,6}\s/.test(line));
    return following
      .slice(0, end < 0 ? undefined : end)
      .join('\n')
      .trim();
  };
  const goalSection = section('Goal');
  const doneSection = section('Done when') ?? section('Checklist');
  const firstHeading = lines.findIndex((line) => /^#{1,6}\s/.test(line));
  const prose = lines
    .slice(0, firstHeading < 0 ? undefined : firstHeading)
    .join('\n')
    .trim();
  const goal = (goalSection ?? prose).split(/\n\s*\n/)[0];
  const checklist = (doneSection ?? '').split('\n').flatMap((line) => {
    const match = /^\s*(?:[-*+]|\d+\.)\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    return match
      ? [
          {
            done:
              match[1] === undefined ? null : match[1].toLowerCase() === 'x',
            text: match[2],
          },
        ]
      : [];
  });
  return { goal, section, checklist, doneSection };
}
