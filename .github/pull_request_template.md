## User outcome

Describe the user-visible outcome this change delivers.

## Issue and closure condition

- Issue: #
- Closure condition satisfied by this PR:
- Closing a slice or epic: every `UNWIRED`/`SUNSET` marker citing it is removed or wired, and its design doc status is updated (see `docs/guides/code-hygiene.md`).
- For defect fixes, classify the cause as a newly introduced regression, inherited defect, fixture defect, or unresolved. Link the introducing revision when established; a timeout alone does not establish flakiness.

## Documentation impact

- Impact/catch-up report: affected recorded owners and disposition of unmapped changes (update, reviewed unchanged, or concrete no-impact reason):

- Affected public docs and generated sources (exact repository-relative paths):
- Architecture or behavior changes: canonical explanation, learning-tree branch, source/evidence references, and regenerated shipped MCP topics where affected:
- For a documented limitation being fixed: issue link, current explanations corrected in this PR, and affected review-ledger claims re-reviewed against the new behavior:
- Comment cleanup: non-obvious invariants and historical defect rationale retained or moved, with their destination:
- For integration/deployment/adapter changes: external-team guide/example, prerequisites, operational lifecycle, and implemented versus planned behavior (see `docs/guides/integrating-station.md`):
- No documentation impact (explicit reason; do not write "none", "N/A", or leave this blank):
- Intentional NOT_VERIFIED platform/UI claims retained or introduced (claim and reason, if applicable):

## Evidence

### Exact commands and receipts

List every command run and its result or receipt location.

For rendered UI changes, [attach inspected before/after screenshots](https://github.com/kontourai/station/blob/main/docs/guides/testing.md#attach-pr-screenshots)
in the PR body. Prefer `gh pr edit --attach before.png --attach after.png`.
CI artifacts, logs, or local files alone do not establish a visual claim.

For each new or materially changed test file, state the measured wall cost
(the `test:focused` duration line is the receipt).

### NOT_VERIFIED

| Claim or surface | Owner | Reason |
| --- | --- | --- |
|  |  |  |

## Personal or manual verification

Describe what you personally inspected or exercised, including the environment.

### New code-health findings

Use the `ci:fast` code-health report to separate newly introduced findings from
inherited debt. For new complexity, duplication, or dependency candidates, state
what was fixed or why the existing structure/contract is intentional, with caller
or behavior evidence. Estimated coverage is not executed coverage. Do not claim
an exhaustive audit from a completed scan or remove real entrypoints to quiet it.

## Risk and rollback

- Risks:
- Rollback:

## AI-assisted work

- AI tool or tools used:
- Material areas affected by AI-assisted work:
- Personal inspection performed:

### Agent sessions

For each agent session behind this change: harness, a resumable session or
thread identifier, model or models, and input/output tokens where the harness
records them; then the session count and totals. Fill it in, or generate it,
between the markers, and leave them empty when no agent was used. Identifiers
only; never transcripts or message text.

<!-- agent-sessions:v1 -->
<!-- /agent-sessions:v1 -->
