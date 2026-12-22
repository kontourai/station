# Houston: your personal agent

Houston is one chat you keep as your personal agent. You can hand it work,
leave, and pick it up again from your desktop or your phone. Station tells
Houston when your work needs you, fails or finishes, so it can check what
happened and bring you the result or the decision.

> The names Houston and Mission Control are working names, pending a
> trademark check. Station's routes and settings call it the *coordinator*.

## Set up Houston

Houston is a Station setting and starts off. Until it is on, Home has no
Houston section and chats offer no Houston action. Each wake is a model call,
so only the Station operator can turn it on.

1. In **Settings → Agent runs**, turn on **Coordinator chat**.
2. Open a chat.
3. Open the chat's **More** menu (the **⋯** sheet on a phone) and choose
   **Make this Houston**.

Home (Mission Control) now shows a **Houston** card with **Talk to Houston**,
which opens that chat. You have one Houston. If another chat already is,
the menu offers **Make this Houston instead**, which replaces it. **Stop using
as Houston** removes it. If you delete Houston's chat, you can choose another
without replacing anything.

On an engine that supports Station's tools (Station Control), Houston can
delegate work, read Sessions and Tasks, and message you. A running chat picks
up the tools on its next turn: Claude refreshes its own Session, while engines
that cannot refresh start a successor Session with the conversation carried
forward. The chat says when Houston restarted to pick up its tools. An ACP
agent receives them only if it supports HTTP MCP servers; Station records when
they were not delivered.

You can also choose a chat whose engine does not support tool servers. Houston
can still receive updates, but cannot act on Station. Its card and chat show
this limitation and suggest an engine that supports Station's tools. The notice
follows the engine's declared capability.

Houston acts with your normal permissions and approval mode, and asks you for
approvals as any chat does. Anything your Agent configures, including its own
auto-approvals, still applies.

When a client includes a snapshot of its current view, Houston can use it to
understand what you were looking at. The snapshot is recorded with that turn.
Houston checks current data and permissions when it follows up on anything
reported in the snapshot.

## Turn Houston off

Turning **Coordinator chat** off keeps which chat is your Houston, and turning
it back on restores it. While it is off, the chat works like any other chat. Station stops
recording coordinator wake items, sending wake messages and granting tools
through the coordinator role. Pending wake messages are dropped. The
app then shows no Houston controls; to remove your Houston, call
[`DELETE /api/orchestration/coordinator`](../reference/api.md#a-persons-coordinator-session)
as yourself, or turn the preview on, choose **Stop using as Houston**, and turn
it off again.

## When Houston is woken

Station sends Houston a short message from Station (not from you) when work
you can read:

- **needs you**: an approval or question is waiting;
- **failed**;
- **finished**.

The message names each Session. Houston should read the Session's output
before telling you anything, rather than trust the status.

Station keeps this from getting noisy:

| Limit | Value |
| --- | --- |
| Gathered before one message is sent | 30 seconds |
| Messages per hour | 12; anything past that waits for the next free slot |
| Sessions named in one message | 10, then a count of the rest |
| Items waiting at once | 100; newer ones still show in your Attention |
| An item already sent | not sent again for 7 days |

If Station can't hand a message over (Houston's chat is full, or something
failed), it tries again after 1 minute, then 5, then 15, then every hour. Each
try counts toward the hourly limit, and a restart keeps the schedule.

Houston's own turns don't wake it. Work it delegated itself doesn't wake it
when it finishes or fails, because that result already comes back to it
directly; if that work needs you, Houston is told. A message waits for
Houston's current turn to finish; it never interrupts it.

Station checks that you can read each Session when it prepares a message,
and again just before Houston's chat receives it. A message naming a Session
you can no longer read is not delivered; the rest go out in a new message. A
message that has waited more than 24 hours for Houston's chat is not delivered
at all. When you stop using a chat as Houston (or replace it), all messages
still waiting for that chat are withdrawn together.

## Working picture

Houston keeps a short picture of work in flight, waiting on you and recently
finished: up to 30 notes, one per conversation. It comes with Coordinator chat;
there is no separate switch. Home shows notes for conversations you can still
read. Houston maintains the notes, so check the underlying work for its current
state.

- **Replacing Houston:** the new Houston takes over your notes.
- **Removing Houston:** your notes are kept but hidden. Neither Home nor the
  former Houston can read them. Choose a Houston again and they come back.
- **Turning Coordinator chat off:** no note is read or written; turning it back
  on shows the same notes.
- Finished notes show for seven days and are removed when a later update is
  saved. Deleting a conversation removes its note.
- A note about work you can no longer read is hidden, and it is the first to go
  when the picture is full.

## Limits

- Requested stops, pairing requests and scheduler notices don't wake Houston.
  Only work that names a Session does.
- A message that is already being delivered can't be withdrawn.
- A hosted Station has no Houston.
- Houston doesn't keep a separate record of your Projects yet. It works from
  its own conversation and what it reads from Station.

See the [glossary](../glossary.md) entry *Coordinator Session* and the
[decision record](../decisions/personal-coordinator-session.md).
