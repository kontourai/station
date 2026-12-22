/**
 * The one reviewed switch between Blacksmith's runners and GitHub's.
 *
 * A job names both images and the repository variable STATION_CI_RUNNERS picks:
 * unset (or anything but `github`) uses Blacksmith, `github` restores the
 * original image. Switching back needs no commit; see
 * docs/guides/private-runner-partition.md.
 *
 * Policy reads workflows through `resolveReviewedRunners`, which turns each
 * exact reviewed switch back into its GitHub image. Every existing pin
 * therefore still describes the GitHub setup, and an unlisted Blacksmith image
 * or a reworded switch stays unresolved, which the gate refuses.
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

/** GitHub image to the Blacksmith image reviewed as its replacement. */
export const REVIEWED_RUNNER_PAIRS = Object.freeze({
  'ubuntu-latest': 'blacksmith-4vcpu-ubuntu-2604',
  'ubuntu-24.04': 'blacksmith-4vcpu-ubuntu-2404',
  'ubuntu-22.04': 'blacksmith-4vcpu-ubuntu-2404',
  'windows-latest': 'blacksmith-4vcpu-windows-2025',
  'macos-latest': 'blacksmith-6vcpu-macos-26',
  'macos-26': 'blacksmith-6vcpu-macos-26',
  'macos-15': 'blacksmith-6vcpu-macos-15',
});

export function runnerSwitch(githubImage) {
  return `\${{ vars.STATION_CI_RUNNERS == 'github' && '${githubImage}' || '${REVIEWED_RUNNER_PAIRS[githubImage]}' }}`;
}

/** Workflow source as it runs with STATION_CI_RUNNERS set to `github`. */
export function resolveReviewedRunners(source) {
  let resolved = source;
  for (const image of Object.keys(REVIEWED_RUNNER_PAIRS))
    resolved = resolved.replaceAll(runnerSwitch(image), image);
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
      // GitHub certifies a Blacksmith runner as self-hosted. npm refuses to
      // publish from one, and Station's verifiers pass
      // --deny-self-hosted-runners.
      if (
        /blacksmith/i.test(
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
