// This is the only repository module loaded with the issue token. The name
// table comes from main before the matrix starts. Test results can reference
// its public entries by number, never supply a name, title, error or log.
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;

function describe(problem, names) {
  if (!Array.isArray(problem)) return;
  const [kind, index, value] = problem;
  if (problem.length === 1) {
    if (kind === 'inventory') return 'Invalid spec inventory';
    if (kind === 'run') return 'One or more groups did not succeed';
    if (kind === 'selection') return 'Invalid public selection';
  }
  if (!count(index)) return;
  if (problem.length === 2 && index < 5) {
    if (kind === 'invalid') return `Missing or invalid group ${index + 1}`;
    if (kind === 'unsuccessful') return `Unsuccessful group ${index + 1}`;
  }
  const path = names[index];
  if (!path) return;
  if (problem.length === 2 && kind === 'missing') return `Missing — ${path}`;
  if (problem.length !== 3 || !count(value) || !value) return;
  if (kind === 'failed') return `NEW failure — ${path} × ${value}`;
  if (kind === 'blocked') return `Blocked — ${path} × ${value}`;
  if (kind === 'unfinished') return `Unfinished — ${path} × ${value}`;
  if (kind === 'known' && value <= 10)
    return `Known failure — ${path} (2026-12-27, case ${value})`;
}

export function render({ SOURCE, NAMES, RESULT, OUTCOME, GITHUB_RUN_ATTEMPT }) {
  const invalid = {
    green: false,
    body: 'Red · Missing or invalid browser results',
  };
  try {
    if (
      !/^[a-f0-9]{40}$/.test(SOURCE) ||
      !/^[1-9]\d*$/.test(GITHUB_RUN_ATTEMPT) ||
      NAMES.length > 60_000 ||
      RESULT.length > 60_000
    )
      return invalid;
    const names = JSON.parse(NAMES);
    const data = JSON.parse(RESULT);
    const { sha, attempt, passed, excluded, problems } = data;
    if (
      !Array.isArray(names) ||
      !names.length ||
      !names.every(
        (path) =>
          path === null ||
          (typeof path === 'string' &&
            /^tests\/[\w-]{1,180}\.spec\.ts$/.test(path)),
      ) ||
      Object.keys(data).length !== 5 ||
      sha !== SOURCE ||
      attempt !== GITHUB_RUN_ATTEMPT ||
      !count(passed) ||
      !count(excluded) ||
      passed + excluded > names.length ||
      !Array.isArray(problems) ||
      problems.length > 4 * names.length + 20
    )
      return invalid;
    const lines = problems.map((problem) => describe(problem, names));
    if (lines.some((line) => !line)) return invalid;
    const green =
      OUTCOME === 'success' &&
      !lines.length &&
      passed > 0 &&
      passed + excluded === names.length &&
      names.filter(Boolean).length === passed;
    const body = [
      `${green ? 'Green' : 'Red'} · ${sha} · ${names.length} specs · ${passed} passed · ${excluded} files run elsewhere`,
      ...lines,
    ].join('\n');
    return body.length <= 60_000 ? { green, body } : invalid;
  } catch {
    return invalid;
  }
}

// Match our own run across attempts and update its entry instead of posting duplicates.
/** @param {Record<string, string | undefined>} env */
export async function record(github, context, core, env = process.env) {
  const { ISSUE: issue } = env;
  const result = render(env);
  const link = `https://github.com/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  const body = `${link}\n\n${result.body.replaceAll('\n', '  \n')}`;
  await core.summary.addRaw(body).write();
  if (!result.green)
    core.setFailed(
      'Incomplete or failed browser journeys. See the run summary.',
    );
  if (!/^[1-9]\d*$/.test(issue))
    throw Error('Set BROWSER_HEALTH_ISSUE to the browser history issue');
  const target = { ...context.repo, issue_number: Number(issue) };
  const api = github.rest.issues;
  const { data } = await api.get(target);
  if (data.pull_request || data.title !== 'Browser journeys: nightly runs')
    throw Error('Wrong browser history issue');
  for await (const page of github.paginate.iterator(api.listComments, {
    ...target,
    per_page: 100,
  })) {
    const prior = page.data.find(
      (c) =>
        c.user?.login === 'github-actions[bot]' &&
        c.body?.startsWith(`${link}\n`),
    );
    if (prior) {
      if (prior.body !== body)
        await api.updateComment({
          ...context.repo,
          comment_id: prior.id,
          body,
        });
      return;
    }
  }
  await api.createComment({ ...target, body });
}
