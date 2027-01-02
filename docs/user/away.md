# Finish while I’m away

Handoff requires a Task started with **Dispatch** in the Project. The chat
that Dispatch opens is the lead. Linking an existing chat only adds a reference.

Your coordinator can check back as work progresses. Keep the computer
running. Each follow-up can spend model credits.

## Before leaving

1. On a personal Station, turn on **Coordinator chat** and **Project
   supervision** in **Settings → Advanced → Feature previews**. [Choose
   your coordinator](https://github.com/kontourai/station/blob/main/docs/user/houston.md#set-up-houston) in a separate chat. Use
   a chat whose agent can read Station Tasks.
2. Open a Task you are working on. In **Plan**, save the goal and a
   **Done when** or **Checklist** list. If a question blocks the handoff,
   choose **Answer questions** to return to the plan.
3. In **Details → Finish while I’m away**, review
   the goal, requirements, lead chat, coordinator and standing decisions.
   If supervision is already on, stop it before starting a new handoff.
4. Choose **Set limits**. Use the clock to choose 1, 4, 8 or 24 hours. Next to it, choose a limit
   of 1 to 12 follow-ups. The default is three over four hours. Confirm
   the goal and coordinator, then choose **Start handoff**.

Station needs an active Task in progress, in review or in verification,
a lead chat with an available workspace, and an owner who can use both
chats. This action is unavailable for Automation Tasks. The plan must fit
in 16,000 characters. A plan read failure or an open question holds the
handoff. Return to **Details** after resolving questions. If Station
couldn’t read the plan, choose **Reload plan**.

To let the coordinator follow later edits, expand **Follow plan changes**
and choose **Enable supervision**. This uses the latest plan. A handoff
uses the version you reviewed.

## What happens while you’re away

[Task supervision](https://github.com/kontourai/station/blob/main/docs/guides/agent-efficiency.md#retain-supervision-and-question-delivery)
checks for actionable progress. For example, when the lead finishes a
turn, Station can ask the coordinator to review the current work. The
coordinator uses its existing permissions. Starting the handoff leaves
Autopilot, approval rules and provider recovery settings unchanged.

Station checks the saved plan, Task, workspace and coordinator before
sending a follow-up. After a plan change or coordinator replacement, stop
follow-ups and review a new handoff. A pending approval or provider limit
can leave work waiting. A missing delivery confirmation calls for checking
the original chat before starting anything else.

## When you return

Open **Details → While you were away**. Station refreshes the report
when you return. If an agent or a person wrote a Task summary, it appears
first. The count shows how many follow-ups Station queued for this
handoff. A queued message can still be waiting for delivery. Expand
**Limits and activity** to see the deadline and earlier follow-ups.

Expand **Handed off** for the original plan, the latest observation and
shortcuts to **Open plan** and **Work chats**. Expand **Decisions** for
standing decisions. Choose **Answer questions** to resolve open questions.

Open the Task’s work chats to see what ran. With **Task review** enabled,
inspect **Verification evidence** in Details and open **Review** for the
results. For a fresh check, [ask a reviewer to try the requirements](task-acceptance.md).
Recheck missing or stale evidence against the current work. The
handoff itself never verifies requirements or closes the Task.

**Stop follow-ups** prevents new coordinator messages from this handoff.
The deadline and follow-up limits also apply only to those messages.
They place no cap on spending. Stop any running work in its own chat.
The last handoff stays visible after a reload and after Stop until you
replace it. If a limit was reached, choose **End handoff** first. Choose
**New handoff** to review the current plan. **Back to report** returns
to the saved handoff without sending anything.

Turning either required preview off hides the controls and
blocks delivery while it is off. Stop before disabling the previews if
you want the handoff to remain stopped when you re-enable them.
