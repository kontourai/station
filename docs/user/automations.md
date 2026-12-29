# Automations

An automation is work Station runs for you on a schedule: every weekday at
9:00, every hour, or once at a set time. Open **Automations** in the sidebar
(it was called Schedule; old `/schedule` links still work).

For a one-time job, the built-in scheduler sets a timer for the scheduled
time as it approaches. Keep the host running and awake: Station holds off
sleep while something runs
([Keep this computer awake](settings.md#keep-this-computer-awake)), but it does
not wake a sleeping computer. An automation due during sleep runs once, within
about a minute of waking, unless it belongs to a chat or a Project and is more
than 6 hours late. A run that started late says when it was due. A busy host, the
agent and notification delivery can all add delay. The regular minute check
picks up jobs if the timer is missed.

## The list

**Next 7 days** shows what runs from now to the end of the sixth day after
today, in your time zone. A day lists its first three runs, then how many
more. Paused automations are left out. On a phone, or where a panel leaves the
page little room, it is **Next up**: the next three runs.

Below it, **All automations** has one row per automation: its name, the agent
and where results go, the schedule as a sentence ("Weekdays at 8:00 AM", with
the zone named when it is not yours), the next run on your clock ("Next: Fri
1:00 AM your time" beside a zone that is not yours), and a strip of its last 12
runs. A filled square worked, a red square with a dot failed, an outline was
skipped, an outline with a bar across it was interrupted by a restart of
Station, and a dashed outline means Station cannot
tell how it ended, or that you can't open that run. The status reads **Active**, **Paused** or **Running**,
**Waiting for you** when a run asks something in its chat, **Needs a decision**
when it stopped at a tool only you can allow (both list first), or **Done** for a one-time automation that has had its run (it lists last, says
when it ran, and has no Pause or Resume; **Run now** still runs it again), or
**Missed** when its time came while Station was off or its computer was asleep
and it was more than 6 hours late, so it never ran, or **Interrupted** when
Station restarted during that one run. A
row can carry a flag: **Last 2 runs didn't work**, or **Paused itself after 5
runs that didn't work** when Station turned it off. "Didn't work" covers runs
that failed and runs whose outcome Station cannot tell. Open **⋯** on a row,
or right-click it, for **Run now**, **Pause** or **Resume**, **Edit**, **Duplicate** and
**Delete**; if one of them fails, the page says so. Automations that share a
name each show **Created** and the date, so you can tell them apart. Select
the name, or a run in **Next 7 days**, to open the automation's own page.

[Orbit routines](settings.md#feature-previews) also show their
runs here. In **Orbit**, select the agent and open **Setup** to manage,
pause or run its routines. Routines
with a signed webhook trigger have no next scheduled time.

If a refresh fails, the rows stay, and one note below **All automations** says
how old they are: **From 4:52 PM · Refresh**, or **Offline · from 4:52 PM**
with no action while the device is offline. If the first read fails with
nothing to show, **All automations** holds one **Couldn't load automations**
row with **Retry**.

## When Station can't tell whether it worked

A save, a delete or a run whose answer never came may still have happened, so
Station checks before it says anything. While it reads, the chip says
**Checking…**. If the automation, the run or the setting is there, it reads
**Saved**, **Deleted** or **Ran**. If the read finds nothing, or cannot be
done, the chip reads **Couldn't confirm** with **Check**: a read that shows no
sign of the change does not prove it did not happen, so Station does not say
**Not saved**. **Check** reads again, and it never sends the change a second
time unless Station has said it will recognise a repeat. It says **Not saved**,
with **Retry**, only when Station tells it plainly that it refused the change.

A **New automation** whose answer never came carries one key for every try.
When Station recognises keys, **Check** sends the same request again and
Station returns the first automation instead of making a second. A name that is
already used reads **Name taken** with **Use {name} 2**, which fills in the next
free name. A refused Name keeps its red outline while it has focus.

**Run now** works the same way: each press has its own key, and where Station
recognises keys, **Check** asks again for that same run and shows how it ended.
Station remembers a press for seven days. If the automation was deleted and
another made with the same name, **Check** is refused and says **Not run**; it
never runs the new one.
Where it does not, **Check** only reads the run list, and **Run now** stays off
until it is settled, so a second paid run cannot follow a first. A run that
started and ended in failure reads **Ran · didn't work** with **See run**,
which opens that run. It does not ask you to try again, because another press
would start another run.

## An automation's page

Each automation has a page at `/automations/<name>`. Its name carries the
status (**Active**, **Waiting for you**, **Needs a decision**, **Held**,
**Won't run**, **Paused**, **Running**, **Done** or **Missed**), and
**Run now** and **Pause** or **Resume** sit beside it, with **Edit**,
**Duplicate** and **Delete** behind **⋯**.

**Won't run** means Station can't confirm that you set up this automation
as the Station owner. It keeps the automation and shows why. If it asks
about a Tailscale sign-in, answer in **Manage Station → Devices with access**.
Claim the sign-in only if it's yours.

To make just this automation yours, read **What it does**. When available,
choose **Take over** and confirm on the Station computer or a device of
yours with full access. Wait for any run in progress to finish first. The agent
will act as you at the next scheduled time. A paused automation stays
paused. If it used somebody else's chat, it gets its own chat. If Station
can't tell which agent to use, create the automation again.

**Held** means an enabled Project schedule cannot start because its Project is
unavailable, paused or archived, or because the Project schedules preview is
off. The schedule keeps its rule, but **Run now** is disabled and there is
no forecast while the hold lasts. You can still pause or delete it.

- **When** shows the schedule in its own zone ("Weekdays at 8:00 AM, Denver
  time"). For a cron schedule it lists up to three upcoming runs on your clock,
  marked **your time** when the schedule's zone is not yours. For an
  interval it shows the next run and how often the automation repeats.
  A paused schedule shows when it would resume if that time is available.
- **What it does** shows the instructions exactly as written.
- **Runs** has a strip of the last 16 finished runs, then a list
  that starts with the newest five, with **Show more** for the rest. It shows
  when a run started, how it ended, how long it took and any recorded failure
  reason. A run that Station tried again is one row, with its latest try. A
  run that asks you something reads **Waiting for you**, and **Answer in
  chat** beside it and at the top of the page opens the question. A skipped run
  says whether it was more than 6 hours late, its chat was waiting for an
  answer or its chat was still busy. For a waiting or busy chat, **Open chat**
  takes you to that run's chat if you have access. **Open in chat** opens the
  chat the run was sent to (for a Project schedule, **Open task** opens the
  Task a run that worked started). It opens the chat, not that run's message.
  A run that saved a file has **Output** in the same place, also after the
  automation moved to its own chat.
  A link to a run selects it even when it is older than the 16 results in
  the strip. If the run is missing, the card says "That run is no longer
  available." Focus goes to the run only if you have not used the page since it opened
  (no click, no key press, and focus is still where the page left it), so a
  slow read never takes it back.
- **Who runs it** names the agent, its engine and model, where results go, and
  that it "Asks first, like any chat". An engine that is signed out reads
  **Not signed in** (from Station's sign-in record for it) and one that was
  turned off reads **Turned off**; for any other cause the agent's own reason
  appears under the engine. Two lines state what Station does on its own: it
  pauses the automation after 5 runs in a row that didn't work, and skips a
  run that would start more than 6 hours late.

When a pull request is ready for review, its monitor can start a Task in
the configured Project. **Runs** shows the Task and the monitor’s reported
usage against the monitor’s budget. **Not reported** means Station lacks a
complete usage report. A reported zero appears as **0**. Open **Probe details**
to check the pull request, the last observation, its fingerprint and the wall
time limit. The wall time limit bounds the reservation, independently of the
run time charged to the budget.

If missing usage pauses the monitor, **Resolve from Task evidence** checks
the original Task again. A monitor also pauses when a limit stops its Task
and Station can’t confirm how the Task ended. The usage already reported stays
as it was, and resolving confirms the result. If the check fails, the monitor
stays paused. You can try again when the Task has finished and reported turns,
tokens and run time. Review
the totals before choosing **Restart monitor**. Restarting clears the
monitor’s accounting and allows it to start new Tasks.

If Station pauses an automation because more than one provider is turned on
for its model, choose **Open providers** to review the connections. If you
lack permission to change them, ask the Station owner to turn one off.

**Pause** prevents future scheduled runs. A run already in progress
continues. To interrupt an active chat turn, open its chat and choose
**Stop**. When Station confirms the interruption, the run appears as
**Failed** with the reason in its history.

**Delete** says "It won't run again. Its chat and past results stay where
they are." and offers **Pause instead** under the message; deleting cannot be undone, pausing
can. Deleting removes only the automation. Its chat and the messages in it
are not touched, so the results stay there. The list of its runs is no longer
shown once it is deleted.

A filter appears once you have more than 15 automations. If the scheduler is
stopped, or has stopped checking for due runs on time, the page says so above
the list; otherwise it says nothing about the scheduler.

A job whose stored record needs repair appears separately for the Station
operator, with a job ID for recovery. Healthy automations remain available.

## Create or edit an automation

Start with **What should it do?**, choose the agent and where results go,
then pick **When**. Use **Every day**,
**Weekdays**, **Weekly**, **Every few hours**, **Once**, or **Custom**.
Calendar presets use the displayed time zone. The schedule shows upcoming
runs in that zone. An exact interval starts counting when you create the
automation, so the form gives an approximate first run. If a required field
is missing, the footer says what to add before creating the automation.

Under **Custom** → **Cron**, enter the minute, hour, day of the month,
month and weekday separately. Sunday is `0` or `7`. Clearing one field
keeps the others in place. Correct any highlighted field before saving.

**Once** defaults to tomorrow at 9:00 AM. **Remove it after it runs** starts
unticked, so the automation and its run stay in the list.

Under **Who runs it**, choose an agent and check its engine and model. For
**This chat**, Station uses the agent already assigned to the chat. At the
bottom, **Name** suggests a short name from the instructions. Type your own
or clear it to return to the suggestion. Renaming keeps the existing runs.

## Where results go

- **Its own chat.** The first run starts a conversation with the agent you
  pick, on that agent's engine. Later runs continue the same chat. When you
  come from a chat, that chat's agent is already picked.
- **This chat.** Available when you open **New automation** from a chat's
  Automations section. Each run adds a message to that chat.
- Existing output-file jobs, pull request watches, retry settings, and
  scheduler providers appear under **Also set** in Edit. Saving keeps them.

Each run in a chat is a message from Station, not from you. It names the
automation by the name you gave it and says when its last successful run
was, so recurring work can cover only what changed since. An automation's own
chat is titled with that name; one started before chats were named this way
takes the name at its next run, unless its title was changed. The chat's header
and its Inbox row are tagged **Automation**. Outside the phone layout, the
tag in the header opens the automation. The run uses the chat's normal
approval mode: if the agent needs your approval, the chat shows it under
needs-you, and the run waits for you.

The engines offered depend on your Station. A Station that does not advertise
chat automations uses its own engine and saves the output to a file.

A run that saves its output to a file has nobody to ask. If it needs a tool that
only you can allow, it stops, and the run is **Failed**. The automation's page
and your Inbox say what it wanted to do. Choose **Use its own chat** on the page:
from the next run, the automation asks you there. Its schedule, past runs and
output files stay. To change what it does instead, choose **Edit** in the page's
**⋯** menu.

## Project schedules

A schedule can belong to a Project. It is a Feature Preview: turn on
**Project schedules** in Settings → Advanced → Feature previews. Create one
from Project settings →
**Schedules** → **New schedule**, or approve one an agent proposed in a chat
(`propose_job` with the Project's id). Each run starts a new **Task** in that
Project for the Agent you pick, on that Agent's engine. The Task's first
message is the schedule's instructions, so the Session starts with the Task
brief like any Task. The Task belongs to the schedule's current owner and
acts for them, with their role in the Project. After a successful run, choose
**Open task**, then **Plan** → **Task memory** to read the run summary.
To read the answer, open the run’s chat under the Project in the sidebar.
Only people with access to that chat can read it. A scheduled run does
not automatically link the chat in **Work chats**.

On a personal Station, only the Station owner can set up or start a schedule.
A Project role alone gives no access to Automations. The schedule's owner
needs permission to start work in the Project when creating or approving a
schedule, editing it, enabling it or starting a run. Losing that permission
still lets the owner or Station operator disable or delete the schedule.

Where members have access to the scheduler, viewing the Project lets them
see its schedules and recorded runs. Older run records without a recorded
destination still require owner access. The Station operator can see Project
schedules and their current-format run history through the operator sign-in.

While the Project is paused or archived its schedules wait: Station does not
start a run, and **Run now** is refused. After **Resume**, a schedule that
came due while paused runs once, unless it is more than six hours late, in
which case that occurrence is recorded missed. A schedule's Project is set
when it is created and cannot change. Turning the preview off holds every
Project schedule the same way.

Station removes the Project before cleaning up its schedules and their
history. If deletion stops because the Project changed, the schedules stay
intact. If cleanup fails after deletion, any remaining schedules cannot run,
even after restart, and Station tries the cleanup again when it starts. If one
still remains, the Station operator can open **Automations**, find it under
**All automations** and choose **⋯ → Delete**.

## What a chat shows

A chat's **Automations** section lists everything that will act on it
later:

- automations that run in the chat,
- check-backs the agent scheduled (`schedule_wake_up`): one follow-up at most
  a day ahead, at most 3 waiting and 20 per hour per chat,
- automations the agent proposed (`propose_job`), waiting for your approval,
- GitHub Automation sources and rules the agent proposed
  (`propose_automation_source`, `propose_automation_rule`), waiting for you
  to confirm.

An approved chat-targeted proposal runs in its named chat. A Project proposal runs as a Task.

A GitHub source or rule proposal is a card that says, in Station's words,
what it watches, where the work goes, which agent it wakes, and with what limits.
A rule can start a Task or post to the chat that proposed it. On a personal
Station the chat must belong to the Station owner. Station checks again at
each run. If the chat is gone, belongs to someone else or its owner can't be
verified, the rule writes nothing and its row in Settings says why. For a signed
webhook source, ask the Station operator to [connect GitHub](https://github.com/kontourai/station/blob/main/docs/guides/inbound-webhooks.md)
after confirmation. Keep signing secrets out of chat.
On a rule card, check **Watches** for the repository and the event that
triggers the rule. It can be a completed workflow run, a new issue or a new
pull request. The card warns you if people outside the repository can start
an issue or pull request rule. Compare the event with the agent’s
**Conditions**. Choose **Decline** if anything is unclear or differs from
what you asked for.

What the agent wrote (its name for it, its conditions, its reason, and the
complete instructions a rule gives) is shown apart, under **Written by the
agent**. Open **Instructions the agent will be given** to read them in full.
If the chat had read content written by others, such as email, before the
agent proposed this or at any time since, the card says so first.
Confirming checks again that the agent's chat could still start that work,
and refuses if an Agent it names has moved, changed or been removed. **Confirm** creates it, and only the Station operator can confirm.
A confirmed source starts disabled and a confirmed rule starts observing: it
records what it would do but starts nothing. Tick **Turn it on now** to
enable the source, or set the rule live, in the same step. **Decline**
creates nothing. Proposals are meant to come only from a message you typed
into Station's chat. Work that an automation, another agent's result, the
CLI or another Station started is refused. Station works out which message
the agent is answering from the chat's state, and a known timing race
(a steer sent while another agent's result is starting) can let an agent's
continuation create a card. Nothing is created unless you confirm it, so
read each card before confirming. The fix is tracked in
[#4882](https://github.com/kontourai/station/issues/4882).

When a chat proposes a schedule, review the timing, destination and
instructions before you create it. **Edit first** opens the form with the
proposal filled in. You can approve it unchanged or choose **Create edited
copy** to save your changes and leave the original proposal open. **Not now**
closes the proposal without creating an automation.

## Run history

An automation's name in the list is a link to its page, where the **Runs**
card holds its history. With the keyboard, focus the name and press Enter. While
Station reads the history, the card shows a loading indicator. If the read
fails with no runs to show, it says **Couldn't load run history**; choose
**Retry**. Runs it already has stay in place under a note, **From 4:52 PM ·
Refresh**, or **Offline · from 4:52 PM** with no action while the device is
offline. This retries the history read in place; it does not run the automation
again. **Hasn’t run yet** means the read succeeded but found no runs.

## Failures, missed runs and turning off

- A run that fails is listed as failed and notifies you. The notice is generic;
  open Automations to see the jobs and runs you can access.
- After **5 runs in a row that didn't work** (failed, or ended with an
  outcome Station cannot tell), Station pauses the automation and notifies you
  once. Its row reads **Paused** with the flag **Paused itself after 5 runs
  that didn't work** until you resume it. Its page opens with a notice that
  says so and quotes the reason the runs shared (when they all ended the same
  way: "All 5 ended the same way: …"). When they ended in different ways it
  says that, and when Station has no reason to give it says each run lists what
  was recorded. When the engine is signed out the step is **Sign in to
  {engine}**; when the agent itself cannot run for another reason it offers
  that repair, such as enabling its engine, in Customize. **Resume** sits where
  **Pause** was. A run that retried counts once. A successful run resets the count, and
  so does resuming the automation.
- If Station was not running, or its computer was asleep, when a chat
  automation was due and it is more than **6 hours** late, that run is
  recorded as missed instead of running late.
- A run waits its turn in its chat. If it still hasn't started after **30
  minutes**, because the chat waits for your answer or is busy, Station takes it
  out and lists it as skipped, so runs don't pile up and then all start at once.
  That is not a failure: it sends no notice and doesn't count toward the 5 runs.
- When Station restarts during a run, for an update for example, the run reads
  **Interrupted**, with "Station restarted before you answered." when it had
  asked you something, or "Station restarted while this was running."
  Station never starts it again by itself. Open its chat and choose
  **Continue** to go on; the run is under way again, and then shows how it ended.
  Its chat stands under **Needs you** until you continue it, write something
  else there or mark it done; pausing or deleting the automation puts it away,
  too.
  An interrupted run is not a failure and doesn't count toward the 5 runs. A
  **Continue** that fails does. A run that has no chat sends you one notice.
- For an ordinary schedule that writes a file, Station stops waiting after
  **10 minutes**. If the run says **Outcome unknown**, check what happened
  before you run it again.
- Station never repeats a run that may already have reached the engine. If a
  run's outcome is unknown (Station could not record how the turn
  ended, or the turn worked longer than 30 minutes), the run says so; open the
  chat to check or stop the turn. The time a run waits for your answer doesn't count
  toward the 30 minutes. If a question stays open for more than 12 hours, the run
  ends as unknown, and the question still waits in the chat.

## Templates

With no automations yet, the page says what one is and offers four
templates, each with what it does and when: **Daily repo digest**, **Check
back on open work**, **Weekly dependency check** and **Stale pull requests**.
Templates only ask for work an agent can do with its workspace and tools. You
can also ask in any chat ("Every morning, tell me which tests failed
overnight"): the agent proposes an automation for you to approve.

## Limits

- An automation that runs in a chat cannot retry and cannot have a GitHub
  pull request monitor.
- An agent can create, change, run or delete an automation only in its own
  chat. A dedicated chat is your choice. To change or run an automation that
  runs in a chat, you must be able to send to that chat.
- On a personal Station, only the Station owner's automations run. Station
  can record an older automation with no creator as yours when you're alone
  on the Station. Otherwise check **Won't run** on the automation's page.
- An automation acts as its recorded owner. Editing it leaves that owner in
  place. Its Station tools act for the same person. A Project schedule starts
  a Task only while that person can start work in the Project.
- Only the automation's owner or an agent acting for them can normally
  manage it. On the host, the Station operator can also manage automations
  that don't run in a chat. You can pause or delete an automation marked
  **Won't run**. Take it over before you edit, resume or run it.
- While Automations is open, a brief message shows when a run starts.
  Station ignores the old `notifyStart` setting.
- GitHub rules can match a completed workflow run. Poll sources can also
  match new issues and pull requests with an additional preview.

See [the decision record](https://github.com/kontourai/station/blob/main/docs/decisions/automations-unify-schedules.md) for
the rules behind this behaviour.

## Trigger a rule when someone opens an issue or pull request

Ask your agent to propose a rule on a GitHub poll source. Tell it which
repository to watch, whose submissions to accept and what the Task should do.
If the agent proposes both a source and a rule, confirm the source first.
See [setup, rule examples and author permissions](#start-a-task-when-an-issue-or-pull-request-is-opened)
before turning it on.

## Keep a recurring GitHub workflow in one Task

A condition on `run.head_branch` matches only runs from the source
repository. GitHub gives the fork owner control of the fork's branch name,
so fork runs omit that field. Use `run.cross_repository` with the string
`"false"` to match runs known to come from the source repository, or
`run.head_repository_id` to match a known head repository ID. The base
`repository` condition ignores ASCII letter case. A source entered as
`Owner/Repo` now picks up runs from `owner/repo` too. A matching live rule
can start a Task when the action preview is on and the source grants it.
For isolated repairs, use GitHub's exact spelling in the source, the repair
profiles and the Project's Git origin.

If you key episodes on `run.head_branch` and your rule still matches fork
runs, each matching fork run attempt gets its own episode and can start an
action within the rule's rate limit. The recovery matcher cannot close
those episodes. A fork run named `main` cannot close the source repository's
`main` episode either.

With the **GitHub automation Tasks** feature preview enabled, a Station
operator can choose a standing Task for a GitHub workflow rule. Pick an
existing Task created by that rule for the same workflow and branch. Use
`station automation rules` to find the rule and
`station automation rule-update <rule-id> --file=<path>` to update it.
Keep its existing rule fields and set `episode.recurringTaskId` to the
Task ID in the rule file. The episode must already have a recovery matcher
in `episode.closeOn`.

Future episodes reuse that Task and start a fresh session under the existing
attempt and rate limits. The Task Overview shows **Workflow history** with
links to observed failures and the run that closed each episode. Open prior
agent sessions from **Workflow history**. When the next run is recorded,
**Previous Tasks** links earlier Tasks that Station can match to the same
rule and episode key. Use the Task status menu to mark it
**Done** after reviewing the outcome. A later failure can reopen it.
New episodes wait while the standing Task is in review or blocked. Mark the Task **Done** when that work is resolved. Canceled Tasks cannot reopen.

For triage rules where a green run is the completion criterion, also set
`episode.completeOnRecovery` to `true`. Station can then move a Task from
**In progress** or **Review** to **Done** after the episode closes and its
agent completes, provided there is no newer episode, open Task question,
review thread, or declared or kept pull request. Use manual
completion when the rule also owns remediation or review.

## Run a GitHub rule in steps and answer between them

With the **Automation steps** feature preview enabled (and **GitHub
automation Tasks**), a GitHub rule can run in two to four steps and wait for
your answer between them.

A rule in steps needs an Agent that runs on Station's own engine with a
model from an Ollama or Amazon Bedrock provider (**Customize → Providers**).
For that rule the Agent answers in text and cannot use tools: it can draft,
summarise and ask you something, and it cannot change files or run commands.

What reaches the model is the Agent's instructions, its model, and the Task
brief Station writes for every dispatched Task. Its tools, tool servers,
skills, memory and access to the Project's files do not. The
same Agent keeps all of them everywhere else: in a chat, on a schedule, and
in a rule without steps.

An Agent on any other engine (Claude Code, Codex and the rest), or one whose
model comes from another kind of provider, cannot run a rule in steps yet.
For an engine that can act, Station cannot yet show that a later step is
allowed nothing the first step was not, after a wait that may last days.
Those engines will be added one at a time.

Give each step a unique ID and its own instructions. Every step except the
last asks a question with one to four choices. At least one choice must
continue to the next step. The others can stop the run. The last step
finishes without asking a question.

Use this example as the `action` in a GitHub rule. Replace the Project and
Agent IDs with your own. The Agent drafts text for you to review. It cannot
post the reply to GitHub.

```json
{
  "kind": "dispatch-task",
  "projectId": "my-project",
  "agentId": "triage",
  "instructions": "Review the GitHub event in the Task brief.",
  "budget": { "maxTurns": 2, "maxTokens": 4000, "maxWallRuntimeMs": 120000 },
  "steps": [
    {
      "id": "summarize",
      "instructions": "Summarize the report and list any missing details.",
      "ask": {
        "question": "Draft a reply asking for more information?",
        "choices": [
          { "id": "yes", "label": "Draft reply", "next": "continue" },
          { "id": "no", "label": "Stop here", "next": "stop" }
        ]
      }
    },
    { "id": "draft", "instructions": "Draft a reply asking for the missing details." }
  ]
}
```

Set `budget.maxTurns` to at least the number of steps. Omit `approvalMode`
for a rule with steps. Save the complete rule with
`station automation rule-create --file=rule.json` or
`station automation rule-update <rule-id> --file=rule.json`. An Agent can
also propose a rule with steps. Its card shows them.

### Assign recurring triage to a team

Use the **GitHub automation observations**, **GitHub automation Tasks** and
**Automation steps** previews. Pick a shared Project and two different
people. The accountable owner needs permission to execute work. The reviewer
needs an account on this deployment and permission to approve work in that
Project. The team name labels the assignment. It grants no access.

Check that the reviewer can already open the Task and has management access
(`access:manage`) on this Station. Answering requires a current direct
sign-in on a deployment that can verify sessions. An operator token alone
cannot answer for the reviewer. Assigning someone does not share a Task,
chat or Project with them or send them a notification.

As a Project administrator, read `GET /api/projects/:slug/access`. Use the
local Project ID for `action.projectId`. Copy `scope.portableProjectId` and
each member's principal ID and current membership revision into
`action.responsibility` alongside the steps above. Replace all sample values.

```json
{
  "team": "Platform",
  "portableProjectId": "project-identity",
  "owner": { "principalId": "human:deployment:owner-id", "revision": 1 },
  "reviewer": { "principalId": "human:deployment:reviewer-id", "revision": 2 }
}
```

Have the operator save the full rule and inspect **Team and steps** under
**Settings → Advanced → GitHub automations** before going live. Enable the matching GitHub
source with a Task grant for that Project and Agent, then enable the rule.
Each matching delivery can start paid model work. The limits cover the
whole run, including later steps. Waiting costs no model turns. A retry
can incur a new provider charge. Redelivery of the same GitHub event does
not authorize another attempt.

Open **Details → Started by automation** for the assignment and limits at
launch, even after a transfer. Review the event, chat and answers together.
The Agent has no tool account. Ask it to flag missing evidence. Have a
person reproduce the issue, check related changes, obtain any needed
permission and verify the exact revision separately. Record the revision,
missing evidence and any disagreement on the Task before deciding whether
to mark it **Done**. Continuing a step only authorizes another text response.
Team rules cannot set `episode.completeOnRecovery` to true.

To pause, disable the rule. To transfer future work, check both memberships
again and replace the assignment with
`station automation rule-update <rule-id> --file=rule.json`. Re-enable the
rule after checking the new names and source grant. Changing either grant,
including removing and reinstating a member, can stop current work. On its
next check Station interrupts a running turn or closes the open question
and blocks the Task. A new reviewer cannot resume an old run. Inspect the
chat before deciding how to finish the work. If a start was interrupted
and its outcome is unknown, Station will not replay it. Retry only an
eligible episode after resolving the cause.

### Answer a step

When a step asks a question, the Task shows in **Needs you** with the question. Open
the Task and choose an answer under **Plan → Open questions** or
**Details → Started by automation**. By default the Station operator answers
in person, including through
`station automation answer-step <run-id> <wait-id> <choice-id>`.
With **Task Inbox actions** enabled, **Needs you** counts an open team
question for its signed-in reviewer on a device with management access.
An unassigned step goes to the operator. Open **Chats → View questions**
and choose **Review choices**. A Task can still need your attention for a
different question, a review or a failure. If questions are unavailable,
refresh **Chats** before relying on its count.

For a team rule only its signed-in reviewer can answer. Find the run id,
the question's wait id and the choice ids in
`automation.steps` on the Task's API read.

- Station checks the Agent when you save the rule, when a run starts and
  before each later step. A rule whose Agent does not qualify is refused,
  and the refusal says what a rule in steps needs.
- A run stays on the provider it started on. If that provider is edited,
  turned off or removed while the run waits, or the Agent is given another
  provider, the run stops: no turn is sent and no prompt leaves Station. To
  check, Station may read the model list of the provider the Agent has now.
- A rule in steps states no approval mode (`approvalMode`): its steps never
  ask for approval. A rule that states one is refused when you save it.
- All steps run in the same Task and chat, under the rule's one budget.
  Waiting for your answer does not use the time budget.
- If Station sees the same GitHub workflow run and attempt again while
  the question is open, the rule keeps one Task and one question. A GitHub
  rerun is a new attempt.
- Write each step's instructions so they stand on their own. If Station
  restarts while a run waits, the model is sent only the next step's
  instructions, not what it wrote in the step before. The chat still shows
  you the earlier steps.
- Only your answer starts the next step. The agent cannot answer for you.
- A run waits at one question for at most 7 days, counted from when the
  question appeared. If you answer **continue** while every automation slot
  is busy, the step starts when one is free, and the 7 days keep counting.
- Sending your own message in the Task's chat while it waits stops the run:
  the chat is yours from then on.
- If the chat's Session ended or was replaced while it waited, the next step
  is not sent and the run stops. Station does not send a step to any other
  Session.
- One rule can have 5 runs in steps open at once, and the Station 20. A run
  past that does not start; **Settings → Advanced → GitHub automations** says so on its
  episode, and you can retry it after answering or ending one.
- The Task keeps each answer: what was chosen, by whom and when.
- Changing the rule's steps, turning the rule off, or turning the preview
  off stops a run that is waiting. Editing the instructions keeps the
  question open. If you lower a limit to what the run has already used or
  less, Station closes the question on its next check. An answer sent
  before that check also triggers it. The chat shows why the run stopped
  and the Task moves to **Review**.
- Finished steps are not run again after a restart.

When a run in steps stops early, its Task shows in **Needs you**, and after
a failure its chat is marked **Blocked**. The Task does not show the reason
yet: Station keeps it with the run. It is one of these:

| Reason | What it means | What to do |
| --- | --- | --- |
| `step_engine_unsupported` | The rule's Agent cannot run steps: it is not on Station's own engine with a model from an Ollama or Amazon Bedrock provider, Station could not tell, or the provider the run started on was edited, turned off or removed. | Give the Agent such a model and retry the episode, or remove the steps. |
| `step_wait_ceiling` | Nobody answered within 7 days, or the next step could not start in that time. | Retry the episode if the work is still wanted. |
| `step_session_ended` | The Task's chat moved to another Session or its Session ended. | Start the work again. |
| `step_budget_exhausted` | The run reached its turn, token or working time limit before the next step. | Review the work in the Task. Raising the limit won't resume a failed run. If you still want the work, adjust the rule and retry an eligible episode. A retry can incur new model costs. |
| `step_mandate_damaged` | The steps stored with the run are not the steps the rule states. | Retry the episode; if it repeats, check the Station's data folder. |
| `step-wait-limit` | Too many runs in steps are open (5 for a rule, 20 for the Station). | Answer or end one, then retry. |

## Start a Task when an issue or pull request is opened

On a personal Station, open **Settings → Advanced → Feature previews**.
Enable **GitHub automation observations** and **GitHub new issue and pull
request triggers**. To start Tasks, also enable **GitHub automation Tasks**.
The new item preview is unavailable on hosted Stations.

The first poll sets a starting point and skips existing items. Opening a
draft pull request counts once. Without a stored credential, Station checks
each new item type at most once every 15 minutes.

A rule's trigger is its `match.type`:

| Trigger | `match.type` | Settings shows |
| --- | --- | --- |
| A workflow run finished | `github.workflow_run.completed` | Workflow run |
| An issue was opened | `github.issue.opened` | New issue |
| A pull request was opened | `github.pull_request.opened` | New pull request |
| The checks of a commit finished | `github.check_suite.completed` | Checks finished |
| A pull request got new commits | `github.pull_request.synchronize` | Pull request updated |
| A pull request was closed or merged | `github.pull_request.closed` | Pull request closed |
| A pull request was reopened | `github.pull_request.reopened` | Pull request reopened |
| A draft became ready for review | `github.pull_request.ready_for_review` | Pull request ready for review |

The last five need a signed webhook source; polling doesn't report them.

You can confirm an Agent’s proposal or create a rule from a file. Settings
shows the rules but has no rule editor. For the file, run
`station automation sources` and copy the ID of the GitHub poll source for
your repository. Replace `<source-id>`, `acme/widgets`, `<project-id>` and
`<agent-id>` below. Use a Project and Agent that the source grants
`dispatch-task`. Save the JSON and run
`station automation rule-create --file=<path>`. The rule starts in observe
mode and starts no Tasks until you set it live and enable the source.

```json
{
  "name": "Triage new issues",
  "sourceId": "<source-id>",
  "match": {
    "type": "github.issue.opened",
    "where": {
      "repository": "acme/widgets",
      "issue.author_association": ["OWNER", "MEMBER", "COLLABORATOR"]
    }
  },
  "action": {
    "kind": "dispatch-task",
    "projectId": "<project-id>",
    "agentId": "<agent-id>",
    "instructions": "Read the issue, check it is still open, and suggest labels and a first reply.",
    "budget": { "maxTurns": 4, "maxTokens": 200000, "maxWallRuntimeMs": 900000 }
  },
  "rateLimit": { "maxStartsPerHour": 6 }
}
```

For a pull request, set `match.type` to `github.pull_request.opened` and
use `pull_request.author_association` in `match.where` instead. Each
item starts at most one run, so an item rule takes no `episode`.

### What a rule can match

- **Both triggers:** `repository` and the author association.
- **Pull requests only:** `pull_request.draft`, `pull_request.base_ref`,
  `pull_request.cross_repository` (`"true"` for a pull request from a fork)
  and `pull_request.head_repository_id`.

Labels, the title, the body and the author's login are never part of the
event, so a rule cannot match them. Labels are left out on purpose: an issue
template can add labels for whoever opens the issue, so a label does not tell
you who wrote it. Only opening counts. Editing an item, marking it ready for
review, closing or merging it starts nothing. Station asks the Agent to check
the item's current state before acting.

### Authors from outside the repository

GitHub gives each author an association with the repository. `OWNER`,
`MEMBER` and `COLLABORATOR` are inside it. Any other value, such as
`CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR` or `NONE`, lets people outside the
repository start the rule. Such a rule:

- shows **Outside authors** on its row in **Settings → Advanced → GitHub automations**;
- must ask before each tool call, so it states no `approvalMode` or states
  `ask`, and any other approval mode is refused;
- marks the Task's chat as having read untrusted content before the Agent
  starts. If the mark can't be written, the Task is canceled and its delivery
  reads **Chat could not be marked untrusted**.

**Details → Started by automation** shows the item's repository, number,
link and author, and for a pull request whether it is a draft and from a fork.

The card for a proposed item rule says, in its warning style, who outside the
repository can start it, up to the rule's hourly limit. It says the Agent will
read what they wrote, in a chat that cannot be copied or read by another
chat's Agent.

An Agent can propose an item rule, but the proposal must name the author
association. A proposal without it is refused with the field to add. An
Agent's proposal never sets automatic approval.

### A Task an automation started stays in its chat

The Task's work continues only in the chat its rule started, because the
rule's approval and budget apply to that one conversation.

- **Continue with another agent**, **Reset agent context** and the engine
  choices are disabled, and say why.
- The Task's **Dispatch** button is disabled and says why. Its board card
  offers **Open Task** instead of **Start**.

A chat started by an automation rule stays its own: its work isn't copied
into another chat, Task or share link, and other chats' Agents can't read it.
These hold whether or not the preview is on:

- Fork, edit and resend, side chat, **Make this a Task**, **Add to Task**,
  **Save to Project** and **Put in Orbit** show as unavailable, with the
  reason. **Share** and **New chat from this message** are not offered.
  Station itself refuses a fork, an edit and resend, a side chat, a new Task,
  Add to Task and a share link if asked directly; **New chat from this
  message**, **Save to Project** and **Put in Orbit** are held back only in
  the app.
- Another chat's Agent can't read the chat, its basis or its digest, find
  its messages in a search or a knowledge search, see its activity in
  monitoring, wait on it, or send it work. An outside Agent connected to
  Station doesn't find it in search or in active work. In another session's
  Task brief, the chat shows with its state but without its last request.
  A coordinator chat is still told when it finishes, fails or needs you,
  without its title.
- The chat's own Agent, and the Agents of chats it started, can't send work
  into, interrupt, rename or delete another chat, except chats it started
  itself. Those chats are held with it. They can't schedule a job that runs
  outside the chat, run or turn on such a job, or ask for an independent
  review.
- The chat can't be continued on another Station.

You can still open, read and keep working in the chat yourself. It stays
held when it continues in a new session. A chat you start yourself from the
rule's Task is an ordinary chat.

Some things are not held: the chat's title and state in lists (including a
claim's note in Project activity), the names of its attachments and tools in
the chat's inventory, what its Agent writes to its
Task, Project memory, the library and notifications, your own export of the
chat, and a whole-home transfer.

The chat shows **Automation chat** in its header, its Details and on its
approval prompts, including the phone's approval sheet. The same note shows
where one of its approvals is answered away from the chat: the inbox row,
the attention card, the notification list and the request details. An
approval from a chat it started itself shows no note there, though the chat
is held.

This applies to every chat an automation rule started, whoever the rule lets
start it.

### Request cost

Each armed stream uses GitHub API requests on every look. A quiet look of one
stream costs 11 requests with a credential and 2 without. When new items fit
on the newest page, a look typically costs 13 requests for issues and 14 for
pull requests with a credential, or 4 and 5 without. A look never costs more
than 35 with a credential, or 7 without.

Without a credential, GitHub allows 60 requests an hour for the whole
address, so each new item stream waits at least 15 minutes between checks.
Give the source a credential that can read the repository's issues and,
for a pull request rule, its pull requests.

### Streams and what to do

In **Settings → Advanced → GitHub automations**, each GitHub source lists its streams:
workflow runs, new issues and new pull requests. Each stream shows its state,
when Station last looked and when it looks next, and reads **Overdue** once
the next look is more than one interval late. The list refreshes every minute
while it is on screen. A stream is armed only while a rule that is not off
uses it and the source grants that rule's action. A stream that is not armed
and has never looked is not listed, and a source that is off shows no
streams. The source's chip counts armed streams only: **Needs you** when one
needs you to act, **Needs a look** when one is limited, behind or unavailable,
**Working** when one looked completely, and otherwise the shared state, such
as **First look soon**.

| State | What it means | What to do |
| --- | --- | --- |
| Working | The last look was complete. | Nothing. |
| First look soon | Station hasn't looked yet. The first look starts from the newest item; earlier items start nothing. | Nothing. |
| No rule | No rule that is on uses this stream any more. | Nothing, or add a rule. |
| Waiting | An item is dated after this Station's clock. It is delivered once the clock reaches it. | Nothing. If it lasts, check the clock. |
| Behind | The last look ended before the newest item. The next look goes on from there. | Nothing. A credential helps it catch up. |
| Clock behind | An item was dated far after this Station's clock and was passed. | Set this computer's clock. |
| Rate limited | GitHub's request allowance is used up. Station waits until it resets, at the time shown. | Nothing, or give the source a credential. |
| No access | GitHub answered 403: the credential can't read the repository's issues or pull requests. | Give the credential read access to them. |
| Credential refused | GitHub refused the credential. | Replace the credential. |
| No credential | Station couldn't read the source's saved credential, so it sent nothing. | Check the source's saved secret. |
| Not found | GitHub answered 404: there is no such repository, or the credential can't see it. | Check the repository name and the credential's access. |
| Unavailable | GitHub couldn't be reached or answered with an error. | Nothing. Station tries again. |
| Stopped | The stream's saved place can't be read, or the repository was replaced. | Start it again from now. |

Station tells **Rate limited** from **No access** by GitHub's answer. A 429,
`x-ratelimit-remaining: 0` or a `retry-after` header means a rate limit. A
403 with none of those counts as a rate limit only when its message says so
(a secondary rate limit, or GitHub's older abuse-detection wording), and as
**No access** otherwise. An empty `retry-after` is no answer. Station waits at
most one hour for a reset, however long GitHub asks for. GitHub documents some
secondary limits only by their message, so Station may read a secondary limit
as **No access** if GitHub changes the message. The state follows GitHub's
last error in the look, so a refusal that a later request got past does not
stand.

**Start again from now** on a stopped stream asks first, then starts the
stream from the newest item. Items opened while it was stopped never start
runs. `station automation stream-reset <source-id> <issue|pull_request>` does
the same, and only the Station operator can do it, in person.

Delivery reasons in **Recent deliveries** read in words, for example
**Hourly start limit reached** or **Dated far after this Station's clock**.

### Going back to an older Station

An older Station refuses a configuration that names these triggers. Before
running one:

1. With **GitHub automation Tasks** and this preview both still on, delete
   every new issue and new pull request rule.
2. Let their runs settle. Pending runs are refused on the next scheduler
   tick; finish or stop any Task that is running or waiting.
3. Then turn the preview off and switch.

Turning the preview off first holds pending runs instead of settling them,
and the older Station stops at them.
