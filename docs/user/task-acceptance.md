# Check a Task’s requirements

On a personal Station, you can ask a separate Agent to try a specific behavior
in the committed checkout. This works best for small, local checks. For example,
a command-line tool should reject a missing date and print the field name.

## Before you start

1. Turn on **Task review** in **Settings → Advanced → Feature previews**.
2. Assign the Task a lead Agent. Configure a different Codex Agent in the same
   Project and use an account allowed to start a review.
3. Save a list under **Done when** or **Checklist** in the Task plan. Each item
   should describe one observable result. Use up to 64 items of 500 characters
   each. If the plan is empty, Station uses the checklist in the Task description.
4. Commit your work. You need a clean Git checkout and an earlier base commit.

## Run a check

1. Open the Task’s **Details → Code review → Check requirements**.
2. Select up to eight lines and choose a reviewer. Open **How checks run** to
   confirm the commit, plan revision and command permissions.
3. Choose **Run check**. The reviewer receives the selected lines and can
   read the committed source. Provider charges may apply. The repository keeps
   the selected lines, commands and results, so leave out private information.

For a broader review of the committed changes, open **General code review**
and choose **Request review**.

Station starts a fresh read-only Session on a detached copy of the commit.
It does not send the implementing chat or carry over its approvals. The reviewer
is asked to run local commands with sample data. A check that needs installed
dependencies, write access, a signed-in browser, a device or a running deployment
may come back as **Not checked**.

## Inspect the result

Under **Details → Verification evidence**, the latest check shows the result
counts with failures first. Expand it to see each reason.
Each row identifies the original plan line, even if two lines had the same text.
Expand **Commands and revisions** to see the commands and exact commits.

- **Passed** means the reviewer reported the requested behavior.
- **Failed** means the reviewer reported a different result. Inspect the command
  and explanation before asking the lead Agent for a fix.
- **Not checked** means a prerequisite was missing or the reviewer could not
  supply a complete report for the requested commit and lines.

The commands and observations are the reviewer’s account. Station checks the
shape of the response and its commit and line references. It does not independently
attest the commands or establish which build ran on another host. Review commands
before running any yourself.

Open the checkout or **Check requirements** to load changes to the plan or
checkout. **Recheck** means Station cannot match the earlier result to the
current plan and commit. **Incomplete** means a reviewer did not finish.
Earlier attempts keep their original lines and commits.

After a fix, start a new check. If review data is unavailable, choose **Reload
review data**. If delivery is uncertain, **Retry request** reuses the original
request and commits. A check leaves the Task, checklist, gate decisions and
merge state alone.

Turn off **Task review** to hide the controls and prevent new requests. This
also hides ordinary Task reviews. It does not delete recorded evidence or undo
provider usage.
