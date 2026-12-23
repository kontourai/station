# Documentation review ledger

The review ledger under [`docs/learn/review-ledger/`](../learn/review-ledger/)
records which documents were reviewed against which code, and the freshness
checks use it to tell a change which documents it must re-review. This guide
covers the impact report, the freshness modes, the record and note commands, the
ledger's file layout and merge rules, and the generated-record exceptions. For
where documents live and how to write them, see
[Maintaining documentation](documentation.md).

## Find affected documentation and catch up

The pre-edit `npm run gate:for -- <paths...>` route includes a documentation
impact report. It follows the source dependencies recorded by previous claim
reviews, including document-to-document dependencies, and names related shipped
MCP topics. This is a list of places to inspect, not an instruction to rewrite
every selected page.

Use the same report directly:

```sh
npm run docs:impact -- src-server/path/to/changed-file.ts
npm run docs:impact -- --base=origin/main --json
npm run docs:impact -- --catch-up --json
```

With no explicit paths, it includes branch commits, staged and unstaged changes,
untracked files, and both sides of renames. It reads dependency records from
the comparison baseline, intervening committed ledger revisions, and the
working tree, so removing a source link
does not silently erase the old review lead. An unreadable base or malformed
input fails the report rather than returning an empty impact list.

Catch-up also lists Markdown documents without a record
(`catchUp.unrecordedDocuments`) and those with a partial review
(`catchUp.partialReviews`). This inventory includes unchanged files, staged
additions and unignored new files even when you supply `--base`. Review
coverage and freshness are separate. A partial review can be current for
the inputs it covers.

Catch-up derives outstanding reviews from Git history since the ledger's
`coverageBaseline`. Each first-parent landing commit that changes a document
or a cited source needs an added note covering that document and input. Squash
commits contain both source changes and notes. Ordinary merges introduce the
other branch's notes with its source changes. A later deliberate catch-up note
can cover named outstanding inputs; restoring old bytes alone cannot erase an
unreviewed change. `docs:review:record -- --show-delta` shows the input diff
since the coverage baseline, including working edits. This is an inspection
lead, not an assertion that every intermediate change is visible in the net diff.
If global history is covered but the current branch still lacks its own
review, the command shows the outstanding branch inputs from the same scoped
policy as the freshness gate. It does not treat a note already on the base
branch as approval of this change.

`--base=<ref>` overrides the catch-up search for new or unmapped paths, but does
not change the freshness baseline. The one-time path-only migration sets the
baseline to its pre-migration HEAD and grandfathers existing decisions; it does
not establish a new semantic review. Do not advance it just to hide gaps.
The scoped PR check reads only the change's own range and never replays the
coverage baseline. Main-history reader state uses one first-parent
`git log --name-status` stream and one batched read of relevant notes, record
changes and JSON values. Catch-up reads the historical dependency projections
once per invocation and uses them for both removed citations and impact leads.
During that walk it validates a note or archive once while its path and Git
object ID stay the same. It checks for duplicate storage at every revision.
The working tree and freshness checks still read the full notes.
Generated release output also batches its Git object
reads and resolves each Changeset note's adding commit with Git's rename-aware
history search, up to three searches at a time. Replay uses HEAD's source lists
for old commits: removed citations stop tracking older changes, and newly
added citations can expose older changes that now need review.

After catch-up has covered every outstanding input, run this on a clean,
fully fetched checkout of main and commit the resulting index:

```sh
npm run docs:review:record -- --advance-baseline
```

The command checks strict coverage before moving the baseline to HEAD. Run it
after a catch-up audit, and periodically (for example weekly) when strict is
green, to bound history cost. Nothing runs it automatically: the Nightly
freshness sweep reports gaps but never edits the ledger. It refuses dirty trees
and unavailable history; it cannot erase outstanding gaps. HEAD must be
reachable from `origin/main`; fetch remote main before retrying if that ref is
missing or stale. PR-only commits cannot become the baseline because a squash
merge does not retain them.

