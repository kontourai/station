# Maintaining documentation

Use the [documentation map](../README.md) to find the document that owns a
topic before creating another one. Update that owner with the behavior change.

## Choose a location

| Material | Location | Purpose |
| --- | --- | --- |
| Product introduction | Root README | Product purpose and first steps |
| End-user task | `docs/user/` | Prerequisites and steps to complete a task |
| Contributor or operator task | `docs/guides/` | Setup, implementation, operation, and verification |
| Contract details | `docs/reference/` | Inputs, outputs, defaults, and errors |
| Module ownership | `docs/architecture/` | Interfaces, composition, and source routing |
| Proposal | `docs/design/` | Alternatives, rationale, and status |
| Decision | `docs/decisions/<slug>.md` | The current answer for one subject; see [Record a decision](#record-a-decision) |
| Execution plan | `docs/plans/` | Implementation sequence for an issue |
| Runnable example | `examples/` | Buildable extension with explicit prerequisites |

Use lowercase, hyphen-separated names for new prose files. Keep established
entry-point names such as `README.md`, `AGENTS.md`, and `CONTEXT-MAP.md`, and the
existing numbered ADR filenames. Prefer topic names over `new`, `final`, or bare issue
numbers. Link each new guide or user page directly from the documentation
map and add its [review record](documentation-review-ledger.md#keep-reviews-fresh).
Record the scope and limits, including anything still to verify.

## Record a decision

The numbered ADRs in `docs/adr/` are frozen history. Do not add, rename, or
renumber one; fix only a typo or a broken link in an existing ADR. Record a new
decision, or a changed answer to an old one, as `docs/decisions/<slug>.md` in
[Corpus's decision record format](https://github.com/kontourai/corpus/blob/main/docs/decisions.md):
frontmatter with a `status` of `current`, `superseded`, `merged`, or
`needs-decision`, a one-line `subject`, the `decided` date, and `evidence`.
Cite an ADR the record builds on or replaces as `adr` evidence whose `ref` is
the ADR's path. ADR status words such as `accepted` are refused.

Use repository-relative, tracked file paths for `doc` and `adr` evidence.
`npm run docs:reference:gate` checks these files and source paths in the
decision body. For evidence from a branch that will be squashed, cite its
pull request so readers can find it from a fresh clone. Link external code
to its own repository. The local gate does not fetch external references.

Add a [review record](documentation-review-ledger.md#keep-reviews-fresh)
for each new decision. Classify policy separately from what you have
verified in the implementation. The generated index has its own record.

Run `npm run gen:decisions-index` to regenerate `docs/decisions/index.md`, and
`npm run check:decisions` to validate the records and the index. `ci:fast` runs
that check in the `fast-checks` lane (reconciled by the required `Source
verification policy` context; the ruleset lists required contexts) against the pull request's or
merge group's base, so a file added under `docs/adr/` fails there. Locally the
base is `origin/main`, and the ADR freeze compares committed files. Both
decision commands use `npm exec` with the GitHub commit pinned in
[`scripts/corpus-decisions.mjs`](../../scripts/corpus-decisions.mjs). The Docs
kit gate and Pages bundle use the same commit. Station separately installs
`@kontourai/corpus` from npm for content matching and search.

## Make authority explicit

Link important claims to their owning code, schema, or generated reference.
Proposals and historical records should declare their status near the top and
name the current owner or successor. Query GitHub for live issue, release, and
delivery state instead of copying status tables into operating guides.

For a behavioral explanation, follow the actual entry point and caller into
the implementation and its tests. Record what the evidence establishes:
source inspection, an executed test, a real provider/device journey, or an
observed release. A link to an existing source file proves location, not the
claim beside it. Mark missing evidence explicitly.

Inspect pinned dependency defaults when they affect a claim. A mocked factory
call does not prove what that dependency ultimately emits or persists.

The learning reader's [review ledger](../learn/review-ledger/) records
document purpose separately from source review. A source-reviewed record needs
the checked claims, code owners, executed checks, and limits. Append-only notes record which inputs a reviewer checked; Git history makes
later unreviewed changes visible. Neither a note nor a passing gate proves
accuracy. Revisit the affected claims before recording a new review. Never
mark a file reviewed merely because it appears in the inventory or has valid
links. Historical evidence and policy goals keep their own classifications.

## Review ledger and freshness

The [review ledger](documentation-review-ledger.md) guide owns the review
machinery:

- [find affected documentation](documentation-review-ledger.md#find-affected-documentation-and-catch-up)
  with `docs:impact` before and after a change, and catch up on accumulated
  history;
- [keep reviews fresh](documentation-review-ledger.md#keep-reviews-fresh): after
  committing reviewed bytes, run `npm run docs:freshness:check`, inspect each
  document it names, and record what you checked with
  `npm run docs:review:record -- <doc> --note "..."` (`--input <source>`
  writes that note for every document citing one changed source);
- the [ledger layout and merge rules](documentation-review-ledger.md#ledger-layout-and-merges),
  including the append-only note guards;
- [generated release records and removed notes](documentation-review-ledger.md#generated-release-records-and-removed-notes).

A note records which inputs a reviewer checked. Neither a note nor a passing
gate proves the prose is accurate.

## Keep external product content current

Corpus, formerly Docs Kit, owns the shared related-content contract.
Station's `corpus-content.json` maps product paths to the
[product site](https://station.kontourai.io/), the company site's Station
pages, and the [public app privacy policy](https://kontourai.io/privacy/station/).
`gate:for` and `docs:impact` use the public `@kontourai/corpus/content`
interface to show affected targets. These are portable URLs, not sibling
checkout paths. The mappings are conservative review leads; they do not
discover every new dependency or establish that a claim needs changing.

The websites dogfood `corpus content check` through
`npm run station:sync:check`. Their review manifests bind selected Station
input bytes and public output bytes to SHA-256 values, with review dates,
notes, exact reviewed revisions and limits. GitHub URLs track `main`; Corpus
resolves each repository/ref once and reads every file at that observed commit.
No sibling checkout is required. Local `--checkout owner/repo=directory`
mappings are an optional working-copy convenience, not remote-head evidence.

Website validation and daily scheduled workflows detect changed inputs even
when no website commit occurs. Changed bytes fail; missing or inaccessible
inputs report `NOT_VERIFIED`. Inspect the changed claims and their real callers,
update or justify the public copy, then record the reviewed hashes and note.
There is no automatic hash-refresh command. Keep the site's existing claim
inventory, generated copy and rendered tests consistent with the review.

The generated [privacy working copy](../privacy-policy.md) and its inventory
remain Station's source declarations. After changing
[the inventory](../../src-server/services/privacy-inventory.ts), run
`npm run gen:privacy-artifacts` to regenerate the policy, the Play Data
Safety draft and the iOS privacy manifest; the privacy inventory test fails
while a committed copy differs from its render. Review the public summary against them
and their implementation; byte equality does not establish legal/store
classification, inventory completeness or provider practices. The website's
own analytics, signup and hosting notice has separate inputs. Keep screenshots
bound to their dated capture manifests: re-reviewing source does not recapture
an image. Verify deployment separately from source merges and passing builds.

See [Corpus's related-content guide](https://github.com/kontourai/corpus/blob/dfadba4e64883e6187fb42e32911ca9f091e0fa7/docs/related-content.md)
for the manifest, commands, exit codes and authentication limits. Veritas can
require the evidence check; it does not own the dependency matcher. Existing
Station ledger reviews and the generated Pages/Corpus publishing route retain
their separate responsibilities.

## Make the application learnable

The reading path is product purpose → system overview → subsystem or user
journey → public contract → implementation and evidence. Keep the root README
short and route readers into that path. Package and example READMEs explain
their purpose, prerequisites, supported usage, boundaries, and next reading.
Instruction files route work rather than duplicating the guides.

For each subsystem, explain the problem it solves, how it connects to other
parts, who owns state and authorization, and what happens on success and
failure. Cover cancellation, recovery, persistence, and platform differences
where they affect the journey. Link design tradeoffs and known limitations so
a reader can propose an improvement with enough context to judge it.

Use interactive navigation to reveal detail without hiding essential claims:
search by concept, follow a journey in order, open source and tests, and link
to a specific section. Keep ordinary Markdown readable without JavaScript.
An interactive map should consume canonical content rather than maintain a
second account of the architecture.

Diagrams name their scope and use the same vocabulary as the prose. Check each
edge against a real caller, event subscription, or storage operation; distinguish
these kinds of flow and label optional or planned paths. Put a source/evidence
route beside the diagram. Verify the rendering, labels, and narrow-screen
reading order; valid Mermaid syntax alone is not a readability check.

## Turn findings into maintained improvements

Describe current behavior in the canonical guide, including limits that affect
the reader. Track proposed fixes in GitHub. Search both open and closed issues
before filing: a closed issue may have been folded into an active epic without
being implemented. Check its disposition and current code before treating it
as resolved or creating a duplicate.

An actionable finding names the observed behavior, a source revision, the
affected caller, evidence and its limits, a suggested approach, and acceptance
cases. Distinguish a demonstrated defect from an architectural recommendation.
Include the exact documentation owners the implementation must revisit: guides,
READMEs, diagrams, examples, and shared learning/MCP inputs where affected.
Issue creation follows the task's authorization and the repository's disclosure
policy; the audit skill does not itself authorize external writes.

The audit keeps evidence and issue links, not a competing status board. When
the fix ships, update current explanations and remove or replace the resolved
limitation in the same PR. Regenerate derived content and re-review affected
ledger claims against the changed implementation. Preserve dated audit findings
as history, linked to the fix; closing an issue alone does not verify new prose.

## Edit for clear language

After checking technical accuracy, make a separate editorial pass through the
overview, detailed guides, READMEs, navigation labels, diagram text, and MCP
topics. Write for someone learning Station: explain what a part does before
introducing its implementation terms, then link to the detail.

Use concrete subjects and verbs. Remove promotional claims, stock transitions,
repeated summaries, and words that add no meaning. Replace vague descriptions
such as “provides robust lifecycle management” with the specific operations
and limits verified in the code. Explain necessary jargon on first use; keep
established domain names consistent with the glossary and UI.

Shorter prose must retain conditions, defaults, units, ownership, failure cases,
platform differences, and reasons for past fixes. Do not turn “may” into “will,”
drop an exception, or generalize a test result while simplifying a sentence.
Keep exact API names, commands, paths, and source/test references. For example,
“runtime retrieval remains credential-free” can become “reading these topics
does not require credentials”; the separate restriction on filesystem and
network access still needs its own explanation.

Edit canonical inputs and regenerate derived pages and MCP content. Preserve
dated records, quoted evidence, legal text, directives, and fixture text when
their exact wording matters. Review the final diff for changed meaning and
read the rendered result in order; automated checks cannot judge whether an
explanation is clear or faithful to the code.

## Maintain comments with their code

Prefer clear names, types, and small functions over comments that narrate the
next statement. Remove redundant narration and correct stale behavior claims.
Keep concise explanations of non-obvious invariants, ownership, ordering,
security boundaries, external compatibility constraints, and previous defects.
These explain why an apparently simpler change would be wrong.

Long rationale belongs in a canonical guide or ADR, with a short local pointer
when the decision is easy to accidentally undo. Preserve regression-test and
issue references when moving it. Tests should encode the reproducible failure;
they do not always replace the explanation of why it matters.

Do not remove licenses, public API documentation, compiler/linter directives,
generated markers, or unresolved TODO obligations as prose cleanup. Deliberately
malformed comments in fixtures are test inputs. Review comments in context,
never with a bulk stripping regex or a target deletion percentage. Keep comment
cleanup behavior-neutral and validate it separately from functional changes.

[Code hygiene](code-hygiene.md) defines the `UNWIRED(#N)` and `SUNSET(#N)` markers for unfinished work, the advisory checks for lapsed markers, private plan labels, wrong issue numbers, design status and evidence retention.

The repository [documentation-audit skill](../../.agents/skills/documentation-audit/SKILL.md)
applies this workflow to feature changes and full audits. Its
[audit plan](../plans/documentation-code-audit.md) retains the complete scope,
including Markdown outside `docs/` and historical material.

Keep generated blocks under their existing generator. For example,
`npm run docs:index` generates the design and plan indexes. Edit generator
inputs, regenerate, and review the output.

If `docs:whats-new:check` reports a stale [What’s new](../user/whats-new.md)
page, compare it with the [deploy ledger](../reference/deploy-ledger.md).
Run `node scripts/whats-new-page.mjs --write` to regenerate the page from
the ledger JSON, inspect the changed releases, then run
`npm run docs:whats-new:check`. This checks the page against the recorded
releases. Verify publication separately with the provider receipts.

All tracked repository content is public, including documents omitted from
Pages. Use generic hostnames and paths. Keep private research, credentials,
customer data, and machine-specific operational logs outside the repository.
See [Contributing](../../CONTRIBUTING.md) for disclosure guidance.

## Document reusable integrations as they ship

For deployment, storage adapters, authentication, execution, and integration
changes, document the external company or project journey in the same PR. Use
[Integrating Station](integrating-station.md) for the delivery expectations:
prerequisites, runnable example or template, public contract, operating lifecycle,
and evidence. Keep generic domains and paths, state provider-specific dependencies,
and record unverified steps. Distinguish the self-operated path from managed
service conveniences without promising undelivered features or service levels.
The PR documentation-impact entry should link the affected guide/example or
explain concretely why that change does not affect the integration journey.

## Retire or move a document

1. Search incoming links and tooling references with `rg` before moving or
   deleting a file. Paths can be contracts for scripts as well as readers.
2. Keep historical rationale when it remains useful, with a status banner and
   successor link. Do not rewrite a dated assessment to imply current evidence.
3. Remove duplicate instructions in favor of the canonical guide. Preserve a
   forwarding page for a published path when practical.
4. Update navigation and generated indexes in the same change. Stage new files
   before checking: several checks use `git ls-files`.

## Verify the change

Start with `npm run gate:for -- <changed-paths...>` and the
[testing guide](testing.md). Existing documentation checks are:

```bash
npm run docs:truth:gate
npm run docs:reference:gate
npm run docs:pages:build
npm run docs:learn:check
npm run docs:mcp:check
```

`npm run docs:links:check` checks tracked Markdown links using the learning
reader's parser and rendered heading IDs. It checks relative and self links,
including section anchors, and GitHub `main` or exact-current-revision links
that the reader opens locally. A link to a file missing from the tracked
tree at either of those refs fails. Historical revision links remain external;
this check does not crawl external sites. Fenced and inline code examples are
not links. A valid leading YAML metadata block supplies no
rendered anchors. Link diagnostics still use original source line numbers.
Duplicate headings receive unique suffixes. For a stable explicit
anchor, the reader accepts an empty `<a id="stable-name"></a>` or
`<span id="stable-name"></span>` with a safe ID; arbitrary raw HTML stays escaped.
The learning generator runs the same validation against the captured document
bytes before producing a snapshot.

`docs:public:hygiene` also compares the public promise on the README, the
Pages home and `corpus.json` with its
[single source](../strategy/differentiators.md). The GitHub repository
description is outside the checkout, and the gates make no network calls.
After changing the promise, compare it by hand and update it with
`gh repo edit kontourai/station --description "<promise>"`:

```bash
gh repo view kontourai/station --json description --jq .description
```

In guides, user pages and references, put one complete JSON value in each
`json` fence. Use `text` for a fragment or `jsonc` for commented examples.
The foundation tests parse these values and check the managed policy,
stepped automation action and Agent audience examples against their
respective validators. A valid action still needs a complete rule, a suitable
Agent and an enabled preview to run.

These checks cover links, indexes, public content policy, examples, source paths,
documentation tests, and generated Pages output. They do not prove every prose
claim or deployment. Inspect changed instructions against source and report
runtime steps not exercised. New Pages content must be explicitly admitted in
`docs/pages/public-docs.json`; creating a guide does not publish it there.
The root `corpus.json` must track `public-docs.json` (same sources, sections
and order): the Pages workflow publishes its `docs-bundle.json`, which feeds the
[Kontour docs hub](https://kontourai.github.io/) and the shared `corpus mcp`
server. It also lists the [shipped manual](../reference/station-docs.md) as a
bundle-only document (`"publish": false`, so it gets no page) and mirrors the
`docs/learn/mcp-topics.json` topics as anchors into it, so the shared server
answers with the same sections as Station Docs. `docs-kit-manifest.test.ts`
fails when either drifts. `PR: Docs kit` runs `corpus check` on pull
requests and merge-queue entries (main gets the queue's verdict for the same
SHA, or a manual dispatch) as an advisory, non-required check; run
`npx -y github:kontourai/corpus#<sha> check` locally for faster
feedback.

The learning atlas and Station Docs MCP share the concept catalog and the
[subsystem module maps](../architecture/module-map.md). Add each subsystem map
to that index. Place module descriptions under level-two headings and assign
those headings in the learning atlas catalog. The [shipped manual](../reference/station-docs.md) owns the MCP's introductory
and authoring topics. Run `npm run docs:mcp:generate` when those inputs change;
do not hand-edit `src-server/tools/station-docs-content.ts`. It is one Corpus
docs bundle, validated with Corpus's bundle shape check, which list, get, and
search all read; search ranks it with `@kontourai/corpus/search`. Its
identity, `builtOn` and `synonyms` come from `corpus.json`. The advisory docs
gate and the Pages bundle still pin Corpus 0.7 source, which refuses a
`synonyms` key, so add product synonyms only after that pin moves. Keep
generated payloads static so documentation retrieval cannot acquire
live-state access.
