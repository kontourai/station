# Deterministic PR browser smoke

The `fast-checks-journeys` job runs `npm run test:e2e:pr-smoke` on
`merge_group`, coalesced `push: main`, `workflow_dispatch`, and same-repository
pull requests carrying `full-checks`. Ordinary slim PR runs skip browser smoke
to keep the PR inner loop fast; coalesced pushes to `main` and daily `Main:
Browser journeys` guard `main`. Metadata edits do not repeat browser
verification. With `STATION_PR_HEAVY_CHECKS=when-armed` an unarmed pull request
skips all heavy work until armed, and the source policy keeps that head pending
([heavy checks when armed](../guides/testing.md#heavy-checks-when-armed)). On
heavy runs, `fast-checks` requires the plan and `fast-checks-statics` to
succeed, and requires `fast-checks-journeys` to succeed whenever it runs. It
validates shard receipts against the plan or independently verifies that
the plan is empty. Fresh browser startup builds the candidate UI and enforces its entry CSS budget. Fork pull requests
use a separate isolated job. The smoke runner creates its own Station instance,
temporary home, and dynamically allocated loopback API/UI ports, keeping it
separate from an always-on dogfood environment on the same host.

The normative manifest is
[`PR_BROWSER_SMOKE_CONTRACT`](../../tests/e2e-manifest.mjs). Its nine selected
specs cover these journeys:

| Spec | Journey |
| --- | --- |
| `connect-modal` | Manual connection consent, keyboard access, and saved hosts |
| `connect-remote-auth-recovery` | Phone-sized connection access and authentication recovery before protected bootstrap |
| `csp-shell` | Production-built shell startup, CSP, and connection-recovery navigation |
| `ui-crud-smoke` | Project and connected-Agent CRUD through the isolated server |
| `orchestration-chat-flow` | Canonical events drive transcript, tool activity, and approval UI after a saved Coding link opens Chats or the Project dock. An earlier turn's late end leaves the streaming answer whole, live and after reload. A declared Project view restores Basis by canonical Project ID. |
| `cross-runtime-chat-switching` | Deterministic provider continuity and mobile layout containment, including the required 320/390/412-pixel Inbox observations |
| `pr-smoke-live-chat-send` | A real orchestration HTTP dispatch and rendered reply from a local Ollama-compatible fixture server |
| `chat-inventory-drilldown-mobile` | At 390x844, a real chat started from Home opens the phone dock on its own; the header keeps Chat list (back), Chat actions, New chat and Restore chat size in one row of 44px targets at 320 and 390 pixels; Details opens from the Chat actions sheet and the chat's authored input is drilled into from Work, read back through the exact input read, and measured for overflow, chip width, and 44px targets; the sheet carries one "Details" title, at 390 and 1440, with its header clear of its content (#4176) |
| `terminal-mobile-keyboard` | In Pixel 7 emulation, Files → Add a pane → Terminal opens a real shell. It accepts IME text commits and Send and Backspace with no key code, executes the edited command, and redraws when shown again after switching shells. A long touch selects a word and the terminal menu offers Add to chat (#3994). |

`notifications-inbox` runs in the same lane when one of the files it covers
changes, on pull requests and in the merge queue alike: the Inbox and bell, the
approval and alert parts they share, the composer inside a reply, and the types
that say which answers a request offers. The list is `whenChanged` in the
manifest, which refuses a path that no longer exists. If the lane cannot tell
what changed, it runs the spec. The `extended` suite always does.

`engine-sign-in-expired` is listed the same way, for the files that recognise,
show and mend an engine's expired sign-in. It starts a Station of its own with a
stand-in Claude Code program, so it reaches no provider, account or keychain.
`first-start` does the same for Home's first run, with a stand-in installer: from
nothing installed to the first answer.

`home-placeholder` is listed the same way, for the files that draw Home's start
and those that load Station's own code. It holds the placeholder to the place of
what replaces it, and keeps a start file back to see that the start waits for it
and then opens. Its Search cases also use page fixtures to distinguish a
Station update from an unrelated page returned for a missing script.

A spec that needs a signed-in account (`requiresAccount`) cannot be in either
list. The manifest check refuses it, so a changed file never starts real turns.

The live-chat send journey tests Station's request and rendering path; the fixture returns
fixed text and does not run a model or contact a provider. A phone-sized browser
viewport is not physical-phone evidence.

Task review remains in `extended`. Its credential-free cases passed the
candidate lane, but the full lane failed the existing chat approval assertion.
The strict browser receipt also rejects the explicit signed-in Claude skip in
that spec. Admission needs separate credential-free selection and three clean
full-lane runs within the existing budget; a successful live-provider run alone
does not satisfy it.

The project-creation journey waits for the initial **Starting Station** dialog
to leave before filling the form. The form can mount behind the cold-launch
presentation while that modal still blocks input; its heading alone does not
establish interaction readiness.

[`monitorBrowserHealth`](../../tests/helpers/browser-health.ts) catches page
errors, application console errors, HTTP 5xx responses, and selected failed
resource requests where a test installs it and calls `assertHealthy()`. It
excludes ordinary HTTP 4xx console reports, aborted requests, and failed
`/events` requests. It is not a global fixture: the two connection specs do not
use it, and the cross-runtime spec uses it for one test. Read each journey's
own assertions before treating the lane as general browser-health coverage.
[#2812](https://github.com/kontourai/station/issues/2812) tracks an explicit
health policy for every admitted journey, including expected connection refusals.

The runner uses one worker and zero Playwright retries. The
[required CI step](../../.github/workflows/ci.yml) allows 18 minutes for the
browser journeys within the 60-minute `fast-checks-journeys` job. The local command has no
aggregate deadline. Test-specific timeouts and bounded retries through product
controls still apply. A failure blocks the lane. Diagnose the cause before
rerunning it. CI attempts to retain reports, traces, and failure screenshots
for 14 days, but artifact upload can fail without changing the test verdict.

## Verification and flake checks

Run the normal lane:

```bash
npm run test:e2e:pr-smoke
```

Prove that browser-health regressions fail closed:

```bash
STATION_E2E_SEED_REGRESSION=console npm run test:e2e:pr-smoke
```

The seeded command must fail with
`STATION_E2E_SEEDED_CONSOLE_REGRESSION`. Remove the environment variable and
run the normal lane three consecutive times before changing the manifest,
runner, or shared browser-health policy. Record all three durations in the PR.
Arbitrary sleeps, conditional early-return passes, and retry increases are not
accepted flake fixes.
