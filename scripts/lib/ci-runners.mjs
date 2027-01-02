/**
 * The one reviewed switch between GitHub's runners and the paid providers.
 *
 * The repository variable STATION_CI_RUNNERS picks who runs a job:
 * - unset or `github`: GitHub, which is free for this public repository;
 * - `depot` or `blacksmith`: that provider runs every switched job;
 * - `depot-queue` or `blacksmith-queue`: that provider runs merge-queue jobs
 *   and GitHub runs the rest.
 * Changing it needs no commit; see docs/guides/private-runner-partition.md.
 *
 * Policy reads workflows through `resolveReviewedRunners`, which turns each
 * exact reviewed switch back into its GitHub image. Every existing pin
 * therefore still describes the GitHub setup, and an unlisted image or a
 * reworded switch stays unresolved, which the gate refuses.
 */
const GITHUB_CHECKOUT =
  'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';

/**
 * Blacksmith's checkout keeps a git mirror on a disk every Linux job in the
 * repository shares. Off Blacksmith it behaves as actions/checkout, so it
 * needs no switch of its own.
 */
export const BLACKSMITH_CHECKOUT_ACTION =
  'useblacksmith/checkout@75c49b6ed30ce59336e9252425796cfcfac155f8';

/** Each GitHub image and the provider images reviewed as its replacement. */
export const REVIEWED_RUNNERS = Object.freeze({
  'ubuntu-latest': {
    depot: 'depot-ubuntu-24.04-4',
    blacksmith: 'blacksmith-4vcpu-ubuntu-2604',
  },
  'ubuntu-24.04': {
    depot: 'depot-ubuntu-24.04-4',
    blacksmith: 'blacksmith-4vcpu-ubuntu-2404',
  },
  'ubuntu-22.04': {
    depot: 'depot-ubuntu-22.04-4',
    blacksmith: 'blacksmith-4vcpu-ubuntu-2404',
  },
  'windows-latest': {
    depot: 'depot-windows-2025-4',
    blacksmith: 'blacksmith-4vcpu-windows-2025',
  },
  'macos-latest': {
    depot: 'depot-macos-26',
    blacksmith: 'blacksmith-6vcpu-macos-26',
  },
  'macos-26': {
    depot: 'depot-macos-26',
    blacksmith: 'blacksmith-6vcpu-macos-26',
  },
  'macos-15': {
    depot: 'depot-macos-15',
    blacksmith: 'blacksmith-6vcpu-macos-15',
  },
});

/** Two cores for short Linux jobs that mostly wait on git or GitHub. */
const light = ({ depot, blacksmith }) => ({
  depot: depot.replace(/-4$/, ''),
  blacksmith: blacksmith.replace('-4vcpu-', '-2vcpu-'),
});

const usesProvider = (name, scope) =>
  ({
    all: `(vars.STATION_CI_RUNNERS == '${name}' || vars.STATION_CI_RUNNERS == '${name}-queue' && github.event_name == 'merge_group')`,
    beforeLanding: `(vars.STATION_CI_RUNNERS == '${name}' && github.event_name != 'push' || vars.STATION_CI_RUNNERS == '${name}-queue' && github.event_name == 'merge_group')`,
    mergeQueue: `(vars.STATION_CI_RUNNERS == '${name}' || vars.STATION_CI_RUNNERS == '${name}-queue') && github.event_name == 'merge_group'`,
  })[scope];

/**
 * `scope` says where a provider may run the job; elsewhere it stays on GitHub.
 * `mergeQueue` is for Windows, which a provider bills as four minutes each, and
 * `beforeLanding` for the iOS build, a Mac job nobody waits for after landing.
 */
export function runnerSwitch(
  githubImage,
  { small = false, scope = 'all' } = {},
) {
  const reviewed = REVIEWED_RUNNERS[githubImage];
  const { depot, blacksmith } = small ? light(reviewed) : reviewed;
  return `\${{ ${usesProvider('depot', scope)} && '${depot}' || ${usesProvider('blacksmith', scope)} && '${blacksmith}' || '${githubImage}' }}`;
}

/**
 * The shared pull request slots in ci.yml are sized for GitHub's pool of
 * twenty runners. A provider has no such pool, so there each run gets its own
 * group and waits for no other pull request. The release-bot slot comes first
 * and stays, because that pull request is pushed again on every landing.
 */
