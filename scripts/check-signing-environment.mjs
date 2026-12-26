#!/usr/bin/env node
/**
 * Refuses a release unless the environment that holds the Stable updater key
 * is protected: a required reviewer nobody can bypass, and `v*` tags only.
 *
 * GitHub creates an environment, with no protection, the first time a workflow
 * names one that does not exist. Without this check, that would look the same
 * as a protected one.
 */
import { invokedDirectly } from './lib/module-entry.mjs';

export const SIGNING_ENVIRONMENT = 'desktop-stable-signing';

function fail(message) {
  throw new Error(
    `The ${SIGNING_ENVIRONMENT} environment is not protected: ${message}`,
  );
}

/** Both arguments are GitHub's own answers for the environment. */
export function assertProtectedSigningEnvironment(environment, policies) {
  if (environment?.name !== SIGNING_ENVIRONMENT) fail('it does not exist');
  const reviewers = (environment.protection_rules ?? [])
    .filter((rule) => rule?.type === 'required_reviewers')
    .flatMap((rule) => rule.reviewers ?? []);
  if (reviewers.length === 0) fail('it requires no reviewer');
  // Otherwise an administrator can run the job without anyone approving it.
  if (environment.can_admins_bypass !== false)
    fail('administrators may bypass its protection');
  if (environment.deployment_branch_policy?.custom_branch_policies !== true)
    fail('it does not restrict which refs may use it');
  const allowed = policies?.branch_policies;
  if (
    !Array.isArray(allowed) ||
    policies.total_count !== allowed.length ||
    allowed.length !== 1 ||
    allowed[0]?.type !== 'tag' ||
    allowed[0]?.name !== 'v*'
  )
    fail('it must admit v* tags and nothing else');
}

async function read(path, { repository, token }) {
  const response = await fetch(
    `https://api.github.com/repos/${repository}/environments/${SIGNING_ENVIRONMENT}${path}`,
    {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
      },
    },
  );
  if (response.status === 404) return undefined;
  if (!response.ok) fail(`GitHub answered ${response.status}`);
  return response.json();
}

if (invokedDirectly(import.meta.url)) {
  try {
    const access = {
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GITHUB_TOKEN,
    };
    if (!access.repository || !access.token)
      fail('GITHUB_REPOSITORY and GITHUB_TOKEN are required to check it');
    assertProtectedSigningEnvironment(
      await read('', access),
      await read('/deployment-branch-policies', access),
    );
    console.log(`${SIGNING_ENVIRONMENT}: reviewer required, v* tags only`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
