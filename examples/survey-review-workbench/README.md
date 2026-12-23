# Survey Review Workbench

Kontour Survey's Review Workbench as a Station layout plugin. A reviewer works a
queue of extracted candidates (`@kontourai/survey/review-workbench`),
sessions persist per project on the Station server, and a review with at least
one resolved item can project into a Surface trust bundle.

## What it contributes

- **Layout** `survey-review` with one tab mounting
  `mountReviewWorkbench` (Survey's DOM mount function) plus Station chrome
  for sessions and projection.
- **Server module** (`server/plugin.mjs`, ESM with lazy Survey imports) providing the
  per-project persistence behind Survey's `ReviewSessionEventStore` contract:
  - `GET  /api/plugins/survey-review-workbench/projects/:projectSlug/review-sessions`
  - `GET  /api/plugins/survey-review-workbench/projects/:projectSlug/review-sessions/:sessionName`
  - `PUT  /api/plugins/survey-review-workbench/projects/:projectSlug/review-sessions/:sessionName`
    — body `{ snapshot?, events, expectedEventCount? }`, optimistic
    count check when `expectedEventCount` is a number (409 on mismatch, current
    events returned)
  - `POST /api/plugins/survey-review-workbench/projects/:projectSlug/trust-bundles`
    — body `{ sessionName }`; the server derives the bundle from persisted
    review state rather than accepting a client-authored verdict

The bundle comes from Survey's `buildSurveyTrustBundle`. Since Survey 9.0 it
carries Survey's `survey.review-outcome.v1` verification policy and records the
accepting review as attestation evidence. A claim the reviewer accepted
therefore reads `verified` in the trust panel; before 9.0, Surface derived it
as `proposed`. A decision saved without a note uses the item's own rationale,
because Survey would otherwise write an empty `notes` and attestation summary,
and Surface rejects the whole bundle.

## Storage contract

- Review sessions (Station-owned, shared per project):
  `<STATION_HOME>/projects/<projectSlug>/plugin-data/survey-review-workbench/review-sessions/<sessionName>.json`
  holding `{ name, snapshot, events, updatedAt }` — the pre-decision queue
  snapshot plus the event array Survey's replay helpers consume. The PUT
  replaces that array; it does not enforce append-only history, require the
  count check, or serialize concurrent read/check/write operations. Atomic
  file replacement is not a transaction across competing saves.
- Trust bundles (the hand-off the trust panel renders):
  `<project workingDirectory>/.station/trust-bundles/survey-<sessionName>.json`.
  If the configured working directory is absent or does not exist, the bundle is stored under the
  plugin-data directory instead and the response flags
  `location: "station-home"`.

## Try it

```bash
cd /path/to/station
npm run dependencies:ci
cd examples/survey-review-workbench
npm run build
```

`npm run build` invokes the checkout's own `./station` launcher by relative
path, from this example's directory, so it works in this repository without a globally installed `station`
(station#2124). If you copy this example elsewhere, that relative path no
longer resolves — point the build script at your installed `station`, or use
the checkout-independent `buildPlugin()` entrypoint shown in
`docs/guides/build-your-first-plugin.md`.

Install the built plugin from Apps › Library — or from a terminal with
`station plugin install <this directory>`, which previews it, prints what it
requires, and asks before submitting installation. Preview can stage content;
it is not a no-write operation. (Over raw HTTP that is
`POST /api/plugins/preview` followed by `POST /api/plugins/install` carrying
the preview's answer as `consent`; an install without one is refused.)
On the Project’s **Overview**, find **Views**, choose **Add view**, then
**Add** beside **Survey Review Workbench**.
The server module is trusted code and needs the separate host-owned
`plugin.server` grant. Its browser fetches use the selected API base but do not
attach the SDK's native/bearer transport; remote and native use need separate
qualification. Same-origin cookie behavior is not evidence for those transports.

Use **Load example review** to seed a session from Survey's published example
data (`@kontourai/survey/example-data/public-directory-review-resource`) —
clearly demo content. Make decisions, reload to confirm persistence, then
**Project to Trust Bundle**.

Projection reads the persisted snapshot and events and requires at least one
resolved item, not completion of every queued item. Wait for saves to finish:
the projection button is not disabled while event persistence is pending.
Session selection is local component state and is not reset on every Project
or Station change; select the intended session again after changing context.