const paidPullRequestSlot = (group) =>
  `(vars.STATION_CI_RUNNERS == 'depot' || vars.STATION_CI_RUNNERS == 'blacksmith') && github.event_name == 'pull_request_target' && ${group} ||`;
export const PAID_PULL_REQUEST_SLOTS = Object.freeze({
  'fast-checks-statics': paidPullRequestSlot(
    "format('ci-pr-paid-statics-{0}', github.run_id)",
  ),
  'fast-checks-journeys': paidPullRequestSlot(
    "format('ci-pr-paid-journeys-{0}', github.run_id)",
  ),
  'fast-checks-shard': paidPullRequestSlot(
    "format('ci-pr-paid-shard-{0}-{1}', github.run_id, matrix.shard)",
  ),
});

/** Workflow source as it runs with STATION_CI_RUNNERS set to `github`. */
export function resolveReviewedRunners(source) {
  let resolved = source;
  for (const slot of Object.values(PAID_PULL_REQUEST_SLOTS))
    resolved = resolved.replace(
      new RegExp(`${slot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`),
      '',
    );
  for (const image of Object.keys(REVIEWED_RUNNERS)) {
    for (const scope of ['all', 'beforeLanding', 'mergeQueue'])
      resolved = resolved.replaceAll(runnerSwitch(image, { scope }), image);
    if (image.startsWith('ubuntu-'))
      resolved = resolved.replaceAll(
        runnerSwitch(image, { small: true }),
        image,
      );
  }
  return resolved.replaceAll(
    new RegExp(`${BLACKSMITH_CHECKOUT_ACTION}( # v[0-9.]+)?(?=\\s|$)`, 'g'),
    (_match, comment) =>
      comment ? GITHUB_CHECKOUT : GITHUB_CHECKOUT.split(' ')[0],
  );
}

/** Workflows that decide, build, sign or publish what users install. */
const RELEASE_WORKFLOW =
  /\/(nightly|nightly-native-(cohort|stage)|nightly-fleet-staging|portable-nightly-publish|portable-server-archives|node-pty-prebuilds|publish-(packages|release)|release|release-advisory|internal-testflight|testflight-delivery|macos-store-delivery|native-store-preflight)\.yml$/;

function holdsCredentials(job, workflowPermissions) {
  const permissions = job.permissions ?? workflowPermissions ?? {};
  return (
    job.environment !== undefined ||
    permissions === 'write-all' ||
    Object.values(permissions).includes('write') ||
    /secrets\.(?!GITHUB_TOKEN\b)\w/.test(JSON.stringify(job))
  );
}

/**
 * Rules for the workflows as written, before the switch is resolved.
 * @param {{file: string, document: any}[]} workflows
 */
export function blacksmithPolicyFindings(workflows) {
  const findings = [];
  for (const { file, document } of workflows)
    for (const [jobId, job] of Object.entries(document?.jobs ?? {})) {
      const find = (message) => findings.push({ file, jobId, message });
      const steps = job?.steps ?? [];
      const uses = steps.map((step) => String(step?.uses ?? ''));
      const blacksmith = uses.filter((use) => /^useblacksmith\//i.test(use));
      if (blacksmith.some((use) => use !== BLACKSMITH_CHECKOUT_ACTION))
        find(
          `only the commit-pinned ${BLACKSMITH_CHECKOUT_ACTION} is a reviewed Blacksmith action`,
        );
      // Unless branch protection for sticky disks is on in Blacksmith's
      // dashboard, a job that runs pull-request code can write the shared
      // mirror. So nothing that can write, release or run a fork reads it.
      if (
        blacksmith.length > 0 &&
        (jobId === 'fork-smoke' ||
          RELEASE_WORKFLOW.test(file) ||
          holdsCredentials(job, document.permissions))
      )
        find(
          "jobs that release, hold credentials or run fork code must use actions/checkout, not Blacksmith's shared git mirror",
        );
      // GitHub certifies a provider's runner as self-hosted. npm refuses to
      // publish from one, and Station's verifiers pass
      // --deny-self-hosted-runners.
      if (
        /blacksmith|depot/i.test(
          JSON.stringify([job?.['runs-on'], job?.strategy ?? null]),
        ) &&
        steps.some(
          (step) =>
            /^(actions\/attest|changesets\/action@)/.test(
              String(step?.uses ?? ''),
            ) || /^\s*npm publish\b/m.test(String(step?.run ?? '')),
        )
      )
        find(
          'jobs that publish to npm or attest an artifact must run on a GitHub-hosted runner',
        );
    }
  return findings;
}