The same run compacts landed notes (#3394). Every loose note that was already
in the tree at the previous baseline moves into one archive,
`notes/archive/<previous-baseline>.json`, which keeps each note's file name and
exact bytes; the loose files are deleted in the same batch write. A note counts
by its file name, so a note that a later migration rewrote under a new name
stays loose until a baseline at or after that rewrite is the previous one.
Notes added since the previous baseline stay loose, so freshness, which reads
only notes in a change's range or after the baseline, never depends on an
archived note.
Commit `docs/learn/review-ledger` with the index.

The scoped PR check enforces the same rule on a direct edit: a change that
alters `coverageBaseline` blocks unless the new value is a commit reachable from
the change's merge base and strict freshness passes at that commit. Otherwise
the check names `--advance-baseline`, so a hand edit cannot skip an uncovered
main commit.

Both modes report files with no known documentation dependency. Trace those
through actual callers, add missing source relationships, or give a concrete
no-documentation-impact reason in the PR. Shallow or unavailable history is
reported explicitly; fetch full history before judging accumulated freshness.

Historical dependency collection accepts a semantically valid record whose
JSON layout was reformatted in an intermediate commit. It retains that record's
source links rather than dropping them. This tolerance belongs only to the
advisory impact report: current records, default historical reads, capture
reviews and append-only note hashes still require their canonical bytes.

Ledger files are generated, and a note's canonical bytes are hashed, so
formatting one breaks its record. `biome.json` excludes
`docs/learn/review-ledger` from every Biome run, including a changed-file
format or lint pass; never reformat a note by hand or with a tool.
Malformed JSON, unknown fields, misplaced records and invalid source bindings
remain errors. Collecting an old dependency never approves a current claim or
refreshes a review hash.

The map records reviewed relationships. It does not discover every code import,
runtime call, dependency default or business requirement. Broad owners such as
the module map can select many topics. Periodic audits still need to look for
missing relationships. Run `docs:truth:gate` after reviewing and updating the
ledger; the impact report does not change evidence or grant approval.

`docs:impact` also uses Corpus's `corpus-content.json` relationships to report
external product pages and public policies. Those websites own their separate
Corpus input/output review manifests; this ledger does not approve their copy.
See [external content maintenance](documentation.md#keep-external-product-content-current).

Veritas selects this command as required `documentation-truth` evidence,
including for source-only changes. A stale recorded review that the change
touched blocks readiness (see [keep reviews fresh](#keep-reviews-fresh));
unmapped dependencies and prose accuracy still require review. The
[activation record](../../.veritas/init-plans/documentation-maintenance.md)
retains the owner approval and failure/restoration controls.

## Keep reviews fresh

A pull request adds human review notes, not derived hashes or source revisions.
The policy in
[`documentation-freshness.mjs`](../../scripts/lib/documentation-freshness.mjs)
serves `docs:truth:gate`, Veritas readiness, `docs:learn:check`, captures and
`docs:freshness:check`. The mode follows the event, not the command:

- **Scoped** (local runs, pre-push, `pull_request` and `pull_request_target`):
  every document whose file or listed sources the PR's diff against its merge
  base touches needs a new note covering those inputs (one command can write
  that note for every document citing a changed source; see
  [below](#one-note-for-a-widely-cited-input)). Human record edits also
  need a note. The version PR's mechanical output is the one exception; see
  [generated release records](#generated-release-records-and-removed-notes). Dependencies at the merge base and in the working tree are both
  considered, so dropping a citation cannot hide a changed input. A removed
  record whose document remains cannot hide source changes either. Committed
  notes must name a revision inside `merge base..HEAD`; an
  uncommitted note must name HEAD. After squash, that revision remains context
  only. Notes already on the base branch do not qualify as this PR's review. A later edit
  on the PR needs another review; another PR landing on the base branch never
  invalidates its notes.
  The base resolution order remains `STATION_DOCS_FRESHNESS_BASE`, then
  `STATION_CI_FAST_BASE`, then `origin/main`. An unavailable base falls back to
  strict checking. Fetch before checking so the comparison uses current refs.
- **Advisory** (other GitHub Actions events, including the merge queue, main
  pushes, Nightly and manual runs): outstanding reviews are reported, never
  failed. One-commit shallow checkouts report unavailable history instead of
  judging it, including when scoped mode was requested. In `ci.yml`, the
  `fast-checks` aggregate and `repo-scans` jobs use fetch-depth 1;
  `fast-checks-statics` and `fork-smoke` use depth 1 only for their initial
  base-policy/title checkout, then fetch full candidate history. The scoped
  freshness jobs and Nightly sweep use fetch-depth 0.
- **Strict** (`STATION_DOCS_FRESHNESS=strict`): all known outstanding reviews
  block. Shallow history, a missing or invalid baseline, or a baseline that is
  absent or unreachable fails with an explicit unavailable-history error.

### Explain a freshness result

For the current invocation's machine-readable decisions, use:

```sh
npm run docs:freshness:check -- --json --explain
```

`--explain` requires `--json`. It adds `explanation` (schema version 1), while
keeping the normal mode, entry rules, paths, changed inputs, counts and exit
status. Without it, ordinary JSON and human output stay unchanged. A refusal
still exits 1; an explanation does not approve a review.

The context reports the selected and effective mode, the base selector and
the commit identities the resolver actually observed. HEAD stays
`not-observed` with a null commit on early returns and supplied policies.
Symbolic refs can move between reads: `atomicSnapshot` is false, and a resolved
base observation does not identify the commit used by a later symbolic ledger
read. Explanation adds no Git, history or comparator calls.

For touched review and capture inputs, stored candidates name exclusions at
the merge base or on the base branch. Visited candidates report missing input
coverage, dirty bindings, context validity, later input changes or acceptance.
Later candidates skipped after acceptance are `unevaluated-short-circuit`,
not rejected. A later-change witness is the first commit whose comparison
actually changed that input, not every commit that touched its file.

Only safe repository coordinates, validated commit/note identities and fixed
reason codes are projected. Redaction is labeled. Free-form problem and error
details, arbitrary base spellings, note prose, source contents, private hosts
and environment values are omitted or replaced with fixed safe text. An
evaluation error remains a nonzero error, with unavailable decisions marked
explicitly. This diagnoses the current invocation; it cannot recover an older
worker's environment or intermediate ref reads. It neither rewrites notes nor
advances the coverage baseline.

### Record the review

After inspecting the changed claims and their callers:

```sh
npm run docs:review:record -- --show-delta docs/guides/example.md
npm run docs:review:record -- docs/guides/example.md --note "Checked the new retry limit against its caller."
npm run docs:review:record -- docs/guides/example.md --note "..." --drop-source src-server/removed.ts --add-source src-server/new-owner.ts
npm run docs:review:record -- --input src-server/shared-owner.ts --note "No cited claim depends on the changed retry default."
npm run docs:review:record -- --batch reviews.json
npm run docs:freshness:check
```

Batch input is `[{ "path", "note", "removedSources"?, "addedSources"? }]`;
an `--input` entry is `{ "input", "note" }`.
Commit the reviewed document and source changes first, then record and commit
the note. The note records the context HEAD and the inputs inspected; the
context revision does not have to survive a squash merge. While the PR is open,
notes bind to the commits they were recorded on. Rebasing, amending or rewording
those commits after recording requires a re-record against the rewritten HEAD.
The root `AGENTS.md` rule to integrate upstream with merge, not rebase, keeps
those note revisions valid. Recording writes
only a new uniquely named notes file, plus a record edit if the dependency list
really changes. It refuses empty notes, unknown paths, invalid or duplicate
sources, uncommitted reviewed inputs, captures whose image identity changed, and
an `--input` that no record or capture cites.

Before writing notes, the command validates the entire batch and checks
generated release pages against the deploy ledger. Matching Nightly output
needs no manual review. A changed renderer still needs review. The closing
report lists stale reviews across the repository, including changes outside
the batch.

A reviewer decides each new record's kind, state, summary and limits.
You can also record a deliberate review of unchanged inputs. The command
still accepts `--rereview` for compatibility.
`--verify-bindings` applies only to legacy digest records; path-only records
have no bindings to verify.

A cited JSON or YAML value can use a JSON Pointer, for example
`package.json#/scripts/docs:truth:gate`. Git comparisons compute the value's
change at runtime; unrelated committed manifest edits do not require a review
of that value. A lock citation can name a reviewed resolution, for example
`pnpm-lock.yaml#/packages/yaml@2.9.1/resolution/integrity`, without citing unrelated
workspace version labels. YAML value bindings refuse malformed documents,
duplicate keys, aliases, unsupported tags, non-string mapping keys and non-JSON
values. Missing or unreadable values stay stale and cannot be recorded as
reviewed. No value digest is stored in a path-only record. Other formats use
whole file paths. Narrow a citation only after reviewing the claim it supports;
retain version fields when the claim actually depends on that version.
Notes document review decisions, not automated semantic approval.

### One note for a widely cited input

A source that many records cite would otherwise need the same note typed once
per citing document whenever it changes. After checking the changed source
against every page that cites it, write the note once:

```sh
npm run docs:review:record -- --input src-server/shared-owner.ts --note "Checked the new default against every citing page; no stated claim changed."
```

This is a convenience over per-document notes, with identical gate semantics.
The command finds every record and capture whose sources cite exactly that
binding, after any source edits in the same batch, and writes one ordinary
note per document into a single notes file: `{ "path", "note", "inputs": [<binding>] }`.
Every reader, including scripts on a branch cut before the option existed,
treats those entries like any other note. Each covers only that input for its
document, so it does not cover:

- an edit to the document's own file, or a change to a capture itself;
- a record or capture decision edit, including a source added or dropped;
- any other input, including another value cited from the same file
  (`package.json` does not stand for `package.json#/scripts/docs`);
- a document that starts citing the input after the note was recorded, or one
  whose citation the same change drops by hand.

A command names one input; use one `--batch` for several. The command refuses
an input that nothing cites, naming other cited bindings in that file. After a
rename, records keep citing the old path until they are edited: the old name
is refused because it is no longer tracked, and the new name until a record
cites it.

The trade is that one sentence now reaches many documents. The note claims
that its author checked each listed page against the change; the gate proves
only that such a note exists for each document and input, not that each page
was read. When a page's claims do change, edit the page and give it its own
note.

### Ledger layout and merges

GitHub uses Git's default text merge; this layout needs no local merge driver.

| Path | Contents |
| --- | --- |
| `ledger.json` | Layout version 3 and the history `coverageBaseline` |
| `records/<document>.json` | Path, kind, state, summary, limits, source path list and retained historical checks |
| `captures/<capture>.json` | Source path list and retained historical review notes; image identity stays in `media.json` |
| `notes/<time>-<hash>.json` | Context revision and reviews: document/capture path, note text and covered inputs |
| `notes/archive/<baseline>.json` | Immutable: notes landed at or before that coverage baseline, by file name, with their exact bytes |

Each source path occupies its own line, separated from the next by a blank
line. Ordinary source reviews leave all record and capture files untouched.
Two PRs can review different edits to the same source and add distinct notes
files; neither rewrites shared derived data. Real concurrent edits to the same
human decision or additions at the same place in a dependency list can still
conflict and need a human resolution. The loader requires canonical bytes and
rejects edited notes or unexpected files. The name hash detects accidental
changes; it is not protection against forgery. Every reader of notes (compiled
checks, catch-up, the learning reader) loads archived and loose notes as one
store in file-name order, so compaction changes no compiled output. The impact
report that `gate:for` prints reads only the index and records. A note
stored both loose and archived is refused with `duplicate-note`, and an archive
whose bytes are not the serializer's with `not-canonical`.

Six guards sit on top of the layout (#3036, #3394):

- **Notes are append-only.** Scoped freshness compares the note files at the
  merge base with the working tree and blocks with `note-removed` for each one
  that is gone, whether deleted outright or rewritten under a new hash name.
  Re-record with `docs:review:record` instead; that adds a note. The one
  storage exception is compaction: a removed note passes when the archive the
  advance writes holds it. The merge base fully determines that archive, so
  any other added archive blocks with `archive-unbacked`: it must be named for
  the merge base's coverage baseline, the same change must advance
  `coverageBaseline` (the new value is judged as above), and it must hold
  exactly the merge base's loose notes that were in the tree at that baseline,
  with their exact merge-base bytes. No PR can therefore take the name the
  next advance will write.
- **Private hosts can be redacted from loose notes.** Run
  `npm run docs:review:record -- --redact-private-hosts <note-file>...` to replace
  recognized private hostnames in review prose with `[private host]`. The
  original revision, reviewed paths, inputs and timestamp stay exact; the
  filename receives the new content hash. Scoped freshness accepts only that
  deterministic transformation of the merge-base note. Other prose changes,
  changed evidence claims or inputs, and deleted notes without the exact
  replacement still fail. This does not redact Git history or immutable archives.
- **Archives are immutable.** An archive at the merge base must keep its exact
  bytes in HEAD and the working tree; a modified or removed archive blocks with
  `archive-changed`.
- **A missing merge base never skips that check.** In a pull request context
  (a `pull_request` event or `STATION_CI_FAST_BASE`) an unresolvable base
  blocks with `append-only-unverified` (the version 3 layout only; older layouts
  have no notes to protect). Locally the run falls back to strict
  and reports `Append-only notes: NOT_VERIFIED`, and `--json` carries
  `appendOnly: "NOT_VERIFIED"` (`verified` when checked, `not-checked` in
  advisory mode). Merge queue, push and Nightly events resolve to advisory
  before any scope is computed, so they never reach this path.
- **Path budget.** A ledger file path longer than 178 characters is refused
  with `path-too-long`. Windows allows 259 usable characters; an 80-character
  checkout root and a separator leave 178. The longest record on main is 137
  characters (a capture is 87), so the budget is a ceiling, not a ratchet.
- **Batch writes roll back.** `docs:review:record` writes its files together;
  if one write fails it restores the prior bytes of files it rewrote, removes
  files it created and fails with `write-failed`, listing any file it could not
  restore.

The append-only check does not run when `STATION_DOCS_FRESHNESS=strict` is set
explicitly, or when a shallow checkout falls back to advisory; in a pull
request context `docs:freshness:check` then prints `Append-only notes: not
checked (<mode>)`. The path budget applies to the working tree and to what the
record command writes, not to merge-base or history reads, so a pull request
can still delete an over-budget record that reached `main`. Notes are never
discarded: the notes of a removed document stay in the store, loose until a
baseline advance archives them, because deleting them would fail
`note-removed`. A branch cut before a compaction merges `main` cleanly: it
never modifies landed notes, so `main`'s deletions and added archive apply
without conflict. The gate proves that a covering
note exists for each touched input, not that its prose is accurate. All consumers
use
[`review-ledger-store.mjs`](../../scripts/lib/review-ledger-store.mjs), including
impact/catch-up, the learning reader and knowledge graph. Legacy digest layouts
remain readable from history.

The deterministic one-time migration is:

```sh
node scripts/migrate-review-ledger.mjs --path-only
```

It drops document/source bindings in place, keeps human decisions and notes,
and sets the baseline to the existing HEAD. Rerunning it preserves the baseline
and bytes. An older branch that rewrote binding lines may get text conflicts
when it merges main. While that merge is in progress, run the same command;
it folds Git's three index stages after discarding bindings and preserves
independent source-list edits. Then stage `docs/learn/review-ledger` and finish
the merge. It stops and names genuinely conflicting human fields; it never
picks a source digest as a resolution. Notes recorded by that old branch are
converted into notes covering only binding lines changed by that branch
relative to its merge base, using the record at the note's introduction. If
those bindings cannot be recovered, coverage is limited to the document itself.
The original note is replaced so checks do not duplicate it. No fresh review of
merged
source bytes is required merely because main moved.

For the older single-file layout, use
`node scripts/migrate-review-ledger.mjs --base "$(git merge-base HEAD MERGE_HEAD)"`
first to fold that file and capture metadata, then run `--path-only`.

If the branch also re-reviewed a capture, `docs/learn/media.json` may conflict
too. Git can instead auto-merge away the old review fields. For a branch with
legacy capture reviews, use `git merge --no-commit origin/main` and run that
folding command before committing, even when Git reports no conflict.

The command reads both merge parents to recover those review fields and merges
each capture field against the merge base. It preserves the working copy's
metadata and review edits when Git already merged the file. Where both sides
changed one metadata field differently, it names the field and stops without
writing anything, so you resolve that field and rerun. It judges bindings to
`media.json` against the bytes it writes, not the conflicted working copy.

Nightly's [freshness sweep](../../.github/workflows/docs-freshness-sweep.yml)
tracks stale reviews and captures, removed citations, unrecorded documents
and partial reviews on main in one issue. It keeps the issue open while any
of these remain. When history is unavailable the report fails before updating
the issue. The sweep is advisory. Land broad semantic audits in subsystem slices to keep review scope
manageable; passing a note-coverage gate does not certify prose accuracy.

## Generated release records and removed notes

Automatic release bookkeeping must not masquerade as a new human review. The
review compiler checks two Markdown outputs of the deploy ledger. It
validates the current JSON entries, rejects duplicate release identities
and runs the corresponding renderer for the [full ledger](../reference/deploy-ledger.md)
and [What’s new](../user/whats-new.md). Each page must match its own renderer
exactly.
The generator and validator owners must have no outstanding input review gaps. Current
output receives a separate generated-validation status; the human review decisions remain intact. This validates data shape and rendering,
not publication outcomes, history completeness, artifact availability or platform
behavior.

A purpose-classified release-note file under `.changeset/` may become absent
without invalidating the retained classification. It must have no behavioral
source/check claims; absence does not prove that a release consumed it. The
ordinary `docs:review:record` command can record a reviewed, committed deletion
of a previously tracked note. Declared checks remain separate from appended
review notes, so recording the deletion does not invent a new check claim.
Any existing check claim needs an explicit reviewed reclassification first.
The review records absence, not release consumption or publication.
The README, current guides, malformed records and missing behavioral dependencies
are still errors. Catch-up reporting keeps these lifecycle states separate from
claims that need source review.

The version PR's own output has a second contract,
[`release-versioning-review.mjs`](../../scripts/lib/release-versioning-review.mjs),
which the scoped check and the history replay apply to each change unit (a
PR's merge base..HEAD, or one landed commit), to committed bytes only. The
unit must be exactly `changeset version` on its starting tree:

- It deletes exactly the pending notes changesets deletes (every
  `.changeset/*.md` it reads, except the ones naming a private or ignored
  package, which stay untouched), adds or edits nothing else under
  `.changeset/`, and does not edit the contract's owners
  (`release-versioning-review.mjs`, `changeset-note-commits.mjs`,
  `scripts/changeset-changelog.mjs`, `.changeset/config.json`). Every note must parse and name only workspace
  packages. Only the dependency-update rules of
  `updateInternalDependencies: "patch"` with
  `onlyUpdatePeerDependentsWhenOutOfRange` and
  `bumpVersionsWithWorkspaceProtocolOnly` off are reproduced; any other value,
  pre mode, a non-empty `ignore` list and workspace globs recognise nothing.
- The expected versions come from changesets' own planner
  (`@changesets/assemble-release-plan`) fed the starting tree's workspace
  manifests, config and notes, read from Git.
- Every package the plan versions must carry its exact planned manifest and
  changelog output; if any one does not, nothing in the unit is recognised.

Within such a unit, a whole-file `package.json` citation needs no note for a
planned package's manifest, or the root manifest, when only its `"version"`
line (old to planned version) and dependency lines of versioned packages
(same `^`, `~` or exact operator, planned version) change, byte for byte. Any
other byte, including reformatting, reordered keys or a duplicate key, is
refused. A `historical` record's own `CHANGELOG.md` needs no note when the
change adds, above the unchanged older entries, exactly the section the CLI
writes for that release, rebuilt from the plan and the notes: `## <planned
version>`, then `### Major`, `Minor` and `Patch Changes` blocks holding each
planned note naming the package, in the CLI's sorted file order, as
`- <first 7 characters of the commit that added the note>: <summary>` (no
prefix when no commit added it; a shallow checkout that cannot resolve the
commit recognises nothing) with its later lines indented two spaces; and,
last in the patch block, one `- Updated dependencies [<commit>]` line per note
of the dependencies the CLI updates, followed by `  - <name>@<planned version>`
for exactly those dependencies (only the list, its first item unindented, when
they have no notes). `No changes in this release.` stands alone when none of
this applies. The only tolerance is trailing whitespace on each line, kept
while version PRs generated before `scripts/changeset-changelog.mjs` remain
open. A value citation such as `package.json#/version`
or a dependency range, an uncommitted edit, and every other document still
need a note. There is no actor check: a human PR that produces the same
output is treated the same way. A landed release is recognised in history
only when its landing commit is exactly that operation on its parent. A
release that landed after newer notes reached `main`, or that consumed notes
changesets would have kept (such as notes naming a then-private package), is
reported as needing review. The contract proves where the changelog text came from, not that the
notes are accurate or that anything was published.
New generated owners need their own reviewed contract and refusal tests;
`kind: generated` alone never exempts a file.
