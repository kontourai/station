# First-release design: Automations and inbox

Status: agreed design; delivery in progress under [#5386](https://github.com/kontourai/station/issues/5386). GitHub owns live delivery state.

Part of the [first-release design](first-release.md). The numbered changes on each screen are the acceptance criteria for the slices that deliver them. Slice numbers refer to [the execution plan](../plans/first-release-ui.md).

Automations get a readable list and one page per automation, and the Inbox replaces four overlapping notification surfaces with one status per item.

## What is wrong today

These observations describe the fresh install reviewed on 2026-11-21. See the [execution plan](../plans/first-release-ui.md) for the changes they prompted.

- Automations has a pause, but nobody can find it. Clicking the status cell ("on") toggles it, but it looks like a status label, so it is easy to miss.
- The page opens on scheduler internals ("SCHEDULER Healthy / Last tick just now / JOBS / SUCCESS RATE / TOTAL RUNS"). None of them answer what runs next or whether the last run worked. On a phone the four tiles fill the first screen.
- Three tabs split one question. List, Calendar (a week of "None scheduled") and Executions ("Executions appear after an automation runs") are three views of "what runs when, and did it work". No run links to the chat it ran in.
- The form is technical and its defaults are risky. Name is a slug (lowercase and hyphens only), the schedule has two rows of mode tabs, and a one-time run defaults to now with "Delete the job after it runs" ticked. The Edit dialog has no Name field. On a phone the form scrolls inside a window about 340px tall.
- Failure is a red "N failed" badge and nothing more. After 5 failures in a row Station switches the automation off and sends one notification. The list then shows "off", the same as a deliberate pause.
- Four surfaces overlap: the header bell popover, the Notifications page, the chat dock "Inbox" and Home's lists. They disagree. One failed run appears twice on the Notifications page, the same chat is "Delivery unconfirmed" under Needs you and "Done" under Just finished, and a failed chat stays "Failed" under Continue on Home.
- Event names replace plain words: "Session failed", "Turn Completed", "Your agent finished", "Open session", and raw server text such as "Station agent did not accept the task turn: Multiple enabled LLM provider connections require an application default". The filters are event-type chips and two date pickers.
- There are seven verbs for "I'm done with this": Settle, Reopen, Snooze, Unsnooze, Restore to inbox, and Close chat, Dismiss from inbox and Hide from inbox, plus "Dismiss" and "Dismiss eligible items" on notifications. There are also two different snooze preset lists. Status words collide too: "scheduled" reads "Waiting" next to "Waiting on you".

## Agreed structure

- Automations stays in the sidebar. The list has a "Next 7 days" strip (the merged Calendar), then all automations as rows. Each row shows the schedule sentence, the next run, a strip of recent outcomes, a status and flags.
- One automation's page (a new route) shows When, What it does, Runs (a strip and a log, each run linking to its chat or task), Who runs it, and Limits. It replaces the inline row expansion.
- New and Edit share one dialog (a full-screen sheet on a phone). From chat, the existing proposal approval card is restyled to match the other proposal cards.
- The Executions tab is dropped, because each automation's page carries its runs and failures reach the Inbox. The Calendar tab is merged into the 7-day strip. The stat tiles are removed, and scheduler health appears only as a notice when it is broken.
- The Inbox is the Notifications page renamed. It is reached from the bell's "Open inbox" and the palette only, with no sidebar row. The old notification, activity and review-queue addresses redirect to it.
- The bell badge counts Needs you only (approvals, questions, device requests). Updates never raise it. The bell popover (a bottom sheet on a phone) answers Needs you items in place, shows the latest updates with one action each, and links to "Open inbox".
- The Inbox page shows everything that wants you or just finished, one row per thing, with tabs All, Needs you and Snoozed, a project filter and search. The dock already uses **Chats** for its chat list.
- Home's "Waiting on you" shows the same Needs you rows (top 3 and "See all"), and "Finished recently" shows updates. Home adds no extra verbs.
- One item has one status everywhere, as on the Tasks board: the status is the ladder's word, and flags are "Last message may not have arrived", "Snoozed until Mon 9 AM" and "Last 2 runs didn't work". A chat appears once, under whichever group its status puts it in.

## Before and after

| Task | Today | Agreed |
| --- | --- | --- |
| Pause an automation | 2, and undiscoverable (footer clock icon, then the hidden status cell) | 3 (Automations, ⋯, Pause), or the page's Pause button |
| See why a run failed and open it | Not possible (no run links to a chat) | 3 (Automations, the automation, Open in chat) |
| Answer an approval | 3 to 4 (bell, Open session, chat, Allow) | 2 (bell, Approve once) |
| Create an automation from a template | 4 plus typing (footer icon, template, fill a slug and 4 more fields, Create) | 3 (Automations, template, Create automation) |
| Create one by asking | Not possible | 1 after the reply (ask in any chat, Create automation) |
| Text: Automations, empty | 76 words, 3 sentences | 163 words, 8 sentences. More on purpose: each template now says what it does, and there are two example prompts. Chrome (title, subtitle, buttons) falls from 37 to 14 words. |
| Text: Automations list, chrome around the rows | 37 words, 1 sentence (stats, tabs, filter, 7 column headers) | 17 words, 1 sentence. Per row: about 14 words before, about 20 after. |
| Text: Automation form | 58 words, 1 sentence, about 20 controls | About 85 words without the user's own text, 3 sentences, 12 controls. Every added sentence reads back the user's own choice. |
| Text: Notifications and Inbox page, populated | 169 words, 7 sentences for 5 items (one fact twice) | 147 words, 4 sentences for 6 items. No event names and no machine identifiers on every row. |
| Text: Inbox, empty | 22 words, 1 sentence | 24 words, 1 sentence |

## Screens

### `automations-inbox-01` Automations, empty

1. **The subtitle reads "Work an agent does on a schedule."** It replaces "Recurring work and check-backs that run in a chat". It states what an automation is, and check-backs belong to their chat. _(copy; slice 5.13)_
2. **An example strip shows the three parts: when, who does what, and where results go.** It replaces four scheduler tiles that read "0" and a dash on an empty install. The owner asked to add visuals where they make things easier. _(layout; slice 5.13)_
3. **The four existing templates keep their schedules, and each now says what it does.** The words come from each template's real prompt. _(copy; slice 5.13)_
4. **"Or ask in any chat", with two example prompts.** It uses the existing "propose a job" action. _(layout; slice 5.13)_

### `automations-inbox-02` Automations list

On a phone: "Next up" shows three rows, with no sideways scroll.

1. **The scheduler, jobs, success and runs tiles are removed. A stopped scheduler becomes a page notice ("Automations aren't running: …").** None of the tiles answer what runs next or whether the last run worked. The notice is backed by the scheduler status and the stale-heartbeat event. _(layout; slice 5.13)_
2. **"Next 7 days" replaces the Calendar tab. Paused automations are left out.** Today the Calendar tab is a week of "None scheduled". The data already exists: the strip reads the same Monday-week forecast the Calendar tab used ([#5332](https://github.com/kontourai/station/pull/5332)), for the week holding today and the week after, in the reader's time zone, so the tab's display time zone picker goes. It starts today, so it never shows a week that is already over. A day lists its first three runs and then "N more". On a phone it becomes "Next up", three rows and how many more, with no sideways scroll. _(layout; slice 5.13)_
3. **The schedule as a sentence, plus "Next: Mon 8:00 AM".** It replaces cron text and a "NEXT FIRE" column. _(copy, layout; slice 5.13)_
4. **A strip of the last 12 outcomes: filled means worked, red with a dot means failed, outline means skipped as late, and a dashed outline means Station cannot tell how the run ended.** It replaces "SUCCESS%", and uses shape plus colour, never colour alone. The list read returned only a success rate, the last run and consecutive failures, so it now carries the last 12 finished runs per job, counted by occurrence like the failure count. The fourth shape was added in building: a run whose outcome is unknown is neither worked nor failed. A list read without outcomes (an older Station, or runs the reader may not see) reads "Recent runs unknown", not "No runs yet". _(server work; slice 5.13)_
5. **Status is Active, Paused or Running, in words, and Done for a one-time automation that has had its run.** It replaces the clickable on and off dot. Pause moves to the ⋯ menu and the page. Today the toggle looks like a status label. Done was added in building: a one-time automation whose time has passed and that ran at or after it will not run again, so "Active · No more runs" (kept after its run) and "Paused" with a Resume that does nothing (removed-after-run turns it off) both misread it. Done is derived from its schedule and last run, nothing stores it; it reads "Ran Nov 25, 10:00 AM", its menu has no Pause or Resume, and it sorts after the paused ones. A run started by hand before its time leaves it Active with its next run unchanged. One whose time came while Station was off, and that was recorded missed (more than 6 hours late) instead of run, is not Done: it reads Missed and "Missed Nov 25, 10:00 AM" (its due time), because its last run row is that record, not a run. It sorts with the Done ones. _(layout, copy; slice 5.13)_
6. **A flag, "Last 2 runs didn't work". The status stays Active.** Today failure is a red "N failed" badge and nothing more. The words changed in building from "failed": the count the scheduler pauses on includes runs whose outcome is unknown (the strip's dashed squares), and "didn't work" is true of both, while "failed" claimed more than Station knows. _(layout; slice 5.13)_
7. **A flag, "Paused itself after 5 runs that didn't work", with status Paused.** Today the list shows "off", the same as a deliberate pause. The reason is derived from what Station already stores: the repeated-failure pause records its one notification, and turning the job back on records when the count was reset. A job is "paused itself" while its latest repeated-failure pause is newer than its last resume. The notification says "paused itself" too, and "Its last 5 runs didn't work", for the same reason as change 6. _(new screen state, server work; slice 5.13)_
8. **A row ⋯ menu: Run now, Pause or Resume, Edit, Duplicate, Delete.** All of them exist today as icon buttons. _(layout; slice 5.13)_
9. **The List, Calendar and Executions tabs and "Filter automations…" are removed. Filtering returns only with more than about 15 automations.** Today three tabs split one question. _(layout; slice 5.13)_

### `automations-inbox-03` Automation page

On a phone: The same page in one column. Amended while building: a run that opens its chat or task is one link with a trailing chevron and no separate link words, through the shared link-row variant in the page styles ([#5776](https://github.com/kontourai/station/issues/5776)); a skipped or running run has no link and no chevron. A file-output automation's run table keeps every column in reach: in a narrow table, Duration, Missed and Type stand under Started at, and Output stays pinned at the trailing edge ([#5777](https://github.com/kontourai/station/issues/5777)).

1. **A status pill beside the name.** Today Pause is hidden in a clickable status cell. _(layout; slice 5.14)_
2. **Run now, Pause, Edit and ⋯ (Duplicate, Delete).** All are existing operations. Amended while building: a page header shows at most two labelled actions (#3045), so Run now and Pause or Resume are the buttons, Edit is the first item behind ⋯ above Duplicate and Delete, as the phone render draws, and a Done automation shows Run now alone. _(layout; slice 5.14)_
3. **"Weekdays at 8:00 AM, Denver time": the rule in its own zone.** The jobs table does this today. Amended while building: the page uses the list's schedule sentence, so the same rule reads the same everywhere. _(copy; slice 5.14)_
4. **The next three runs on one line.** The page uses the same schedule read-back as the form. A paused automation says there are no runs while paused and names the next time from the schedule preview when available. _(layout; slices 5.14 and 5.15)_
5. **"What it does" shows the prompt verbatim.** _(layout; slice 5.14)_
6. **A run strip (16 runs) and a legend.** They come from the job's run log. _(layout; slice 5.14)_
7. **Each run links to its chat or task.** Today no run links to the chat it ran in. "Open in chat" opens the chat the run was sent to; a dedicated target is one chat for every run, so landing on that run's own turn is follow-up chat work. Amended while building: transcript messages do not carry the run's client turn id and the chat reader anchors only agent-to-agent requests, so a run opens its chat, not its turn. _(new screen state; slice 5.14)_
8. **Skipped runs say why, in plain words.** The reason comes from the skipped-as-late record and the 6 hour lateness cutoff. A skipped run says it was more than 6 hours late. Amended while building: Station records the lateness, not its cause, so the page does not say Station was off. _(layout; slice 5.14)_
9. **"Who runs it": agent, engine and model, where results go, and "Asks first, like any chat".** Runs go through the chat's approvals. Today's form says "Each run is a message in the chat, with its approvals". _(layout; slice 5.14)_
10. **Two plain lines under "Who runs it": it pauses itself after 5 runs in a row that didn't work, and skips a run more than 6 hours late.** These are two real behaviours. Both are confirmed in code. There is no per-run limit in v1, by decision. _(copy; slice 5.14)_

### `automations-inbox-03b` Automation page with run limits (later version, not v1)

On a phone: The same page in one column. This is a later version, not v1.

1. **LATER, not v1: a "Limit per run" with "last run used" meters.** Scheduled jobs have no budget today. A budget type exists but is enforced only for GitHub event rules and pull request monitors, so the proposal reuses it for scheduled jobs. It adds a "Change" control on the form. "Last run used" also needs tokens per run, which are recorded by conversation and turn. The meter fill is neutral ink, and status colour is used only when a limit is near. _(server work, new screen state, backend check first; not in the first release)_

### `automations-inbox-04` New and edit automation

On a phone: A full-screen sheet with Cancel and Create pinned at the bottom. Weekday chips are at least 44 × 44 px.

1. **"What should it do?" comes first.** That is the decision a person starts from. _(layout; slice 5.15)_
2. **Presets replace the two rows of mode tabs: Every day, Weekdays, Weekly, Every few hours, Once, Custom.** The six presets appear together under **When**, after the result destination. Every few hours offers 1, 2, 3, 4, 6, 8, or 12 hours, at a consistent wall-clock phase across midnight. Custom offers Cron and Exact interval, including minute intervals. _(layout, new screen state; slice 5.15)_
3. **A read-back sentence plus the next three dates.** Cron shows the next three dates in its zone. Once shows its date. Exact interval gives an approximate first run because its anchor is creation time. _(layout; slice 5.15)_
4. **An agent picker, with engine and model shown read-only.** _(layout; slice 5.15)_
5. **"Where results go": Its own chat, plus This chat when opened from a chat.** The owner kept Project schedules behind the hidden preview in the first release. Existing Project jobs can be edited and deleted from Automations. Edit shows the Project read-only. The form has no Project picker and failed runs lack a recorded Task link. _(layout, backend check first; slice 5.15)_
6. **Name moves last and takes plain words, suggested from the instructions.** The Name field is the form's last field, and an empty one is suggested from the instructions. A job stores a display name beside its slug. Station derives the slug from the name and keeps it hidden. Edit has a Name field that renames without changing the slug or its runs. _(server work and Name on Edit: slice 0.18; order and suggestion from the instructions: layout, slice 5.15)_
7. **Not on the form for v1: Retries and Retry delay, "Station engine, output file", the GitHub pull request monitor fields, and "Run with".** Existing jobs show those options under **Also set** and saving keeps them. The ignored `notifyStart` field leaves the API. _(layout; slice 5.15)_
8. **"Once" defaults to tomorrow at 9:00 AM, and "Remove it after it runs" is unticked. No screen is specified for it.** _(copy; slice 0.18)_

### `automations-inbox-05` Automation that paused itself

On a phone: The same page in one column.

1. **A notice: "Paused itself after 5 runs in a row that didn't work", with the shared reason in plain words.** Today the list shows "off" plus a toast. Its second line quotes the reason the runs shared as Station recorded it ("All 5 ended the same way: …"), or says they ended in different ways. Amended while building: a run's failure is stored only as recorded text, and putting it in plain words is the failure-reason map's job, so the page quotes it instead of paraphrasing it. When the reason is absent for any other cause (an older pause, or runs that recorded no reason) it says "Each run below says what Station recorded." _(new screen state, server work; slice 5.14)_
2. **One next step that fixes the cause: "Sign in to Codex", which goes to Customize › Engines.** The agent's runnability reason already exists. When Station's sign-in record for the agent's engine says it is signed out, the step reads "Sign in to {engine}" and opens that engine in Customize › Engines; otherwise it is the agent's own repair ("Enable Codex", "Set up Codex"), and there is no step when the agent can run. Amended while building: runnability has no signed-out kind, so the signed-out case is read from the engine's sign-in record, and every other cause keeps its own verb. _(layout; slice 5.14)_
3. **Resume sits where Pause was.** It is the same enable call. _(layout; slice 5.14)_
4. **The engine flag in "Who runs it", with the two real behaviours under it.** It reads "Not signed in" when the engine's sign-in record says so, "Turned off" for a turned-off engine, and otherwise the agent's runnability reason on its own line. Amended while building: only those two causes have a short, true name. _(layout; slice 5.14)_
5. **Each failed run, with its reason on one line.** A run in a chat links to that chat. A failed run in a project has no link: the run records its error, not the Task it may have started. Amended while building: linking it needs the Task recorded on the run, which waits for project schedules to leave preview (slice 5.15). _(layout; slice 5.14)_

### `automations-inbox-06` Chat proposes an automation

On a phone: The same card in one column.

1. **The proposal frame has a readable title, a "Proposed" tag, and facts.** The Automation card uses `StatusSummary` and `ActionRow`. Amended while building ([#6035](https://github.com/kontourai/station/issues/6035)): this card is the shared proposal frame, `ProposalCard`, and the Appearance, Task and Device access cards use it too. Each keeps its own words and actions in their order: the Task card keeps its "Task proposal · Review before creating / Accepted / Read only" line above its title (the frame's optional kind line), with Goal, Done when and Suggested first step as its facts, and the Device access card is titled "Device access request" with its state as the tag. _(layout; slice 5.16)_
2. **"When" reads as a sentence plus the first run.** Cron previews the first run in the schedule’s zone. An exact interval starts counting at creation. _(copy; slice 5.16)_
3. **"Runs in: This chat · Station Assistant".** A conversation target uses that chat’s current agent. Project proposals run as Tasks, and old proposals without a target still write a file. _(copy; slice 5.16)_
4. **Create automation, Edit first, Not now.** "Edit first" opens the form pre-filled. Submitting unchanged approves the exact proposal. **Create edited copy** makes a separate automation under ordinary creation rules and keeps the proposal open. **Not now** declines it from the quiet note line. The action row holds the two labelled actions (#3045). After approval, **Open automation** follows the stored job identity. _(new screen state; slice 5.16)_
5. **"Nothing runs until you create it."** _(copy; slice 5.16)_

### `automations-inbox-07` Delete an automation

On a phone: Station's shared confirmation dialog at full width, with Pause instead kept. Amended while building: Station's dialogs share one component, which is a full-width panel on a phone, and the phone render had dropped Pause instead only for room.

1. **It names what happens: "It won't run again. Its chat and past results stay where they are."** Whether deleting a job keeps its conversation needs a backend check. _(copy, backend check first; slice 5.14)_
2. **"Pause instead" is the reversible alternative.** Deleting cannot be undone. Pausing can. Amended while building: a dialog footer shows at most two labelled actions (#3045), so Pause instead is a link-style action under the hint "To stop it for a while, pause it instead." and the footer holds Cancel and Delete. _(layout; slice 5.14)_
3. **Delete is in the danger colour.** _(layout; slice 5.14)_

### `automations-inbox-10` Bell popover

On a phone: A bottom sheet.

1. **The badge counts Needs you only (2).** The server publishes the current viewer’s `needsYouCount` and `needsYouCountByProject` for the Project sidebar using the same decision-kind classification. Approvals, tool requests, questions, device requests, proposed changes, plugin proposals, gate reviews and exceptions, and pending reviews count while pending. _(new screen state; slice 4.15)_
2. **"Needs you 2 · Open inbox" replaces the "Needs attention / Activity" tabs.** Today the bell popover, the Notifications page, the chat dock Inbox and Home's lists disagree. _(layout, copy; slice 4.15)_
3. **Approve in place after reading the command.** The row offers Deny and Approve once for an exact, open request with complete command evidence. Expand a clipped command before allowing it. Open chat leads to the full review and any session grants. A confirmed decision keeps the bell open and collapses its row to the result. _(layout; slice 4.15)_
4. **Answer a question in place.** The inline reply component exists. _(layout; slice 4.15)_
5. **Updates: one row per thing, with one action ("Sign in").** _(layout; slice 4.15)_
6. **Done, with the flag "Last message may not have arrived".** It replaces a separate "Delivery unconfirmed" lane. _(new screen state; slice 4.15)_
7. **"Mark updates done" replaces "Dismiss eligible items".** This is the bulk acknowledge. _(copy; slice 4.15)_

### `automations-inbox-11` Inbox

On a phone: The same page in one column.

1. **The page is named "Inbox".** It matches Settings › Notifications, which says "Open inbox". _(copy; slice 4.14)_
2. **Tabs All, Needs you and Snoozed replace the three event-type chips and the From and To date pickers.** Today the page is filtered by event-type chips, which show event names, and two date pickers. _(layout; slice 4.14)_
3. **A project filter and search.** Search keeps today's behaviour. _(layout; slice 4.14)_
4. **Needs you rows open with the answer controls visible.** The exact approval row shows its command before Approve once. Use Open chat when the call needs fuller review. Session grants remain in chat. _(layout; slice 4.14)_
5. **A question is answered in the row.** _(layout; slice 4.14)_
6. **The Updates group, with "Mark all done".** _(layout; slice 4.14)_
7. **A readable failed chat says what failed and offers one step.** For a verified sign-in failure, a reader with sign-in permission gets the engine’s sign-in link. Shared automation notices stay generic and open Automations. Multiple runs can target one chat, so the generic notices stay separate from the failure row. _(layout; slice 4.14)_
8. **When more than one provider is on and Station cannot choose one, the refusal reads “Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.”** Chat, Home, the dock, Inbox, the failed-turn notification, and the automation pause use the same diagnosis from `model_provider_ambiguous`. Before a send, the agent notice says “This agent can’t start”. New Chat shows “Needs: one provider turned on, or a default chosen”. An authorized viewer can use **Open providers** in Customize. Other viewers see “Ask the Station owner to turn one off.” Older records with the generic relay code or without a code can still translate the two recorded refusal sentences. The recorded detail remains under Details. _(copy; slices 0.17 and 4.16)_
9. **Done, plus a flag, plus "Check".** It follows the Tasks board rule. The flag reads "Last message may not have arrived": the thing in doubt is the person's message, not the agent's reply. The flag takes its own line under the row's status line, not the end of it, because Check is a control of its own and the status line sits inside the row's open button. _(layout; slice 0.16)_
10. **A row ⋯ menu.** It opens the menu specified on the row actions screen. _(layout; slice 4.13)_
11. **The gear opens Settings › Notifications.** The separate "Notification settings" link and "Dismiss eligible items" button are removed. _(layout; slice 4.14)_
12. **One row per chat. The duplicate "Session failed" and "Turn Failed" pair collapses into one Failed row.** Today one failed run appears twice on the Notifications page. _(new screen state; slice 4.13)_

### `automations-inbox-12` Inbox, empty

On a phone: The same state in one column.

1. **"Nothing needs you", plus one line about what lands here.** It replaces "All caught up / Nothing needs your attention right now". _(copy; slice 4.14)_

### `automations-inbox-13` Inbox row menu

On a phone: The same sheet.

1. **The row menu: Open chat, Mark done, Snooze ▸, and Discard draft (only when a draft exists).** Amended while building: the snooze choices sit in the same menu under a "Snooze until" heading, as on the phone sheet, rather than in a second flyout, so the menu keeps one list that the arrow keys move through. An unstarted Draft's Discard draft stays a button beside ⋯: it deletes the conversation for every device after an eight-second countdown, and the person watches and stops that countdown on the button they pressed, which a menu that closes on selection cannot show; the unsent-text Discard draft, which only clears this device's text, is in the menu. _(layout; slice 4.13)_
2. **"Mark done" replaces Settle, Dismiss from inbox, Hide from inbox and notification Dismiss. Reopen undoes it.** Today there are seven verbs for "I'm done with this". The word does not change what is recorded: Mark done settles where the person's settlement reaches the row (synced across their devices), hides a third-party Session on the host, and otherwise dismisses on this device, which is what happens while the Open and Settled preview is off and for work still running or waiting on the person, since settlement refuses those. _(copy; slice 4.13)_
3. **One snooze list for every surface: In 1 hour, This evening, Tomorrow morning, Next week, each showing its real time.** Today there are two different snooze preset lists. _(copy; slice 4.13)_
4. **Discard draft stays a danger item. "Discard unsent draft" and "Discard draft" become one label.** _(copy; slice 4.13)_
5. **Mark done leads the menu for eligible Inbox updates, followed by snooze choices when enabled.** The row leaves Updates while Undo is available. Pending decisions keep their own answer controls and Open chat where available. Mark done leaves the Needs you count and bell badge unchanged. _(layout, copy; slice 4.13)_

## Feature calls

| Feature | Call | Reason |
| --- | --- | --- |
| Scheduled automations (cron, every, at) | Keep | Core. |
| Templates on the empty state | Keep | Listed as working well. |
| Schedule preview and next runs | Keep | Made more prominent. Real and reassuring. |
| Stat tiles (Scheduler, Jobs, Success rate, Total runs) | Remove | They answer nothing. Health becomes a notice. |
| Calendar tab | Simplify | Becomes the 7-day strip on the list. Same week forecast as the tab ([#5332](https://github.com/kontourai/station/pull/5332), part of [#565](https://github.com/kontourai/station/issues/565)), starting today, no extra tab and no display time zone picker. |
| Executions tab | Remove | Runs move to each automation's page ([#5467](https://github.com/kontourai/station/issues/5467), slice 5.14), and failures go to the Inbox. It was a duplicate view of the run history each automation already shows ([#5332](https://github.com/kontourai/station/pull/5332), part of [#565](https://github.com/kontourai/station/issues/565)). A link to one run opens that automation's page at that run. Amended while building: the automation's page replaced the row expansion. Gone with the tab and not offered elsewhere: one history across all automations, the success rate, filtering runs by status, and the display time zone picker. |
| Pause (status-cell toggle) | Keep | Made visible as Pause and Resume. It is real but undiscoverable. |
| Run now, Duplicate, Delete | Keep |  |
| Name as a slug | Simplify | A display name, with the slug hidden. The slug is technical and blocks rename. |
| Retries and retry delay | Hide for the first release | Hidden for v1. Only "Station engine, output file" runs use them. |
| "Run in: Station engine, output file" | Hide for the first release | Hidden for v1, behind Advanced or developer tools. It is a legacy mode with no chat to link to. |
| "Run with" (scheduler provider select) | Hide for the first release | Shown only when more than one exists. It is internal. |
| GitHub pull request monitor fields on the form | Hide for the first release | Hidden for v1. They take millisecond values and secret-binding ids, which is feature preview territory. |
| GitHub event automations | Hide for the first release | Hidden for v1. They stay behind their feature preview. Owner decision. |
| Per-run limits for scheduled automations | Hide for the first release | Later, not v1 (specified only on the screen recorded for a later release). New server work. Owner decision. |
| Agent check-backs | Keep | They stay in their own chat, not on Automations. They belong to one chat. |
| Project schedules (run as a Task) | Hide for the first release | The preview stays hidden. Edit and Delete work from Automations. The form has no project picker, and failed runs have no Task link. |
| notifyStart | Remove | Removed from the contract. It is ignored today, a dead field. |
| Bell and popover | Simplify | Kept, with Needs you and updates, answerable in place. |
| Notifications page | Keep | Kept as "Inbox". |
| Date-range filter and event-type chips | Remove | Replaced by tabs, a project filter and search. |
| Open and settled inbox preview | Keep | On by default, as Mark done and Reopen. |
| Snooze preview | Keep | One preset list. |
| Hide, Dismiss, Close and Settle on an inbox item | Simplify | Was four verbs. Now one: Mark done. |
| Chat dock title | Done before 4.14 | Chats names the chat list. |
| Automation status on and off (a clickable dot) | Simplify | Was "on" and "off". Now Active and Paused (plus Running). "off" read as a fact, not a control. |
| "Automation disabled after repeated failures" and "turned off" | Simplify | Was "turned off". Now Paused plus the flag "Paused itself after 5 runs that didn't work". Today it is the same state as a deliberate pause. |
| "N failed" badge | Simplify | Becomes the flag "Last N runs didn't work", beside a status. |
| Scheduler "Healthy" tile | Remove | A label for the normal state carries no information. A notice shows only when broken. |
| "Needs attention" section | Simplify | Was "Needs attention". Now "Needs you", matching Home and the Tasks board. |
| Session failed and Turn Failed (two rows) | Simplify | Was two rows. Now one Failed row with a plain reason and one step. |
| Turn Completed and "Your agent finished" | Simplify | Becomes Done, as the item's row and not an event. |
| Delivery unconfirmed (Needs you lane) and Done (Just finished) | Simplify | Becomes Done plus the flag "Last message may not have arrived" and Check. This follows the Tasks board rule. |
| "Waiting" for a scheduled item | Simplify | Was "Waiting". Now "Scheduled · 4 PM". It collided with "Waiting on you". |
| Approval request and Input needed | Simplify | Was two phrasings. Now "Needs approval" and "Needs input", ladder words everywhere. |
| Settle conversation, Dismiss from inbox, Hide from inbox and notification Dismiss | Simplify | Was four verbs. Now "Mark done", one verb for "I've handled this". |
| Reopen conversation and Restore to inbox | Simplify | Was two verbs. Now "Reopen". |
| Close chat on the inbox row | Simplify | Removed from the row. Close stays on the open chat (⌘W). Closing a tab is not an inbox action. |
| Snooze and Unsnooze (two preset lists) | Simplify | Was two lists. Now one "Snooze" list and "Wake now". |
| Discard unsent draft and Discard draft | Simplify | Was two labels. Now "Discard draft". |
| Dismiss eligible items | Simplify | Was "Dismiss eligible items". Now "Mark updates done". |
| Open session, Open and Open task | Simplify | Was three labels. Now "Open chat" and "Open task", which name what opens. |
| Pause, Run, Edit, Duplicate and Delete as hidden or icon-only controls | Simplify | Now labelled: Pause or Resume, Run now, Edit, Duplicate, Delete. |

## New work

| Work | Kind | Note |
| --- | --- | --- |
| Automations copy, labelled Pause and Resume, status words | copy | Also layout. |
| 7-day strip | layout | The week data already exists. |
| Run-outcome strip in the list | server work | New server data: the last 12 outcomes per job in the list read (`recentOutcomes`). |
| Automation page route | new screen state |  |
| Run linking to its turn in a dedicated chat | new screen state | Follow-up after slice 5.14: project the run's client turn id (`scheduler:<runId>`) onto transcript messages and add a turn anchor to the chat reader. Amended while building: 5.14 ships "Open in chat" to the chat. |
| "Paused itself" versus paused by you | server work | Derived in the list read (`pausedItself`) from the repeated-failure pause Station already records and the resume that resets it. |
| Per-run limit for scheduled jobs (later, not v1) | server work | Specified only on the screen recorded for a later release. Reuses the existing budget type, plus new UI. |
| "Last run used" meters (later, not v1) | server work | New server data: usage recorded by turn. Needs a backend check. |
| Display name and rename | server work | New server data. |
| Form presets and read-back | layout | Also new UI state. |
| Proposal card restyle | layout |  |
| "Edit first" on the proposal | new screen state |  |
| Proposal running as its own chat with another agent | chat tool | Extend the "propose a job" tool with a dedicated target. No screen is specified, and it is needed only if wanted. The card shows the real behaviour. |
| Delete keeps the chat | backend check first | Confirm that deleting a job keeps its conversation. |
| Agents adding, enabling and running jobs directly | backend check first | Confirm which chat agents get these tools. Only the proposal path was verified. |
| Inbox rename, tabs, removing chips and dates | copy | Also layout. |
| One row per item (merge the failed-session attention with the failed-turn notification) | new screen state | Dedupe by conversation. |
| Failure reason in plain words plus one step | copy | The first mapped code is `model_provider_ambiguous` (4.16). |
| "Last message may not have arrived" as a flag | new screen state | A change to the status lane. |
| "Mark done" acts as Settle where that exists, and as Dismiss otherwise | new screen state | A third-party Session is hidden on the host, as Hide did. |
| One snooze preset list | copy |  |
| Bell badge counts Needs you only | new screen state |  |
| Settings › Notifications: two wording changes | copy | The subtitle becomes "What may interrupt you, and where. Everything lands in the inbox; the bell counts only what needs you." The Agent notifications hint adds "Failures include an automation pausing itself." |
| Home: "See all (N)" after Waiting on you | layout | Links to the Inbox once it holds more than 3. |

## Decisions taken during design

- "Mark done" replaces Settle, Dismiss and Hide everywhere, and "Close" belongs to the open chat. The chat menus change to match.
- Per-run limits for scheduled automations are later. They are removed from the automation page, form and failing screens, and specified only on the screen recorded for a later release.
- GitHub event automations are hidden for v1.
- The Inbox is reached from the bell and the palette only. There is no sidebar row.
- A budget limit is real and enforced only for GitHub event rules and pull request monitors, not for the scheduled automations on this page. The per-run limit is recorded as new work. The chat path that could be verified is "propose a job", and its approved job runs in the proposing chat. The card shows that instead of a separately chosen agent.
- Considered: "Settle, Mark done, keep in Recent" in the chat menus, which needed its own explanation line to say what the word does. Use "Mark done". "Close" belongs to the open chat, not the inbox row.

## Decisions taken while building slices 4.14 and 4.15

- Inbox has the canonical address `/inbox`. Old notification, Activity,
  Sessions and Review addresses enter it in one UI rewrite unless they
  identify a session or a project review. Stored alert links keep the sending
  Station and record ID. The JSON notification API still uses `/notifications`.
- Approvals require a fresh exact request and complete rendered command
  evidence. A registry notification with a tool name, or an orphaned
  orchestration approval, leads to chat review. Session grants stay in chat.
- Bulk completion writes the versions of eligible rows shown when the action
  was offered. A completion can record an acknowledgement or dismiss an
  update. Answering a request uses its own decision path.
