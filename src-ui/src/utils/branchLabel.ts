/** What a repository read says about where its next change goes. */
interface BranchFacts {
  branch: string;
  versionControl?: 'jj';
}

/**
 * The word that stands where the branch stands. jj keeps git on no branch,
 * and git's name for that ("HEAD") tells a person nothing.
 */
export function branchLabel(facts: BranchFacts): string {
  return facts.versionControl ?? facts.branch;
}

/** What to call that word where it has a name beside it. */
export function branchHeading(facts?: { versionControl?: 'jj' }): string {
  return facts?.versionControl ? 'Repository' : 'Branch';
}

/** The same as part of a sentence: "Branch main", or "jj". */
export function branchPhrase(facts: BranchFacts): string | undefined {
  if (facts.versionControl) return facts.versionControl;
  return facts.branch ? `Branch ${facts.branch}` : undefined;
}

/** The branch to record or compare with; none where jj is used. */
export function branchName(facts: BranchFacts): string | undefined {
  return facts.versionControl ? undefined : facts.branch;
}
