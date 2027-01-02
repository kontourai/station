# Design: Chat composer & the agent-navigability principle

> **Reading status: interaction policy with dated design evidence.** Section 2
> records the 2026-07-26 audit; the sequencing and shipped-status statements
> belong to their recorded work. Section 4 below describes the current public
> HTTP entry points. Current control rendering and sending are owned by
> [ChatDockBody](../../src-ui/src/components/chat-dock/ChatDockBody.tsx) and
> [foreground dispatch](../../src-ui/src/lib/foregroundMessageDispatch.ts).
> The mobile product decisions remain binding; this document is not a fresh
> browser, accessibility, or native-device test result.

> Status: **composer hierarchy, the provider/model picker, prerequisite
> guidance, shortcuts, and final Settings polish shipped through archive#1354.**
> This is the contract for the chat composer/dock and for the principle it
> enforces. Revise this doc — not just the code — when direction changes.

## Suggested next prompt

When [Suggest next prompt](../user/settings.md) is on, an idle, writable
chat can show one follow-up from the latest completed reply. A sparkle and
muted text distinguish it from a draft. Keep the whole prompt readable,
including on phones. Tapping the text or pressing Tab or Right Arrow in
the empty field puts it in the focused draft. The usual send arrow sends
the visible prompt in one tap. Esc or the close button dismisses it for
that turn. Suggestions yield to typed text, attachments and quoted context.
A suggestion must read as the person's own message. When a reply's next step is
in the assistant's voice ("I can add a test"), show the engine's prediction
instead, or nothing.

## Agent & model in the composer toolbar

On phones, replies put draft actions in `+` and keep the Agent mark beside
the draft. `+` stays the only leading control while a chat opens or resolves.
Then it offers Attach, Saved drafts and Clear message only, because the
conversation's own actions are not yet available. The bar sits inset from the
screen's side edges but not its bottom, so above the keyboard the draft keeps
its two-line floor. An empty draft shows Mic. Typing or showing a suggested prompt replaces
it with Send. No empty Send slot remains. Hints stay to one line (**Write a message…**,
**Start typing…**, **Draft a follow-up…**, **Type a message…**), so the empty bar keeps one height as
the hint changes. The field grows as text wraps and scrolls internally once it reaches
30% of the available height, bounded between 88px and 160px. During a turn,
typing moves Stop above the draft beside Queue or Steer and makes room for Send.
The next-turn destination and conversation status stay above the box.

When a reply composer refuses a file type, the chip shows the filename and
**Not attached**, and the composer notice explains the refusal. The file stays
out of the draft's uploads and outgoing message. Remove the chip to dismiss its
reason.

The reply trigger opens Agent & model directly. Its accessible name keeps
the model when the phone bar only shows marks. On phones the Agent’s name
sits above search and models. Tap the name to see all Agents. When there are
two and the sheet has room, both names stay visible. If the sheet shrinks,
the pair stays in place until search needs the space. On larger screens
the names stay beside the models. Tap Effort or Run options to edit supported
settings. Autopilot and approvals appear when available. New chats use the
Agent & model setup panel beside Start. Touch targets stay at least 44px.

## Interaction stability and conversation continuity

For a memory-exhausted turn restored from history, the dock offers Continue
only when the conversation window reports that turn eligible. An older server
without that fact leaves the failure visible without the action. The server
checks eligibility again when Continue is requested.

Every conversation uses the chat dock's reading surface and header, including
conversations discovered in another coding app. A quiet "Started in Claude Code"
(or the observed app name) identifies origin. A task delegated to a paired
Station says "Task on" and that Station's name instead. Discovery is not
evidence of running work; history uses source-event time and remains separate
from active work.

Opening a conversation or typing does not migrate it. One compact
**Continue in Station** action sits with the origin (the dock title bar, a
phone's origin row, or the Activity header) and needs no message; its reason
when unavailable, or a conversation's own-folder choice with **Add a project
instead**, follows on one quiet line. The composer is the plain **Message…**
with **Send**: Send (or the configured Return shortcut, except during IME
composition) continues with the draft; Shift+Return adds a line. Either way the continuation opens
through the normal dock controller, and a draft, when there is one, goes to the
normal sender once. The original conversation
remains available in its original app. When the server reads the original as
still mid-turn (`attachedSourceActivity` is `active`), or refuses the
continuation for that reason, a caution row appears under the origin, at
the top of the content area rather than in the title bar's action slot:
"Still running in Claude Code. Continuing now forks it", with **Continue
anyway** and **Not now**; it is not a dialog. Focus moves to **Continue anyway**,
which the caution describes, and returns to **Continue in Station** on **Not
now** or when Continue anyway fails; the caution is a status announcement, so a
refusal of a stale read is heard too. Station offers no take-over: it cannot
stop the original app. A failed opening retains the reader and offers a
retry that does not create another continuation. Metadata is available through
an explicit Details action.

While a conversation's first load is in flight, an empty transcript shows a
quiet loading stage: the Station mark and one status line naming the read in
flight (**Opening conversation**, **Loading messages** or **Catching up**). A
load that lands within a fraction of a second paints nothing. Past six seconds the stage adds
**Taking longer than usual. Waiting on** the Station's name. A slow load offers
no **Start new chat**. If the check fails, **Resync** checks the chat again. Until a check succeeds, sending is
paused and the empty transcript does not invite a message. If no model is
connected, the offer to connect one still shows.
The recovery notice offers **Retry** when Resync is unavailable. **Start new chat**
carries the draft. A separate history failure has its own **Retry**. While the open read is pending, the composer
stays editable for a draft but runs nothing: Send, Enter and slash commands
wait, and with a draft Send says it can send once the chat opens
([stage](../../src-ui/src/components/conversation/ConversationLoadingStage.tsx),
[body](../../src-ui/src/components/conversation/ConversationBody.tsx)). Until
the composer's own code arrives, its placeholder has the composer's frame: one
compact skeleton row and the controls inside the same `.chat-input__capsule`,
in the phone's one-row bar (`data-phone-compact`) wherever the composer would
use it, so the transcript above does not move when the composer arrives
([ConversationComposer](../../src-ui/src/components/conversation/ConversationComposer.tsx)). A skill
shortcut follows the composer's rule: it runs a command only where the
composer could send, and otherwise says why in a toast
([registrar](../../src-ui/src/components/SkillShortcutRegistrar.tsx)).

Message action rows reserve their layout space. Hover and keyboard focus may
reveal controls, but must not change bubble size or the position of later messages.
**Details** (the header's Details control or ⌘I, in every layout, with or
without Chat workspace) opens short: what runs the chat, one line each for
Agents, origin and Chat inventory, then Setup, Usage and Work folded,
each with its main figure on its line. A folded figure reads only once Details
is open and reuses its section's own query. Work shows recorded outputs and observed file changes for a chat
on this Station; a chat on another Station keeps its work there. The separate
Chat inventory command and the compact inventory beside the transcript are
retired. Select **View details** on an item to read its authored
message, attachment metadata or safe tool result; the cue then reads **Hide
details** and a second press closes it. Recorded decisions and other
rows expose their metadata and link to the Session for surrounding context.
No input or result body is read until that row is selected. The compact answer
inspection remains a separate entry point.

For answers on the current Station, **Answer details and actions** on a
phone contains **Basis**. On desktop, the
settled answer's **Basis** chip stays visible. Both open Details' Work scoped to that answer
([#926 amendment](https://github.com/kontourai/station/issues/926#issuecomment-6273381066)).
It reads plain **Basis** for an unassessed answer, which is nearly every answer
today, and states that standing only in its accessible name. A notable standing
(policy met, assessed with gaps, or unresolved) adds Surface's own label, such as
**Basis · Policy met**
([owner decision](https://github.com/kontourai/station/issues/926#issuecomment-6281195632)).
The answer footer wraps when its controls need more space. In a narrow dock
or phone row, a long Surface label can end in an ellipsis after a whole
**Basis ·**. The full label stays in the chip's accessible name and tooltip.
The chip reads an answer's standing only after the answer has stayed on screen
for about 150ms, so a fling through history sends no read for answers it only
passes. It cancels a read that scrolls off screen unanswered, does not re-read a
standing it holds while it stays mounted, and refreshes on an assessment or
narrative update. A long
transcript unmounts far-off answers; one that returns is read again, because the
Basis read re-checks access for each new chip. Pending or failed, it stays
**Basis** and still opens.
During an authorized active-turn continuation wait, the composer accepts and
preserves a draft. While this tab sees the turn in flight (a chat reopened
mid-turn), Send steers or queues into that turn as it does in the tab that
started it. A wait with no turn in flight here keeps Send blocked behind Check
again until continuation is writable.
The shared popover shell opens toward the roomier viewport edge, including when
the dock is maximized. Slash commands, `/model` and `@` results all open
through one anchored popup outside the composer, so no composer clipping can cut
them off. The `@` list closes when the input loses focus (pressing inside the
list does not take focus) and reopens when focus returns with the caret in an
`@` query.

These menus follow the caret, read by the
[trigger detector](../../src-ui/src/lib/composerTrigger.ts). `@` opens for the
word at the caret anywhere in the draft, including after an opening bracket or
quote, but not inside a word such as an email address. `/` opens only for the
message's first word, because a command runs as the whole message; with text
after that word, choosing a command replaces the word and keeps the text.
`#` opens a pull request menu only while the Pull request references
preview is on (otherwise it stays text). Moving the
caret out of the word closes its list, and a word longer than 256 characters
is treated as pasted text. One
[ranking rule](../../src-ui/src/components/AutocompleteSelector.tsx) orders commands,
the `/model` list and the `@` menu's chats (title as the name, project as an
alias): whole name, name prefix, a word
in the name, anywhere in the name, letters in order from a word start, then
description words. Aliases count as names; ties keep a fixed order. `@` files
keep the order the Station's workspace index ranks them in. The lists
take Arrow keys, Enter and Tab from the textarea (Enter that ends an IME
composition stays with the IME), name the highlighted row through
`aria-activedescendant`, keep it on the same item while results refresh and
scroll it into view. A pointer press selects without moving focus.

`@` mentions a file or a chat (#6606) through one
[menu](../../src-ui/src/components/chat/MentionAutocomplete.tsx) with two
groups. **Files** lists the chat's Project folder, when it has one, as before.
**Chats** lists other chats a message can reference, with title, project and
recency. Its candidates come from the conversation inventory (the server's one
personal page of up to 100 chats), which also says whether each chat may be
referenced (`referenceEligibility`). The server's message search
(`/api/conversations/search`) adds chats found by what was said in them, below
the title matches. It covers the first 256 KiB of each message; an answer is
everything the agent wrote in that turn, whatever the engine reports as its
closing text (`wholeReply`). A hit shows only when the inventory lists that chat, and a
peer Station's hit is never offered
([candidates](../../src-ui/src/components/chat/chatMentionCandidates.ts)).
Nothing is read until `@` opens the menu. A chat with no Project folder gets the
Chats group alone. The open chat is not offered. A chat that cannot be added
(already referenced, the eight-reference limit, changed access) stays in the
list, disabled, with its reason as visible text; the highlight skips it. Where
the inventory marks every chat ineligible (a hosted Station), the Chats group
is hidden and `@` offers files only, or nothing. Files come first so `@` in a
coding chat still lands on a file; beside files, the Chats group appears once
it has a chat or a failure to show.

A chosen chat is written as the same `@[r:…]` token a drop from the inbox
writes, and sends the same link
([wire](../../src-ui/src/components/chat/composer-mention-wire.ts)). In the
draft it shows `↗` before its title, where a file shows `@`, and its chip
([chips](../../src-ui/src/components/chat/ComposerMentionChips.tsx)) opens that
chat on tap with a separate × that removes the reference. The chip shows the
full title over up to two lines. File and pull request chips still remove their token on tap.

The [`#` menu](../../src-ui/src/components/chat/PullRequestReferenceMenu.tsx)
belongs to the reply composer of a host chat in a Project. It lists the chat's
linked pull requests first, then the repository's recent ones, each group
ranked by the shared rule, at most 12 rows. 180 ms after typing stops, a
number neither list has is looked up and other text of two or more
characters is searched through the
[references route](../../src-server/routes/pull-requests/pull-request-routes.ts).
No repository, no provider, a refused read and the preview being off each
show a sentence instead of an empty list. A choice becomes a `#123` chip
(`!123` for a GitLab merge request, through `pullRequestWording`) whose token
keeps the provider, host, repository, URL and title; sending expands it to a
Markdown link, or to `owner/repo#123` (`group/repo!123`) text when the forge
reported no page. Choosing a pull request the chat does not link
offers **Link** through the conversation link store, which the pull requests
pane and Details read too.

Child transcripts use the chat pane. Its title becomes an ancestor breadcrumb while the dock controls stay visible. Back, Escape and system Back return to the parent; each child keeps its own reader. Engine tool results join their recorded call IDs in the shared tool rows. Live child-work state refreshes the reader and stops polling when the child settles.
A child reader names its parent above the transcript. A running engine child
with a reported steer target can receive text in its own bottom composer when
the operator can continue its parent conversation. The child's reported model
appears there. Read-only records keep their existing limits.
Instructions sent to that child are user messages in its transcript, not a
separate list: the instruction panel publishes Station's recorded
instructions and the one this device is sending
(`components/chat/childInstructionTimeline.ts`), and the transcript places
them. Engine transcripts carry no times, so a prompt the engine recorded with
the same text (Codex records a steer as the child's prompt) is the one proven
position. In recorded order, each instruction that was not refused claims the
first later such prompt and is drawn there once, in place of the engine's
copy; the child's task (the first prompt of a transcript read from its start)
is never claimed. An unclaimed instruction goes just before the next claimed
one, or after the last message. Each row carries the shared delivery note
(delivered, Not sent, May have reached the agent; the one being sent offers
Check and Discard) and names its sender or app only where they are not this
viewer on this app. Station pages instructions from the first one sent, so
**Show later instructions** sits after the transcript. A failed read of them
keeps its Retry beside the composer. A parent card's expanded subagent, which
has no transcript beside it, keeps the attributed **Station instructions to**
list.
While a child covers its parent, the parent retains its draft but publishes no
header controls or active-reader shortcuts.

The [working-chat focus owner](../../src-ui/src/hooks/useWorkingChatFocus.ts)
requests composer focus once after selection, when the conversation
and its textarea become writable. The request expires 60 seconds after selection,
allowing a slow remote open without retaining focus intent indefinitely. Moving
focus elsewhere, opening a dialog, or selecting another chat cancels it. A
read-only, missing-session, failed-open, or replay selection cancels it and moves
focus to the selected transcript when focus is still in the working-chat control
or on the page body.

## Starting and resuming work

The phone-width captures compare the baseline and redesigned controls in an
isolated sample home and light theme. They show appearance, not task
execution or native-shell qualification. Capture revisions and limits are in
[the media manifest](../learn/media.json).
The Before frames and the Project page's After frame are historical: they
predate the paperclip and mic added to the start composer and are not current
references for its attachment controls. The New chat After frame shows the
390px layout at `7f7c805189`, with its paperclip, mic, Agent & model picker
and **Start** in one control row. It predates the current rules for fitting the names.

| Surface | Before | After |
| --- | --- | --- |
| New chat | ![Baseline new chat](../learn/media/new-chat-start-before.png) | ![Redesigned new chat](../learn/media/new-chat-start-after.png) |
| Project page | ![Baseline Project page](../learn/media/project-start-before.png) | ![Project start composer](../learn/media/project-start-after.png) |

The three historical frames record #3490's redesign at the revisions in the
media manifest. Later Project identity marks, server run-location updates, Agent
grouping and Agent & model overrides are not pictured in them; they are not captures or visual qualification of the current
composer. Project Overview now uses the compact Home start composer and
offers a choice between a Chat and a Task.
The **⋯** they show held only **Use a visual skill**. Home still offers it;
New Chat offers it once a visual skill is installed. **Copy link to this draft** appears there only while
`prompt-links` is on.

The Project comparison captures also precede the shared Project Room and
Overview-first navigation. They retain their original revisions. Overview starts a direct Agent chat or helps shape a Task for the current
Project. Project Room speech is shared discussion. An explicit Agent request
starts Agent work there. Files holds source controls, while Workspace in
Project Settings controls where work starts.

Home, Project Overview and the chat dock share one start composer (`StartComposer`, driven in
the dock by `NewChatModal`). The composer has a compact Agent & model
control beside Start inside the message box. On compact Home, opening the box
reveals the tools and, when available, the location line at the bottom.
On a phone, new and ongoing chats share the **+** menu. **Attach files**
comes first when available, followed by the actions for that box. The
microphone stays beside **+**. On a computer, Attach, voice and More remain
separate. From 320px, the available tools, Agent & model and **Start**
normally fit in one row. Start keeps its whole label at the trailing edge.
Agent & model takes the room the others leave and
gives it up in order instead of wrapping. The model shows its short name
first: a label of the form `provider-or-route/model` reads as its model
("zai-coding-plan/GLM-5.4" is **GLM-5.4**), and the route stays in the
accessible name, the hover title and the panel's Model row. The route stays
in the label too when another model the list offers has the same name, because
it is then what tells them apart, and a label of any other form is not
shortened. A reply's Agent & model label, a phone chat's identity line
under its title and the lines under its answers read the same rule
([`shortModelLabel`](../../src-ui/src/utils/modelCapabilities.ts)) from the
same list. A provider's own name wins; an offered name that only repeats the
id is made readable (`scripted-long` is **Scripted Long**), and an id with a
tag, such as `harbor-helper:latest`, stays as it is (`modelOptionLabel`).
Where a list offers two routes of one connection to one model, each also shows
its route (**GLM 5.3 · zai**); two that differ in more than the route show their
whole id (`modelListLabels`). A name
that still does not fit ends in an ellipsis, never narrower than seven digit
widths in the current font (about the width of "GLM-5.4"); a shorter name shows
wherever it fits whole. In a narrow slot the control's own two gaps shrink first,
with a mouse as with a finger. Where less than that is left, the control is its marks
and caret alone, as the reply composer's is on a phone; the Agent and engine
marks, the Full access warning and the changed dot stay in every step. A new
chat leads with its Agent's name. A custom Agent keeps its initials and colour
as its mark. The model follows in quieter text on the same line.
As the space narrows, the effort drops out first, then the model. If the
Agent’s whole name no longer fits, its mark and the caret remain. A separate
engine mark stays beside the Agent when the two differ. With no Agent, the
person icon opens **Run settings**. **Choose agent** and **Choose a model** give way
to the marks when space is tight. If Start needs that choice, the prompt then
appears above the row. Both the accessible name and hover title
keep the full label. Open the button to see the whole selection and effort.
Each control keeps a 44px touch target.
With no workspace choice, the location line is the Station and the folder's
help button (No project's **i**), always on one line. A box with nothing to say
there, as on a project, has no such line; a notice then lies over its bottom
edge.
Only what cannot give width up moves the start actions, together, to a second
row: a removable chip (private memory, a visual skill, an added model), a
second start action, or **Sign in and start**. At 320px a second engine's mark
with the changed dot can also need it.
The **Chat workspace choice** preview adds a draft-only workspace chip to the
location line for Project chats on this Station, between the Station and the
folder. It opens on the Project's effective default.
The location line is one row of compact pickers: the Station and the workspace
choice are the same bare picker (`.choice-trigger` and its caret) and the
folder is plain words, in one size, weight, ink and baseline, each line
starting on the box's own text edge. The **Workspace** button names the current choice.
Its menu marks the selected option and explains why a separate copy is
unavailable when the Project cannot support one. Enter, Space or an arrow key
opens the menu. A 390px phone keeps the two choices on one
line; at 360px the Station takes a line and the workspace choice shares the
next with the folder.

Enter or Start counts from the moment the box is there. While Station is away
or still reads its Agents, models or Projects, the press is kept with the
message ([useKeptStart](../../src-ui/src/components/chat-start/useKeptStart.ts))
and carried out once, as soon as it can be:

- The button says Starting…. After a second it is a greyed **Start** of its
  usual width, and the box's last line says **Starts when Station is ready**,
  with **Cancel**, in place of where the chat runs. A device without a network
  says that it is the one offline. Nothing on the page moves. A read that fails
  meanwhile is made again.
- Another text, a press on any other choice in the box, Cancel or another
  Station ends the wait. The message stays an ordinary draft.
- If it turns out that this cannot start, the box says so. It starts only with
  the Agent the box named at the press: is that one gone or signed out, the box
  says which, and no other Agent gets the message. After ten minutes by
  the clock, or a reload, it says **Not started. Your message is kept.** with
  **Start now**. Files do not outlive a reload, so the box first names the ones
  that are gone; **Start without it** goes on without them. Each window starts
  only its own message: another one takes a message over only when no window
  answers for it any more.
- Leaving the page does not end the wait. The chat then starts in the
  background ([WaitingStarts](../../src-ui/src/components/home/WaitingStarts.tsx)):
  it appears in the list and a notice names it, and the page, the dock and the
  open chat stay as they are. The same holds when another chat was opened over
  Home meanwhile. Back on the page before that, the box still waits, with
  Cancel. If it could not start, a notice leads back to the message.

What is typed on Home, on a Project's page or in New chat survives a reload, a
crash and an update of Station
([useKeptText](../../src-ui/src/hooks/useKeptText.ts)). It is simply there again,
with its Project, Agent, model and permission, for the same person on the same
Station only ([textOwner](../../src-ui/src/lib/text-owner.ts)). Each Project's page and each tab has its own text. New
chat finds one written for no Project on a Project's page, too, and starts it
without a Project. A tab that is
loaded again gets its own back. Any other window gets only the last text written
in that place, within a day and only once no open window has it; older ones never
follow it. The text goes when the chat has started or it is deleted, and in any
case after a week. Files do not outlive the page: the
box names the ones that are gone, and does not start without them unasked. A
permission that is not allowed any more falls back to the usual approvals, and
the box says so. Without a confirmed sign-in nothing is written down.

No saved text is shortened: not here, not in a chat's own message box, not in
**Saved drafts**. If the device's storage has no room for one, the box says that a
reload would lose it, and every other saved text stays as it was. It leads to
**Saved drafts**, where each one can be deleted; then the text is stored by itself.

Unsent texts in chats and saved drafts belong to the person who wrote them, too.
An unsent text goes with its chat when that is deleted on this device. A chat that
is merely not listed or not found keeps it: it may only be out of reach.

What is typed between Start and the new chat's message box goes into that box
([typing-ahead](../../src-ui/src/lib/typing-ahead.ts)): an unseen field holds the
focus meanwhile, so a phone's keyboard stays open. If the chat does not start,
the text returns behind the message in the start composer. So it does after a
second of waiting, which makes the message an ordinary draft again.

The start box, the reply composer's capsule and the Project Room composer's
frame are one composer frame. Its border, corner radius (`--radius-xl`, which
a custom appearance's corner size sets for all three) and the field's focus
ring are defined once, in `index.css` under "The composer frame"; the ring
takes the global focus rule's colours and the field inside draws none. Two
things differ by host and stay with it: the fill (the capsule is a well in the
dock's panel, the start box and the room's frame cards on the page) and the
padding (one tight row; a three-line prompt; a field that grows). Controls
inside a frame take one corner (`--composer-control-radius`, the frame's
radius less its 4px step) at every width: a tool, Send, Stop, the send mode
and Start. The room's Send stays round, as the
[user guide](../user/getting-started.md) names it. A tool (attach, Talk, the
`+`, Drafts, Clear, More, the room's mention) is one look in all three, also
defined once in `index.css`: a bare 44px square in the muted ink that
brightens on one wash under the pointer; voice takes the same target, inks
and, at rest, the same bare ground, on its own round shape. The field reads at
the prose size (`--st-prose`; a reply follows the chat text size, and a phone
keeps the 16px floor). A notice about the draft (a refused file, where the
next turn runs, why Start waits, a room message that cannot send) is one type
size and line in the muted ink, with one error tone. Above, in or under the
frame it starts on the field's own text edge. The reply's line above its frame
("Next turn starts on …") sits in the status row, whose own inset
(`--chat-input-meta-inset`, the transcript's gutter on a phone) it takes back
off its padding. Each composer keeps its own spacing around a notice. The
reply and start
composers use the same Agent & model control (`ComposerRunControl`) and the
same order: tools at the leading edge, Agent & model and then the primary
action at the trailing edge.
[One browser test](../../src-ui/src/__tests__/composers-consistency.browser.test.tsx)
renders the reply, new-chat, Home and room composers together at 390px and
1440px in both themes and compares them, and
[another](../../src-ui/src/__tests__/composer-states.browser.test.tsx) renders
each composer empty, with one and five lines, focused, with a notice and with
a long model name at 360px, 390px and 1440px.
[A third](../../src-ui/src/__tests__/start-composer-phone-row.browser.test.tsx)
holds the start composer's one row at 320px, 360px, 390px, 525px and 1440px
for a short name, a route and model id and a 40-character name.
Choose **The folder** or **Separate copy** before starting. A separate copy is a
Git worktree and requires a Git commit. Where one is unavailable the menu says why
beside the choice; the line under the box says it only when a separate copy is
chosen or is the Project's default, or when the organization has locked the choice. A repository that
uses jj offers none: the worktree would have no `.jj`, so jj could not work in it.
When Station refuses the copy, because the folder has uncommitted changes, no
commit yet, or a repository that uses jj, the card in the chat says why and offers
**Start without a separate copy**, which sends the same message in the folder,
with **Retry** beside it. If the
Project's settings chose the worktree, the card names **Work in the folder** in
those settings and offers only **Retry**.
The **Start on several models** preview adds **Add model** in **Run settings** so
one request can start up to four chats in order. With **Chat workspace choice**
enabled, the draft needs **Separate copy** and a confirmed Git commit. Each accepted start must return a worktree receipt before Station
sends the next. Station
waits up to 30 seconds for a start. An unanswered start, Stop, or unmounting
the chat pane ends the sequence. Collapsing the dock keeps the sequence running.
Station links to a chat when its request has no confirmed result. The notice
reports a late receipt if it arrives before the request settles. The linked chat
shows later delivery updates. A definite refusal after the first worktree leaves its draft open
and lets the remaining starts continue. Added models must support any explicit
permissions pick. The same model can be chosen twice with different effort
options. The list and header name each compared chat's model while its tab is
open. Comparison membership stays in browser memory.

The **Send and start another** preview adds a second action to the dock's
start composer. It uses the same first send. Once Station accepts that send,
the draft clears and keeps the Project, Agent, models and effort. The desktop
composer regains focus. On a phone, the keyboard waits for a tap. Files and
context clear. Full access resets. Auto resets if any selected engine has a
more restrictive default. Ask first stays selected.
Starting stops dictation. The draft and receiving chat stay read-only until
the first answer, including files and context.
Ordinary Start and the background send share file staging and the send guard.
The receiving chat shows Starting while the background send owns its prompt.
Additional starts still depend on the worktree receipts.
If the dock is collapsed or the draft closes, a notice reports the result.
After dismissal, a refusal keeps the message in the chat's composer or a
notice if the composer has a newer draft. A late
acceptance clears the still-open draft when it holds the sent text.
The shortcut is Command+Shift+Enter on macOS and Ctrl+Shift+Enter elsewhere.

First-run Home uses
**Start your first conversation**. Station's one-sentence
note on what it found on this computer sits under that heading, and the Project
picker is in the message box's own bar, beside the Agent & model control and
Start (stacked, each 44 px high, at phone width). The location line is left out
there while no other Station can be chosen, because the note already names the
computer. When the Agent shown is an engine that is installed but not signed in, on
first-run Home, Start reads **Sign in and start**: it opens that engine's sign-in
and sends the message, kept in the field meanwhile, once the engine can run, to the Station, connection and account that were asked for.
When nothing is installed and nothing else can run chats, three engine cards
stand above the composer and hold the page's heading, so the composer has none
of its own (no heading, no lede, no Agent or model choice). Its Start is disabled
and says why beside itself ("Choose an engine above to start", tied to Start by
`aria-describedby`); the text field stays editable and keeps what is typed.
The dock's New chat, open beside those cards, does not ask a second time: it
leaves out its setup card and says "Choose an engine on Home to start". Where the
dock covers Home (a phone, full screen), or an Agent was picked in it, it keeps
the card.

With **Paired Station chats** on and no engine ready here, an eligible
connected Station gives the draft another way to start. **Choose an engine**
opens local setup. **Use** names the other Station, or offers a list when
several are connected. Choosing it checks the connection, then asks for an
Agent if none was chosen. The draft keeps its text and names the destination.
Home and the dock wait for a matching Agent and model there. **Use this Station**
returns to local setup. The dock still asks for a Project on the receiver or
an explicit choice to start without one.

In New chat, the heading includes the selected Project. **No project**
remains available. On Home, the message box starts compact while recent
work loads, then stays compact on established Home. Its Project picker
stays in the bar even when the box opens. While Home cannot yet
tell whether this is a first run (no Project or work is known), it shows one
placeholder for up to three seconds rather than a composer it may replace. If
the answer takes longer, the compact composer appears, and if someone starts
using it before Home confirms there is no prior work, Home keeps the composer
in place when an engine is already ready. Without a runnable Agent,
the draft stays editable while Home checks whether first-run setup is needed.
The first-run welcome still appears when needed and stays in place through
sign-in. An Agent explicitly chosen before the compact composer settles can
still offer **Sign in and start** without opening the welcome.

On the current Station, **Create project** in the Project picker opens the
standard Project form with **Start empty** selected. After creation, the draft
selects that Project and keeps its message and attachments. Canceling keeps the
previous Project. A draft targeting another Station uses that Station's existing
Project list.

**New chat** is not a dialog. It opens a draft in the chat dock's body, in place
of the chat on screen, in any dock region or placement (full screen on a phone):

- **Layout.** The heading includes the selected Project and a **start without
  a project** action. The composer is centered in the available space; in a
  short dock its heading, spacing and text box shrink so the Station line stays
  visible. **Runs on <Station>** opens the Station chooser when another
  permitted destination is available; choosing one continues to its Engine &
  model. On desktop, setup, repair and read errors scroll above the composer.
  On phones, the setup card keeps its actions together and the composer
  scrolls when both cannot fit.
- **Header.** The dock's title slot (and the phone header) reads **New chat**
  or **New Task**. The start composer's Project chip is the single owner of
  destination choice; dock headers have no project picker.
- **Fork.** **Fork from here** is not a draft. It opens a compact dialog with
  the same Agent and model choice as **Switch agent**
  ([`AgentModelChoice`](../../src-ui/src/components/chat-dock/AgentModelChoice.tsx),
  [dialog](../../src-ui/src/components/chat-dock/ConversationForkDialog.tsx)):
  the chat-ready Agents of the chat's workspace, the source Agent first and
  selected on the source turn's model, one line saying a new chat opens from
  here, and what carries over under **Details**. Closing the source chat
  dismisses its picker, including while it loads. A fork from the timeline
  returns to that timeline's live chat. **Cancel fork** also stops the local
  attempt while it is pending. Station can already have saved the fork at
  that point, and a retry of the same attempt can recover it. A refusal stays
  in the dialog so the same choice can retry. The fork keeps the source Project.
  **Regenerate** and **Edit and resend** fork before a message with that
  message's Agent, so they open no picker while it can run; the same dialog
  appears only when that fork fails or the Agent cannot run.
- **No empty pane.** An open desktop dock with no chat in its pane shows
  this draft itself, ready to type, instead of an empty "No chat open" card
  (#5592). If it loads while focus is elsewhere, such as in the Inbox search,
  it leaves focus there. When a link names an automation run, the resting
  desktop draft and the phone Chats list leave focus free for the run.
  Typing in the dock while the run loads keeps focus in the dock.
  Choosing **New chat** in the Inbox focuses the desktop
  draft unless focus has moved elsewhere by the time it loads. Dismissing a
  draft opened from that button returns focus to it if focus is not already
  elsewhere. Nothing is created until the draft is sent. Dismissing the dock's own draft folds
  the dock to its toolbar, since there is no chat behind it, also when the dock
  is open only because this device remembers it. Going to another page is not a
  dismissal: the dock's own draft stays, with its text and files, unless that
  page opens a chat or brings its own. With something in it, it also stays with the
  Project it was written for; an empty one follows the page, and a Project chosen
  in it moves it there. The dock also stays while a layout route
  is still loading (`App`'s `showAmbientChatDock`). A draft someone
  asked for (New chat, a Project or plugin request) puts the dock back as it
  was with its text kept: folded again if the draft unfolded it, else open on
  the chat behind it or the dock's own draft. A chat that was picked but
  could not be opened keeps its recovery prompt in its place, and a session
  a link names (a notification, or an older Activity link) opens its reader:
  the dock does not open its own draft while that session is on its way in.
  An idle, visible full-screen desktop layout uses the same draft in its
  Project. Its resting draft takes no Back entry and Escape leaves it in
  place. It cannot fold the separate dock. A hidden layout waits until it
  is shown. The draft owns setup when no Agents are available. Phones
  open the Chats list first
  ([`ChatDock`](../../src-ui/src/components/chat-dock/ChatDock.tsx),
  [`ChatDockContentArea`](../../src-ui/src/components/chat-dock/ChatDockContentArea.tsx)).
- **Leaving.** Escape, Back or **Cancel return** dismisses an explicitly
  opened draft and hands back its text. On a phone this restores the dock size the
  draft replaced; elsewhere it folds a dock the draft unfolded, unless the person
  has folded and reopened it since. Start closes it as started before
  navigating, opening the chat at the size the dock had, as `focusSession`
  does. Going to another chat (tab, inbox, toast, `?chat=`, history),
  compared by chat identity, leaves the draft and keeps the dock as that
  navigation set it. Back uses a history entry held only while the draft is on
  screen; collapsing releases it in place (not by travelling back, which could
  cancel a concurrent navigation, #2414), which can cost one extra Back press.
  A change to only the address fragment (a chat message link, a prompt link, a
  same-page link) is not leaving the draft: it stays on screen with its text.
- **Persistence.** Collapsing the dock keeps the draft mounted but hidden, so
  text, files, chips and setup return survive and it never restarts itself.
  A plain New chat while a draft is open focuses it; a request carrying a
  prompt, files, choices, a hand-off or a Task replaces it, except one that asks
  to fill only an empty draft (Customize's Ask Station to set something up, a
  help menu prompt while the Assistant can't start, and
  a [prompt link](../user/settings.md#feature-previews)): the
  pane that takes it looks at its own draft, text and attachments both, fills an
  empty one and otherwise focuses the draft, keeps it and tells the sender, so
  a prompt link can say its text was not used. Text a draft
  held when it closed without starting opens the next plain New chat for the
  same Project: the one it was for when it closed (a Project
  picked inside the draft moves it), or none; a draft a sender opened hands
  its text back to that sender instead. The text lives as long as the dock
  does: switching Station or signing out remounts the dock and drops it, and
  it is never sent by itself. Idle auto-hide
  waits while a draft is open.
- **Covered chat.** It stays mounted, hidden and inert, takes no dropped files
  (the whole draft takes them), and does not count as on screen for turn
  notifications.
- **Focus.** A plain New chat draft on desktop normally focuses its input.
  On a cold start, New chat and an empty Project Overview wait for the launch
  dialog to close. They focus the draft only if focus is still on the page
  body. Someone who already tabbed to another control keeps their place.
  On a phone, opening an empty Project leaves the keyboard closed until
  the person taps the field or chooses a start action.
  If a menu already holds focus, this autofocus leaves it there instead, including
  when revealing the dock mounts its resting draft. Dismissal returns focus to
  the control that opened the draft,
  else the chat composer. After Start the new chat's composer takes focus and
  regains it across its loading disables until the chat is writable, unless
  the person moves focus or clicks away (a window switch does not count).
- **Start on Home or a Project during an outage**: the message stays in its
  field and starts by itself once the Station is back, as any Start pressed
  before Station is ready does (above). A message
  sent in an open chat waits there as **Sends when connected**.

The Project page opens on Overview and keeps its shared Project Room separate
from direct Agent conversations. The shared Agent & model control sits
inside the composer beside Start, with the overflow for visual skills once
one is installed. The Agent list retains each Agent's repair action: a row that cannot start is
dimmed and disabled with its one fixing button, and shows a state badge only
when it has no fix of its own; a ready row shows none. Custom Agents keep a
short purpose. The engine that runs an Agent
reads as a quiet pill right after its name, not on a line of its own. A row does not repeat what the list already states: the Station every row runs on, an engine name that is only
the Agent's name plus a qualifier (the row keeps the qualifier), or "Model not
reported": a row with a model catalog but no reported model offers **Choose
model**, and one with neither shows no model control. A row that cannot start
keeps its Model control, so a choice made before its repair carries through it.
The Model picker offers search, Favorites, Recent and provider collections.
For a coding app, the picker and `/model` offer only that app’s models.
Favorites and Recent follow the app being browsed. Choose a different app
by name to see its models. The highlight follows the list you are viewing.
A check stays beside the Agent in use and beside its model when visible.
If a search matches another app, the link below the message opens its list
and keeps the search. Browsing alone leaves the chat unchanged.
An Agent you created can still use compatible engines.
Filter by capability and adjust the current model's supported settings beside
the list; on phones, **Models** and **Settings** are separate views. Effort and
speed remain separate controls. Speed uses reported tier ids and names, so a
runtime can offer Standard, Fast, Ultrafast or another supported tier.
Reviewed canonical model identities still own grouping across provider routes;
similar names do not establish equivalence.

Agent choices are grouped as **Station**, **Coding apps** (with “Work on code in a
folder” once beside that heading), and **My agents**;
recent use orders rows inside their group. Bundled engine and model marks identify
known brands. Selecting a model closes the picker; runtime changes keep it open.
Home and New Chat share its menu
controller; `/model` shares filtering, availability and choice memory with the popup.

Reopening or refreshing a chat keeps the model you chose for it until a confirmed
model list shows it is gone. While that list is being read, Send waits for it. If
the read fails, the engine could give only part of its list, or two connections
offer the same model, the choice stays and the engine decides when the message is
sent. One line above the draft says what happened: "Couldn’t check the model list.
Your choice is kept." when the list could not confirm the choice, or which model
is no longer offered and what the next message uses. That line stays until a turn
starts or another model is picked, including after a reload.

With **Stage chat Agent changes** enabled, choose an Agent and review what
will carry over. The composer shows the destination engine and requested model
for the next message. The Model picker uses the staged Agent's bound engine connection. A Station
Agent uses its configured model defaults for this Send.
Choose the original Agent or **Undo** to restore the current composer settings.
The transcript and current Session remain in place until Send.

Send starts a fresh Session with recent authorized conversation text and the
draft as its first message. The selected connection and source Session are
checked again at dispatch. Busy or queued work is resolved before switching.
A refused send leaves the draft and attachments in the composer. If delivery is
unconfirmed, **Retry Send** uses the same request. After reload, Station
automatically checks that attempt in the background before offering **Retry Send**
or **Withdraw Send**, falling back to **Check status** only if background checks
cannot confirm it. Station retains the exact request
in browser storage under the verified Station and person. If the retained
request expires before Station reserves it, **Withdraw Send** fences that request
and leaves the draft in the composer.
Attachments whose bytes are unavailable can be reattached to the draft.
A queued approval choice must settle before switching Agents.

A dedicated engine-default coding Agent offers the models on its own connection.
Use **Agent** to switch coding engines. Compatible engine overrides remain
available for general-purpose Agent profiles.

When this preview is off, the immediate handoff works as described below.

Choosing another engine is a conversation override of the selected Agent's
execution binding. It retains the authored profile rather than substituting the
coding app's default profile, and does not edit saved Agent defaults. Known
capability incompatibilities remain visible with a refusal reason; live resource
and adapter delivery checks still decide admission. In an existing conversation,
changing or resetting the engine opens a compact **Switch engine** (or
**Switch agent**) picker, the same Agent and model choice **Fork from here**
uses; on a phone it replaces Agent & model. Its one action
switches now, sending the composer's draft as the first turn, prepared like
any send (mentions, quotes and the size limit), or, with no draft, a fixed
catch-up turn (the route starts the target Session with a real turn, so
nothing is switched without one); attachments are never carried and stay in
the composer. A busy current agent is refused with a reason saying to wait. A retried earlier request leaves a newer
draft in the composer. The first message (including the exact catch-up text)
and what carries over and resets are under **Details**. There the picker lists
only the other engines this client can start (an unready or incompatible one is
left out rather than shown with a refusal), lists none when the conversation's
open resolution does not allow changes (read-only, unverified, busy on the
server or still resolving), and shows them disabled with the reason while a
turn, queued message or pending check blocks the switch; the handoff's
**Switch to …** action is disabled for the same reasons ([entry
point](../../src-ui/src/components/chat-dock/ChatDockBody.tsx),
[dialog](../../src-ui/src/components/chat-dock/ConversationHandoffDialog.tsx)).
An idle chat whose saved engine was removed keeps its transcript readable and
offers **Continue with another agent** to callers allowed to continue. A first
handoff to a different Agent starts a fresh Session in the same Conversation
with a bounded excerpt from the transcript, even if both Agents use the same
connection. Returning to an earlier Session of the selected Agent can resume
its engine context when Station verifies the original binding and engine
support.

The reply composer opens **Agent & model** directly. Browse agents and their
provider sections, or open **Favorites** to find favorites and recent models
from every agent. A provider section reads as its connection's name (for
example **Bedrock · Prod**), and a provider the agent can't use is not listed.
Outside the Chat workspace preview the picker always offers the reset, so the
same model chosen on another provider can return to the default. Up to 768px wide
or on a touch screen, picker controls keep 44px touch targets, including the
wider layout used between 560 and 768px. Selecting a model on this chat's route
keeps the picker open.
A different route asks for confirmation in the footer. **Details** opens the
handoff dialog with the selected target. When a turn or queued message blocks
the switch, the choice shows the reason.

New chat and the handoff dialog use the existing model picker. Handoff runtime
settings stay with the exact request when a lost response requires a safe retry.
On an engine override, **Use Agent defaults** returns to the authored engine and
model through that handoff when the switch is open. The reset is in the picker
only; the composer has no reset control of its own. The picker leaves it out
when the open resolution denies changes. While the reset is
temporarily blocked (a turn running, or queued or offline messages unresolved,
still being checked or with their state unavailable) it stays in the picker,
disabled, with the reason as text. It never falls
back to a model-only reset that would leave the engine override in place. In a
new-start
picker, resetting also clears an explicit Station choice, restoring configured
placement defaults rather than leaving a remote destination without its verified
binding. An explicit This Station choice is carried independently of engine
selection, including for a plain Agent whose Project has a remote default.

The Station choice scopes remote engine discovery. A remote counterpart must
have the same Agent ID and receiver-computed definition fingerprint; names do
not establish equivalence. The fingerprint covers the authored definition and
referenced resource IDs, including which tool servers were reviewed and the
Agent's approval rules. Each Station assigns its own installation IDs to
reviewed tool servers. Those IDs stay out of the comparison. The receiver
checks its own reviewed installation when it resolves the tools. Replacing
a server still requires local review. Older hosts that include installation
IDs can report a mismatch until both Stations are updated. An
unverified counterpart or failed inventory read stays an explicit gap. Selecting
a paired route starts a new foreground conversation when the Paired Station
chats preview is enabled; its Project is explicitly selected from that Station.
The existing task launcher and portable Project consent remain the path for
SSH and when that preview is off. Neither route relocates an existing conversation. Runtime and native-device execution
of these routes require separate evidence from the source and controlled tests.

Established Home has a screen-reader page title and no visible composer
heading. The first-run welcome normally says **Start your first conversation**.
It lists the coding engines Station found and the step each needs (sign in,
add, or none), with links to change a saved default for new chats, add a
Project and connect something else. When an engine choice must come first,
**Pick what will do the work** heads the page and the links let you check
again or see all supported engines. The inline composer starts the conversation.
Home leaves out the board of work during the welcome. Loading and failed
reads otherwise keep their place on the board.

The **Runs on <Station>** control names where this start runs: the explicit
Station choice, else the Project's saved default environment, else the
answering Station. That one is called by the name its operator gave it, else its
computer's own (`computerName`), as on every other surface. When the server reports another Station
this caller may run on, it opens a **Where this work runs** list with
the current Station marked. The list offers only what the task launcher
accepts. A failed Station-list read keeps the chooser reachable, with an
access/version explanation and a **Retry** action. A saved SSH route takes
precedence over a direct peer connection. If the SSH list fails to load,
the picker withholds paired destinations until it can check their routes.
The list uses one shared rule set: a verified SSH environment when no
Project is selected (a Project is never placed over SSH), or a paired Station
the caller may list whose credential holds `orchestration:operate`. An
offered Station that cannot take work right now stays listed but disabled,
with a status chip and the reason when available. A paired Station shows
**Online** for a matching public handshake, **Recovering**, **Unreachable**,
**Unconfirmed** or **Identity changed**. An
SSH environment with a verified folder stays selectable after **Stop**,
a lost connection, a failed attempt or a Station restart. Its note reads
**Disconnected · reconnects when used**. The
[forwarder](../../src-server/services/remote-stations/remote-station-forwarder.ts)
reconnects when resolving work there. You can also choose **Resume** on
the Computers page. Multiple SSH entries for the same Station make the
destination ambiguous. The picker omits that Station until only one entry
remains. The [Task launcher](../../src-ui/src/components/chat-dock/useFleetPlacement.ts)
checks the profile, Station identity, host and verified folder again at
send time. A changed destination blocks submission and preserves the draft.

The server keeps each paired Station's last handshake answer and returns it with
`GET /api/environments/peers` without waiting on a probe
([peer readiness](../../src-server/services/peers/peer-readiness-service.ts));
each read refreshes stale answers in the background, and the open list re-reads
every 5 seconds. A stale or future-dated success is omitted during refresh.
While refreshing an old success the list shows **Checking…**. Missing
readiness shows **Not checked** and the peer stays choosable. The task launcher
offers **Connect a Station for this task** only when the sender confirms that
this sign-in can request access. The current choice is never hidden. A caller
whose authority observation reports a grant without `orchestration:operate`
is offered This Station only; any failed read of the observation (an older
Station without it, a refusal, a server error or an unreadable body) hides
nothing, since starting the task still needs `orchestration:operate` and the
launcher and the server refuse what is not allowed. It only chooses the destination: This Station
closes the list, and another Station continues into that Station's Engine &
model picker, because a remote route needs a verified engine there. **Start**
then opens the task launcher with the message, Project, Agent and selection
when Paired Station chats is off or the destination uses SSH,
retaining portable Project/resource admission and the explicit no-fallback
refusals; **Run task** starts a task and does not place or migrate a
foreground chat on a peer. Once the task is accepted the composer closes
and the dock shows **Task started on <Station>.** The dock and the start
composer share one **Open task** action. It opens the sender’s Activity
record for a peer and the local child Session for a local run. If a remote
dispatch returns no sender record, the confirmation has no link. With
Paired Station chats off, a peer record shows read-only task output through
the sender’s authorized events API. With the preview on, Chat checks the
receiver’s conversation and the current connection before offering a reply.
The composer sends through that connection and lets you draft while a turn
is running. Reply access alone grants neither Stop nor approval controls.

**Connect a Station for this task** keeps the
task draft, chosen Station and Project resource while setup opens; returning
refreshes discovery and still requires an explicit **Run task** action.
Editing the task message updates the originating draft, so Cancel retains
those edits. A successful launch clears only the text submitted; newly typed
text stays. Remote task submission and Escape do not submit or dismiss the
underlying foreground composer. Before the Station reads answer, the
control is plain text. With the **Station Fleet** preview enabled, the
chooser opens even with only the current Station. **Manage fleet** opens
**Fleet** with a **Return to New Chat** action that restores the draft.
The Station menu uses the same handoff for a visible Home draft once its
Project is known. If an open chat hides Home, Station keeps the draft text
under the same verified sign-in without replacing that chat. For a hidden
draft with attachments, close the dock first.
Without the preview, a successful read with no alternatives leaves the
control as plain text. Prepared visual skills and coding-context drafts keep their
existing chat-only path.

### Paired Station foreground chats

The `paired-station-chats` Feature Preview is off by default and offered only
on personal hosts. [Peer chat routes](../../src-server/routes/environments/peer-chat-routes.ts)
own its server branch. Every read and write rechecks the preview and source
request authority. The existing `access:manage` peer-family boundary and the
agent-origin refusal prevent a delegated agent from using another Station’s
saved credential for an onward hop. The enumerated mutations in the shared
[tunnel policy](../../src-server/routes/environments/peer-chat-policy.ts) admit
the operator and the owner's own devices with
[owner-device standing](../security/remote-access-threat-model.md#owner-device-standing-2026-11-02);
every other peer-family write stays operator-only. The receiver still applies its credential,
Project, engine, approval and full-access checks.

New Chat reads the receiver’s Projects through that bridge. It never sends the
source Project’s slug as a receiver selection. This is an explicit foreground
chat under the existing personal-peer grant, not portable Task placement;
portable Project offers retain their existing separate consent. The bridge
allows bounded conversation, request, media and catalog reads, live events,
typed foreground sends, inbox changes, Stop, steering and request decisions.
Files are restored from a checkpoint on the Station that runs the chat. The
bridge confirms the saved environment identity,
forwards only the saved peer credential, refuses redirects, withholds results
after authority or credential rotation, and publishes no remote cookies.

The normal dock uses [ConversationBody](../../src-ui/src/components/conversation/ConversationBody.tsx)
for host, direct and relayed chats. A monitor icon and name identify the paired
Station in the header. Message rows omit that repeated attribution. The modal leases the selected connection until
the new tab takes ownership. Its versioned binding pins Station, principal and
route lineage; pairing a direct route later cannot silently switch an existing
relay chat's owner. New chats prefer a verified direct connection.

The shared controller binds transcript, media, stats, inbox, steering, current-turn
Stop and approval answers to that connection. Approval inspection proofs bind
the request URL, content and authority; unsupported trust choices stay unavailable.
The approval picker reads that Station's managed ceiling, not the host's. Server
enforcement still applies when its summary cannot be read. A failed Stop stays
visible and retryable; a failed Task stop keeps the confirmation open.
Full access, arbitrary folders, remote mentions, offline copies/replay, personal
defaults and local skill/workspace integrations are unavailable on relayed chats.
A relayed chat uses the receiver’s Project list. Project details, Project
approval defaults and live rewind are unavailable over this route. Direct
and relayed chats omit the sender’s **Basis** action because it looks up
answers on the sender.

The start model picker opens the shared Agent & model surface. Its **On**
control lists eligible Stations. On a paired Station the picker reads the
matching Agent's verified remote catalog. When adding a model to a
several-model start, the picker stays open for any required effort choice and
keeps the add action in the footer.

### Continuing a chat on a paired Station

The Agent handoff picker ([ConversationHandoffDialog](../../src-ui/src/components/chat-dock/ConversationHandoffDialog.tsx))
offers paired Stations when the preview is on, this Station advertises
`conversationStationHandoff` and the caller is offered one. The chat must be
this Station's own. [ConversationStationHandoff](../../src-ui/src/components/chat-dock/ConversationStationHandoff.tsx)
keeps the Agent, which that Station must have under the same definition
fingerprint, and offers its verified engines and its own Projects. The shared
picker carries the chosen model and options to the first turn, including after
a retry of an unconfirmed handoff. Nothing is inferred from the source
Project's slug.

A conversation identity does not cross Stations. The source's
[handoff route](../../src-server/routes/environments/peer-chat-routes.ts) reads the
history with the caller's authority, through the lineage and text projection an
Agent/engine handoff seeds from
(`ConversationLineage.readConversationCarriedMessages`). It sends that history,
bounded, to the receiver's [import](../../src-server/routes/chat/conversations.ts),
which saves it as a fork context. Only an authenticated paired Station may
import, and the receiver names it from that credential. That Station's first
`/chat` start and every later continuation and handoff seed from it, and it
discloses what the sender left out. The copied rows carry `importedFrom`;
`transcriptSeedSource` quotes every such row, so each seed and the target
Agent's memory copy quote each carried line, and shortening keeps whole quoted
lines. Its transcript views show them as ordinary rows; the tunnel admits no
conversation-messages read. A peer added by hand with a person's device
credential is refused with `peer_conversation_handoff_pairing_required`, and
the picker asks to pair it as a Station. A relayed tab
therefore shows messages from the handoff on, and the source chat keeps the
earlier ones. The source conversation is left as it was.

Recovery matches the Agent handoff. The request is kept in session storage under
one key until a definite answer, and the receiver answers a repeated key with the
conversation it created. The picker reads Projects through the peer connection
that imports the chat. The dock binds the imported id to that same peer, even
if this browser also has a direct Device sign-in. The first turn goes through
the tab's durable sender and the relay `chat` leaf.

With **Parallel worktree changes** enabled on the source and **Paired Station
chats** on both Stations, choose **Review last turn’s patch**. Read the diff,
check for private data and select **Include patch as context**. Review reads
the captured baseline and settle snapshots for the latest completed turn.
Changes between snapshots can include somebody else's edits. The preview
does not capture later changes or prove which process edited a file.

Station binds approval to the displayed patch, conversation, selected Project
and peer. A changed source requires fresh review unless the receiver already
accepted that exact request. An older receiver gets no patch bytes.
The [shareability check](../../src-server/services/peers/peer-handoff-checkpoint.ts)
limits quoted text to 12 KiB and rejects binary changes, special file modes
and recognized secrets. Inspect the text yourself because detection is
incomplete. The destination Agent receives quoted context on a fresh turn.
Neither checkout changes. No credentials, provider process or native resume
token are part of the protocol. Push commits separately for a complete
checkout. SSH environments have no relay connection.

Dock, attached records and coding tabs use the same conversation body.
Attached records retain their read-only access and explicit **Continue in Station**
action, which confirms continuation into an owned child.
Owner, member and guest Task histories share record rendering and pagination;
publication removal still clears a member's readable records. Desktop and mobile
Inbox share search, activation currency, snooze, dismissal and Undo.
Child-work results retain their Station and result source inside the shared
subagent expander. When a spawn is outside loaded history, its completion uses
the same expander without a dismissible message wrapper. A structured tool
return updates the earlier provider summary. Successfully finished groups and
cards use a quieter surface; failures and unknown outcomes retain their warnings.

Request failures use the owning Station's shared translator. Source and target
access failures name the appropriate Station; provider repair hints keep their
existing access restrictions. Unknown codes and parser text stay out of normal
copy. Exact input requests use the common reply editor with their original request
reference; an older unbound request directs the reader to its session.

A definite refusal appears inside the ordinary not-sent user bubble with Retry
and Edit, a short target-aware reason and closed Details. An uncertain send keeps
its key and offers **Check**; it is never automatically replayed remotely.
Retry requires safe non-delivery evidence. **Edit a copy** retains the uncertain
original; Discard requires confirmation. Legacy chats without a source receipt
retain text and draft and offer **Reconnect chat**, with explicit source confirmation
before import and receiver lookup before any possibly dispatched resend.
Preview off stops non-host operations and streams while keeping local content and
drafts readable. See [Station connections](station-connection.md) for the full contract.

Home and New chat share the Agent & model menu. They remember Agents by
context and models by binding, but keep separate Project choices. New chat offers
**or start without a project** beside the selected Project. Home keeps
the Project picker in the bar. First-run Home omits the location line
when no other Station can be chosen. Responsive browser captures establish
layout only. Two-machine provider execution, reconnect,
Windows lifecycle, and approval journeys require separate qualification before
promoting this preview.

The shared [start composer](../../src-ui/src/components/chat-start/StartComposer.tsx)
fits compact drafts to their content, with a 44px minimum and a five-line cap;
longer drafts scroll inside the field. Width changes and font loading refit the
draft without resetting its text, selection or focus. Supporting browsers use
native content sizing; other engines retain the measured textarea fitter with
width and font lifecycle observation. The full-size composer keeps its existing
resizable editor. Browser resize coverage lives in
[`task-first-home.spec.ts`](../../tests/task-first-home.spec.ts); the simulated
fallback cases do not establish physical-device or native-shell qualification.
An open initial Task draft stays visible when the dock enters phone layout;
explicitly opening Chats still shows Inbox, and New chat returns to the kept
draft. Clearing or editing a manually enlarged compact field resumes content
sizing; the full-size editor keeps its manual size.

The header loads its [Help controller](../../src-ui/src/components/header/HelpMenuController.tsx)
during idle time or when Help first opens. On Home, the idle warm-up waits
until Start work has painted. If the idle load fails while Help is closed,
opening Help retries once and shows the loading skeleton. If that retry fails,
reopening Help shows the error and Retry, even if Help was closed when the
request failed. Selecting Retry starts the next load. A Station connection
that drops and returns also retries a failed load once. The header retains its
launcher while a prompt is sending, even if the menu closes. The [menu surface](../../src-ui/src/components/header/HelpMenuSurface.tsx)
keeps both prompts and chunk-load errors outside the clipped mobile toolbar,
with focus entry and click-away dismissal. A chunk-load error leaves the
workspace visible and offers an in-place Retry or a full-page Reload.

The desktop Project bar shows the project name, icon and observed Git
branch. Both desktop and phone offer Overview, Tasks, app views, Files and
Settings. Project Overview uses the shared Start composer with the project
fixed. A branch badge reports local Git status. Portable Project identity and
per-Station resource bindings are separate from Git content synchronization.

The Project page’s **New Task** action opens task shaping in the chat dock for
that Project. **Make this a Task** sends a shaping request in the source
conversation without consuming its unsent draft or staged files. If a turn
is running, the shaping request waits as a follow-up rather than steering that
turn. The entry captures the selected Station before loading its controller;
navigating away or changing Station while its tools or conversation history
are loading cancels the pending entry. Opening New Task without a source opens
the normal composer and gives Chat time to load if its dock needs to open.
Project Room messages remain shared
discussion; only an explicit
**Bring an Agent** request starts Agent work from the Room.
A project with no folder can still be chosen and runs where the server puts it:
the home folder, an ACP connection folder or private workspace, or a private
workspace for a confined Codex session. A No project chat runs in its own
scratch folder, `<Station home>/scratch/<conversation>` (#4389), unless
`AppConfig.noProjectChatFolder` is `home`; the server reads that once, at the
conversation's first start, and a conversation that already recorded a folder
keeps it. On Windows, new scratch and managed folders use
`~/.station-workspaces/<Station home hash>/` instead of the private Station
data root, so PowerShell can establish cwd without access to private data.
Those Windows workspace files require separate backup and retention. On other
platforms they remain under the Station home. Existing folders are retained.
The scratch folder is prepared with the same safeguards as the
managed engine workspaces, and the Codex adapter keeps it rather than making a
second one, so a no-project Codex chat has one private folder. With the
`home` choice a confined Codex chat is still unbound and gets its private
workspace (#4448); other engines, and Codex on the host, run in home. The chip
puts “Runs in a private folder Station makes for this chat” in the folder info
tip for the scratch
case, and the session card says "No project" and "Private folder" for any
Station-made folder (`cwdManagedWorkspace`). The Project control draws its chosen icon, or a
12px accent dot when none is displayable. The project menu states the
server-resolved run location from `GET /api/projects/run-locations`; the
Project catalogue and boot do not wait on folder checks. Until the separate
read answers, the stored folder is shown. A manifest-bound Project names its
execution root, an unavailable location states the refusal reason, and an
unchecked location keeps Start available for the real start-time check.
Up to five recent chats from the
selected project or No project follow; with none, the composer stands alone.
A start or hand-off from Home is taken only by the ambient dock, which says
so (the intent is cancelable); Home keeps its message until the chat starts,
then removes only the text it sent. A dismissed dock draft returns as edited
there without overwriting newer Home text. A waiting draft offers Restore your
earlier draft (a swap) and Discard it, with a polite announcement. Personal
Home returns stay with the verified authority that sent them, including late
callbacks after a switch; another authority does not receive that draft.
Verified personal Home uses authority-scoped v2 tab session storage when
available, so waiting drafts can survive reloads under the same authority.
Closing the tab drops them; blocked or failed storage cannot guarantee reload
persistence. Unverified personal Home keeps them only in that component
instance, without reload or remount persistence. Legacy unscoped drafts remain
untouched and unassigned, never restored into Home; current access does not
prove who wrote them, and no safe legacy recovery control is implemented.
Project held-draft behavior is separate and unchanged.
The desktop Inbox, embedded mobile Inbox, and start surface share their row anatomy. Touch
cards allow two title lines while status and metadata keep predictable positions.
Mark done is independent of an open tab: a desktop row reveals one ⋯ menu on
hover or keyboard focus (Open chat, Mark done, the snooze list, Discard draft),
and Mark done puts any conversation away without stopping work or deleting
history. Undo reverses it; inbox search reveals work marked done with Reopen.
A hold opens Details on touch Home rows. In the mobile Inbox it selects a conversation, with Details available for a single selection. Starting or ending a selection moves no row: long titles keep the lines they had, and the selection bar takes New chat's room. Until the finger that held lifts, it can press nothing else, so it never selects a neighbour. One action definition supplies the desktop shortcuts, Details sheet and
swipe tray, including availability, labels and pending state.
With the Chat workspace Feature Preview enabled, phone Chats rows follow the finger on a left
swipe and snap to reveal labelled actions. Only one row's tray stays open.
Swiping only reveals the actions. Snooze still opens its duration picker.
Desktop right-click, the menu key and Shift+F10 open the row's own actions.
Local chats and Tasks with a browser route also offer Open in a new tab and
Copy link. A right-click on the chat title opens the header's More menu.
With Inbox row actions preview enabled, the desktop menu adds Pin to top or
Unpin, View details and ID copy. Mobile selection adds Pin/Unpin and
single-row ID copy, and pinned items stay in a Pinned shelf at the top of the
inbox (waking a snoozed row on pin and preserving folded families and attention
counts). Settling a pinned conversation moves it to Settled, and reopening
it returns it to Pinned. Mark done is one verb over three records: with Open and Settled inbox enabled it settles an
eligible conversation (the person's resolution, across devices) and hides a
third-party Session per person on the host; otherwise, and for work still
running or waiting on the person, it dismisses on this device. None of them
stops a running engine (see
[Inbox shelves](#inbox-shelves-and-conversation-resolution)).
The Details sheet retains the complete available action set, including actions
also offered as shortcuts. Destructive draft discard stays outside the swipe
tray. A server Draft remains present for an eight-second Undo window before
discard is sent. Unmounting the discard control or changing authority cancels
that pending deletion; success is published only after the server confirms it.
Snooze retains a session copy when browser storage cannot be written, and
storage events refresh local snoozes in other tabs of the same browser.
With Open and Settled inbox enabled on a supporting host, a verified
person's owned conversations use the same work-state snapshot in Home,
Chats and plugin work lanes. It refreshes on reconnect, focus and every
15 seconds in the foreground. The client keeps offline changes by verified
authority and sends the last observed chat revision. Newer Station records
win. Requests, failures and stops clear snoozes through the resolution
observer. Tasks, unbound chats, third-party sessions and other Stations'
rows continue to use this browser's storage.
The implementation is shared by both Inbox presentations; Home and
sidebar hosts retain their own actions.
Home lists a chat once: under **Needs you**, **Working now** or **Finished**, or
as the work its Project offers to go on with, never a Task that is over.
**Finished** holds chats with `readState.unread` that finished or failed and
were not started by an automation. Snoozed, done and older chats are the chat
list's. Home files by the same records as the Inbox (`useWorkDone`), and its
rows are the shared ones in `components/needs`.
The shared New chat action remains directly reachable in mobile chrome and
the desktop Inbox header. The phone Inbox is the dock's initial reader, not
a modal reached through the title. Its explicit icon returns to the retained
Inbox without unmounting the conversation. Browser Back also returns a phone
reader to Inbox, including when a notification or direct link opened the chat.
Child readers and dialogs keep their own Back step above that reader. A send
finishing in the background updates its conversation without selecting it again.
Switching conversations and coming back in the same tab keeps the message the
reader was on at the same point in the viewport when it is still available.
That position belongs to the verified Station, account and Project scope. A
link to a message in the current chat takes precedence without adding a Back
step. A link from one transcript to another chat creates a history entry.
Back restores the originating chat, including its draft and reading position
when that message is still available. Forward reopens the linked chat.
A linked message that fits the transcript is centered. A taller one opens at
its first line.
Leaving before a message link can resolve keeps the reader's previous place.
If a pending message arrives while the Inbox covers the reader, **Back to chat**
reveals that message once the transcript is visible again.
Opening Inbox while reading keeps the saved row even if a reply completes
behind it and the reader switches to another chat. Opening Inbox also pauses
automatic paging to recover an older reading position; it resumes when the
reader returns.
If the live session exits, the transcript keeps the row in place when the same
message remains available, including on **Back to chat**. If that row is not
in the retained messages and history cannot be read, the transcript shows the
retained replies instead of waiting indefinitely.
If earlier history is temporarily unavailable, the reader can use the newest
messages and try again by reopening the conversation; the failed read does not
erase their saved place.
Returning to the latest message clears the remembered position so the next
visit follows new replies. A row left open at the latest message, with nothing
new under it, is not a remembered position either: the row is closed on the
next visit, which opens at the latest message.
Moving between Inbox and its reader, or following a link between chats on a
phone, uses a short transition in the direction of navigation. Input and
navigation stay available during the transition. The existing **Appearance → Layout and motion → Motion →
Reduced** preference and the device's reduced-motion preference skip this motion.
Completed answers expose an
icon-only Branch action beside Copy, using the recorded turn's existing fork
eligibility and execution identity. The timestamp stays on that action row. Child-work status says **Run finished**
when its execution ends; its result remains separate and can report unfinished work.

Choosing on a chip does not start an engine; a choice is remembered (Agent per
context, Model per binding; Home's project is its own pick for this tab and
Station access, and writes nothing the dock reads; the dock's draft opens on the
dock's own binding, the project last chosen in the dock). A Project set to
**Last model used in this project** puts the model its person's last chat there
started with (server-recorded, per Agent) above that memory, and its approval
layer replaces the personal default in **Permissions**
([Project new-chat defaults](../reference/api.md#project-new-chat-defaults)). Start hands the
message to the dock’s existing sender once; Home's Start hands the dock its
exact chip selection, which the dock starts through the same path. Setup actions retain the draft
through the authority-fenced return journey. A removed preference requires an
explicit replacement. Only an Agent that can start is remembered: a remembered,
recent or view-configured Agent that cannot start yields to
the next one that can, then to the Station's
[default for new chats](../reference/api.md#default-for-new-chats), then to the
only engine that is ready; with several ready, none is chosen and **Start** opens
the Agent menu instead, keeping the message. In a Project the remembered Agent is the
one Station recorded for that person there, after the Project's default, so it is the
same on every device. A saved default, the Project's or the Station's, stays
selected while it cannot start: the box shows it with what it needs and the button
that helps, and no message goes to another Agent unless the person picks one. While
Station updates its Agents, a start waits for the default. One that is not offered
here is passed over. The menu tags that default's row **Default for new chats**.
An engine's own row is folded away only when another of that engine's own
Agents stands in for it, or when it cannot start beside an Agent someone wrote
for that engine, so the default is always a row the menu shows; a default
naming a folded alias shows on, and starts with, the Agent standing in for it. An Agent chosen on the way into setup shows only
once setup makes it ready. An Agent picked from the menu in this tab still
shows with its repair, so it can run on another Station. The dock's setup card appears
only when no Agent can start, with each reason under **Details**.
Home’s composer shows the same Agent and offers setup only for a menu pick that cannot start; with no Agent to offer, its Start runs the quick-start preparation instead. The mobile overflow holds
chat actions rather than repeating the app header’s connection-health row.
When fullscreen chat hides that header, its actions sheet retains Station
management and connection state.

## Chat controls and attention

Live approval, connection, and working status sit above the composer, on the
right of the Agent, Model, and Approval controls. Scroll to bottom is not part
of that row. It floats over the transcript's bottom trailing corner, one
composer gap above the transcript's bottom edge and the transcript column's
gutter in from the trailing edge, and takes no room: showing or hiding it
changes no other box and no scroll position. It is in that place on every
surface and in every state. A floating status keeps the place clear whether or
not the control shows, so the status sits before it on one centre line and
does not move when it comes or goes. It has its own raised surface, fades in
and out (not at all under Reduced motion), and is 44px on touch.
Compact scheduled check-back notes keep the composer's row.
Cards that need a decision use the full row.
Select **Needs approval · Review** to focus the decision controls in place when they are
visible. When they are offscreen, Station brings them into view; when the chat
can't show the request's card, it opens that request's row in the Inbox. Scroll to
bottom appears if that leaves the end far below the view.
When the chat pane is narrow, the row sits above the settings: the status is
centered (at the leading edge on a phone). In a dock too short to show the
transcript (the composer has priority), there is nothing to scroll back to, so
Scroll to bottom is not shown; a row with no status or scheduled notes takes no height.
When the transcript's end sits directly above the composer and the transcript
is at least 240px tall, the status row floats over that end instead of taking a
line of the composer, and the transcript keeps room at its end for it, so a
status appearing, changing or leaving moves nothing and, at the end, covers no
message. A phone composer's own frame reaches up around a floating status and
draws back when it leaves, so an idle chat has nothing above its draft. The
reply placeholder keeps to one line and never sets the draft's height. An idle
phone composer shows **Write a message…** without the `@` and `/` hints.
During a turn, the follow-up composer shows **Type a message…** when it can
accept another message. Anything that takes
room between the transcript and the composer (a
notice card such as "Couldn't check this chat", the pending list, a banner),
a shorter transcript, a next-turn or composer notice, scheduled notes or
Scroll to bottom keep the row in the composer, so the status never covers a
card or its controls and a short dock spends no line on room for it. A
conversation that is still opening is decided the same way: its empty
transcript's loading status (marked `aria-busy="true"`), which the rows
replace in place, stands in for the transcript. The end therefore already
keeps the room when the rows arrive, instead of taking it a frame later and
lifting every row (`placeStatusRow` in
[ChatInputArea](../../src-ui/src/components/chat/ChatInputArea.tsx)). The
chat-record read (**Reading this chat's record**) takes no line while the
transcript shows rows or its loading status: it is then a visually hidden
status with that name, so the record answering moves nothing. Only when the
transcript has no rows and is not loading is it a visible placeholder row, and
the status row then stays in the composer
([ConversationBody](../../src-ui/src/components/conversation/ConversationBody.tsx)).
Scroll to bottom stays in the transcript's corner, above such a card or row and
never over it. The desktop turn rail and its bottom step end above the status
band in every state, so neither a status nor Scroll to bottom moves them.
The transcript keeps its end's room, so the reader leaving the end moves no row.
The reader can leave the end by scrolling up or by opening a row that grows
past the viewport. **Scroll to bottom** follows one rule on every surface: it
appears once a reader who has left the end has more than a third of the
visible transcript below the view (never less than 160px), and goes once they
are back within half that distance. Leaving the end does not raise it by
itself, so a nudge off the end, the keyboard opening, a status appearing or
layout settling at the end show nothing. What a row the reader opened at the
end added under them does not count while they hold it there, however long it
is: that is the end with a row open. Once they scroll away from it, or a
reply grows far below it, the rule applies as for anyone. A reply arriving
below a reader who is away raises or keeps it. It goes by how far the end is,
not by which turn the reader is in, so a phone reader deep in a long latest
reply has it too. It floats over the transcript's trailing corner, which may
cover a line's last words for the moment it shows, but not another control:
while a code block's Copy, a reply's actions or a link lies under it, it rises
just above that control, so both targets stay whole and the way back stays
offered, and it settles once that control has scrolled clear. Only when rising
would cover another control, or take it more than two of its own heights up,
does it step aside instead. A row-wide control that loses only a corner of its
target keeps it. A phone's status,
which has no surface at the end, takes
one while the reader is away and it floats over messages.
The reader’s position stays in place,
and Station pauses following streamed text and new answers until they return to the
end themselves (wheel, touch, a scroll key, End, a drag of the transcript's
scrollbar, or Scroll to bottom), closes that row, or switches chats. It also
ends when the row it protects goes away (a finished turn folding its tool
rows, a row drawn again closed): a reader still at it then follows the end, and
one who scrolled away stays where they are. It
ends when a new message of the reader's appears in the transcript (a send, a
steered message once Station's copy arrives, or a queued follow-up being
delivered) and when a request opens, and those bring the end into view. Queueing
a follow-up does not: its bubble, shown while a turn runs and withdrawn when
Station queues it, belongs to no turn yet. Neither does an earlier message
changing to the server's copy, a withdrawn bubble uncovering it again, or
earlier history loading. A reader who scrolled away from the held row stays
where they are, as with no row held. A scroll the
reader did not make (content growing or shrinking under the held row, the
browser clamping the position, a restore) neither counts as leaving the end nor
as returning to it. When the view gets shorter (the keyboard, the pending
list) what the reader opened stays where it is, and
is brought back into view only if the shorter view lost it, moved no further
than that, unless the reader has scrolled away. That is measured on the tool
batch or details they opened, wherever it sits in a long answer, not on the
answer's first line. Their rows stay where they are as it
appears. While the reader holds a finger or mouse button down, streamed text
stays still. On release, a reader at the end catches up to the last line even
if no more text arrives. Scrolling away, selecting text or expanding a row
keeps the reader in place. A reader away from the end (scrolled up, or holding a row with the
end out of view) keeps the rows they are reading through whatever arrives: the
transcript's window, which otherwise returns to its newest turns on each
reload, keeps everything it holds while they are away, so a delivery, a turn
ending or a new turn never drops the turns above them. Back at the end, the
next reload returns it to its bounded size. Kept for a reader away, it holds
at most 200 turns, trimmed only above the turn they are reading less five, so
that cap does not bound everything: a reader parked on an old turn holds every
newer turn until they return to the end, and while the turn they are reading
is not known nothing is trimmed. A reload whose page cannot belong to what is
held (an event past its head, or a shared event at another sequence: Station's
event log was replaced) replaces the window whatever the reader's place. When
more than about 240 turns arrive between two reloads, the reload fills only
that far down (12 pages of 20 turns), and the rest of the gap is left to Load
older with no marker where it lies in the transcript; that limit predates
reader-place keeping and applies equally once older pages are loaded.
Scroll-button hover changes its background
without enlarging its target. The desktop header exposes **Hide chats** and
**Show chats** directly, as an icon button whose pressed state is available to assistive technology; its one labelled action is New, and "Open chat…" is the first row of its ⋯ menu.

Pending tool permissions feed **Needs approval · Review**. Questions and
forms feed **Needs you**. Permission takes priority when both wait. With a
single question in view, the dock hides its **Needs you** shortcut. Scrolling
away brings it back. Several waiting questions keep a counted shortcut.
Opening a short dock brings the first prompt into view. While the reader
types an answer, new text above it leaves the field in place. The shortcut
opens the chat's request sheet. The Chat workspace preview also shows
decisions on the first approval card and offers **Review all** when several approvals are waiting.
Opening the sheet asks Station about each
request it lists and drops any already settled, from the sheet and the pill
alike; a failed check keeps the request. While a reconnect replays missed
events, the sheet and the pill hold what they showed (at most five seconds),
so requests opened and resolved in the gap do not run the count up and down.
With two or more eligible approvals waiting, the sheet can allow them once
or apply the grants offered by each request. In the preview, the person
chooses which approvals to include. **For this session** also offers
**Allow everything for this session** when a selected request offers it and
the selection belongs to a single session. New approvals appear unchecked
with a **New** label. Decisions in progress are excluded from bulk actions.
Questions and requests with separately loaded content keep individual controls.
On phones, expand a question by its title and choose **Send** to answer it individually.
An in-flight decision shows on its chosen button (Allowing…, Denying…) with no
status sentence. Background work keeps the pill visible after the
main turn ends, using the server count and oldest reported start. Failed history or
continuation observation shows Status unavailable and withholds the cached
working clock; the remote turn may still be running. Already loaded transcript
content stays visible through a failed refresh. A failed continuation check owns
one compact notice. It leaves the retry to Resync when present and omits the
chat title. It replaces historical failure and agent availability banners at
the composer. The transcript retains actual provider failures. Outside
that recovery state, an unavailable engine links to its engine settings rather
than suggesting a model change. A successful empty history read
replaces that retained content, and switching conversations clears it. Its Resync action
reconnects the Station's orchestration stream and re-runs the failed history or
conversation-open read. Resync is disabled and announces “Resyncing conversation”
until those reads settle. History reads abort after 120 seconds and show a
retryable error; the JSON reader exposes no progress signal. A failed history
read is read again before it is reported: when the stream delivers again, and,
for a request that could not reach the Station at all, after 1 and then 3
seconds (`HISTORY_TRANSPORT_RETRY_DELAYS_MS`). Until those are spent the
stream's own status (Reconnecting, Catching up) is the only signal. The
failure then shows through the shared error state as **Couldn't load
messages**, or **Couldn't refresh messages** over rows already held, with
**Retry**. This bound allows
slow remote reads beyond 30 seconds. Successful recovery announces “Conversation
resynced” once, including after reconnecting or catching up. It moves focus to
the composer (textarea when writable, otherwise its labelled composer group)
only while this conversation is active, no dialog is open, and focus is still
on Resync or was orphaned on the document body. Focus moved elsewhere stays there.
Connection recovery and failed-read recovery outrank retained approvals, whose
current state has not been verified. Check connection, Reconnecting, and Catching up take
priority while the transport needs recovery; explicit stream resync respects
the 30-second auth-refusal retry floor. Background work the session record last reported
reads as "Last known: …" without animated dots while its observation is
unverified. The inbox, Home, and mobile picker share this freshness:
a failed conversation read marks only that conversation; a failed inbox read
marks the retained list. Rows prefix the computed status with "Last known:"
and suppress pulsing and elapsed clocks. Each observation source clears only its own failed read. A newer stream
activity within the same stream epoch supersedes each failed source whose watermark it exceeds, even when
another source has a higher watermark. Each read captures its watermark when it
starts. The highest stream sequence also supersedes older pending failures that
settle later, so completion order cannot change current status. Reader generation
tokens stop released or replaced readers from publishing. A stream epoch change
resets the authority client’s sequence fences and invalidates old-epoch read
tokens while retaining unresolved failures until a new-epoch observation.
History and binding-revalidation response publishers use the read token's
`current()` check before applying activity or chat patches (option B).
Picker opens and active retries capture the stream epoch generation separately:
an epoch change before resolution settles discards the result, without opening,
patching the chat, or publishing activity. Within the same epoch, inventory
pruning may retire the observation token but cannot discard an imperative open
or its chat update. Only a current observation token publishes read success or
failure; mounting the opened chat re-establishes observation. Picker selection and cold URL reader intent are captured before asynchronous
resolution. External conversation focus uses the same selection fence. Closing the picker,
choosing another chat, or opening New chat retires that selection's focus and
visible completion. History publication instead checks caller authority and the
stream epoch; changing the visible reader does not cancel healthy history data. Focusing or
reopening a hydrating tab adopts its cleanup ownership without cancelling a
healthy same-epoch response; a superseded command cannot remove that adopted
tab. These commands add no deadline or abort signal to resolution or transcript
hydration.
Mounted revalidators and history readers retain it through their subscription. The same
boundary resets and cancels cached inventory and sessions queries; their
activity feed accepts only rows still held by the current query cache. Stream
and snapshot activity remain synchronous publishers in the current epoch.
Cache clear invalidates
outstanding publishers too. This proves current status, not history
reader recovery; the history pane retains its own error UI. Unmounting a row
preserves failures and sequence fences. Pruning requires absence from the loaded
inventory and no subscribed rows or mounted readers; authority cache clear also
releases them. Other conversations and Station authorities remain independent. History
Retry refreshes the capability observation before reloading. The desktop
inbox overflow offers Refresh, which reconnects the same stream and re-reads the
session list and conversation inventory; a failed read shows a direct retry
beside the rows already held, only when trying again can help (a refusal such
as a denied or missing authority offers none, and the overflow's Refresh and the
phone's pull to refresh follow the same rule). When Station stops answering,
the Station button says **Offline**. If the list has saved rows, its first
heading shows **As of {time}** without a refresh action. The list asks again
when Station answers.

A conversation's pane offers only what this caller can do there, as the
server's open read for that conversation reports it. When it says this caller
may not continue the conversation (`callerAccess.continue`), the composer is
disabled with "You can read this chat but can't send to it." and no
placeholder, a busy wait keeps no draft, the failure banner drops its "send a
message" note, the error card offers neither Send again nor Continue, and an
empty chat shows "This chat is empty" instead of inviting typing. When it
says this caller may not start a chat (`callerAccess.startChat`), the pane's
own new-chat offers are withheld: the recovery notices' Start new chat, the
terminal-session and error-card New chat and Switch agent actions, the
refused queued turn's New chat, the workspace-refused composer's Start new
chat (the composer is then disabled with "This chat can only continue in its
original workspace, and you can't start a new chat here."), and Enable it in
a new chat. Error hints follow one default-deny rule on every chat error copy
surface (the error card, the reply bubble live and after a reload, and the
send-failure notice). Full access sees each hint unchanged. A caller refused a
send or a new chat sees only a hint the error's translation declares for that
kind of caller (a hand-written alternative, or the hint itself where it asks
for nothing the caller lacks); any other hint is not shown. A declared hint
never recommends something that caller was refused, and an unconfirmed session
start keeps its "Station may already have started this session" warning for
every caller. The live bubble's hint is fixed when the error arrives and
refreshes when the chat reloads. Not covered: the approval-delivery failure
line on a tool call, which has its own copy. A read-only verdict says only
"Retry resolution to check again." A session
that cannot take another message (`terminalSession`) offers Send again to no
caller. A failed turn's error card also offers **Troubleshoot this**, outside a
replay, to a caller who may start a chat: it opens a new Station Assistant
conversation seeded with the error and this conversation's ids
([troubleshoot with an agent](troubleshoot-in-app.md)), and sends nothing to
this one. An engine's expired sign-in offers **Sign in** instead, in the chat
for Claude Code and Codex, or says who can where this device may not. Once
Station knows that it works again, the same card offers Send again, or
**Continue** when the turn had already done something: a fixed prompt that asks
the agent to check its work first, under one send key per refused turn. The
transcript shows that prompt as "Continued after signing in". After a reload, or on another device, the newest turn's error card
is rebuilt from its stored failure with the same actions; an older failure the
person has moved past shows its message without Send again. Send again resends
only the failed turn's own message: a turn the engine opened has no message of
its own, so its card offers no Send again. A failed retry from the picker keeps the last answer for that
conversation. Not gated: the app-wide New chat entry points (toolbar,
shortcut, inbox, task switcher), because the answer is per conversation, and
Fork from turn (and Regenerate and Edit and resend, which fork the same way),
which posts `POST /agents/:slug/conversations/:id/fork`, a route the answer
does not cover. The client does not re-derive scopes; when
the server sent no answer, everything shows and the server still enforces.
The answer is as of the last open read, so a scope changed mid-session shows
on the next one. The agent-turn
toast's session chord (⌘1/Ctrl+1) and the composer menu's command-launcher
chord are not shown on a coarse primary pointer. A touch tablet with a hardware
keyboard loses them too; Station has no keyboard-presence signal, and that
limit is accepted.

The pill uses compact state labels such as Sending, Starting, Thinking, and
Reconnecting. The **Chat workspace** preview shows **Working** with the active
tool in words ("Updating the plan", or the tool's name when no phrase applies)
and the elapsed turn time when available.
**Sending** covers the chat's own send until Station's delivery lookup says it
has the message; from then until the agent has its turn (no turn open on the
server yet) the pill says **Starting**, and its detail uses the same words as
the bubble: "Received. You can close the app." only when that Station keeps
running without the app, "Received. Keep the app open." for the desktop's own
Station that stops with it, and "Received" while the desktop has not reported
it. Both labels are one pill kind, so the word swaps while the width eases.
The user's own bubble carries the same state until the agent has the message
(`MessageDeliveryNote`). The happy path has no text: sending is a dimmed dashed
outline with a turning ring beside the bubble, received is the full dashed
outline with a check, and delivered fills the bubble while the check fades out.
The glyph's SVG title is its tooltip and accessible name, and one status region
announces the received fact. Exceptions keep one short line with their action,
folded open in place (grid rows `0fr` to `1fr`, so neighbours do not jump):
"Sends when connected", "No answer yet. Resends only if it never arrived.",
"Waits for the unsent message above", "Waits for its own Station", "Queued.
Sends after this reply.", "Not sent" with Send now and Discard (Edit is in
the bubble's ⋯ menu; no Send now where Station's reason says it can't help),
"May have reached the agent" with Check if it arrived, and
"Not confirmed" for this window's send with no answer. While Station still
tries or looks by itself, the line has no button: copy, edit and Discard… are in
its ⋯ menu, and nothing else in the chat repeats the line. The outline stays solid
for not sent and may-have-reached, and caution-coloured for a send with no
answer. An assistant row with nothing to draw renders no bubble: the streaming
row appears with its first text, reasoning or tool row (the pill carries the
starting state before that) and eases in. A reasoning step opens only when the
reader opens it, live or settled, on every screen size. While it is the last
thing the turn has drawn it reads **Thinking · 38 words** with the step's
opening heading or first sentence on the line under it, two lines at most;
once anything follows it, that line folds by height and the row leads with
the headline instead (**Checking the adapter · 412 words**). Open, it reads
**Reasoning** and the body says the rest. A settled row keeps each step where
it streamed, as that one closed line, so the answer does not move when the
turn settles.

If Station accepted a turn but could not record how it ended, Chat keeps any
partial reply and shows **Station could not record how this turn ended. Check
the result before sending more work.** The Session stays **Blocked** across
restart. The notice offers no Continue or Retry because the work may already
have taken effect. A matching terminal settles the original reply. A new turn
also clears the current warning.

When you press **Stop**, the button stays in place and is disabled while
**Stopping…** shows. If Station acknowledges the stop and the final reply
still hasn’t arrived ten seconds later, **Reply hasn’t updated** offers
**Load again**. This refreshes the chat without sending another stop request.
After a page reload, Station checks whether the turn is still open before
offering **Stop** again.

A turn that
ended with nothing to draw (no text, tool or file rows, or only reasoning the
reader hides) keeps its row as one line, **No reply**, or **Canceled** when it
was stopped, with the turn's actions at the end of that line, so both are the
same height. The engine's stop reason is not drawn in its place. When the
person did not stop it, a second short line says why: "No progress for too
long" when Station's stall detection stopped it, what cut the turn off after
recovery (`INTERRUPTION_SENTENCES`, without the full stop), or the engine's own reason (a known one as a short line, any
other cut to one line with the full text as its tooltip). Who stopped it comes
from Station's `session.stop-settled` record and the recovery abort's marker,
not from the reason text. Recovery's restart notice is dropped under a row that
already says the same; a partial answer keeps it as its own
line. A stopped turn that has text ends with the same words in italics:
*Canceled* for the person's own Stop, otherwise the short line. Where it shows,
the restart notice is one of Station's transcript markers, not a
message, in the words the Inbox, Home, the list of chats and a phone's alert use:
**Station restarted while this was running**, **Station restarted before you
answered**, or the same two of **The agent stopped** with "Nothing is running
now." when the engine process ended
under a Station that kept running. Any other stored reason reads
**Interrupted**, with the stored text folded behind **What Station recorded**
(`interruptionMarker`). That notice (or
the row that took its place) offers **Continue** while the latest row carries
the same interruption, the transcript has caught up, the conversation can take
a send, and nothing is running or waiting to send. Continue sends a fixed
note as an ordinary turn, keyed `continue-interrupted:<boundary id>` from the
notice's `interruptedTurnBoundary`, so a second tap or another device names the
same turn and the server's turn deduplication starts it once. Every send
under that key (the tap, a Retry, an outbox replay) leaves the composer out:
the draft, quotes, attachments and visual skill stay there, a refusal puts
nothing there, and a turn running by the time it is sent makes it send nothing
rather than steer or queue under a new key. Station refusing it as busy before
sending holds it in the queue under the same key; an engine that refuses it as
busy after Station began sending spends that key, and Continue for that
interruption then only reports the refusal (type a message instead). Only a person's tap
starts it; the outbox may replay an unanswered tap under the same key, as it
does any send. Behind the separate `continue-unattended-after-restart`
preview, Station itself may send that note for Task-dispatched or delegated
work after a restart (#4512), under the same key, so a tap after it joins the
same turn. The note is Station's fixed text whoever sent it, so its row is
never drawn as a message the person typed: it is a marker labelled
**Continued after restart** (**Continued after the agent stopped** for the
engine-ended note), with the note folded behind one line, "Station asked the
agent to check its work first", or for Station's own send
(`stationRestartContinuation`) "Station continued this work and asked the agent
to check it first" (`interruptedContinuationNote`). When that turn is recorded
right after the notice, the notice is dropped and the one marker states both
facts. A person's Continue that this device could not send, or cannot confirm,
keeps its bubble, where Retry and Discard are. Like any newer row, the
continuation retires the Continue action. A row without answer text has no Basis chip. The pill's state changes animate its width with
the shared motion token, while the clock reserves a stable text column. A running
tool call's label carries a highlight moving through its text; settled calls
and approval requests stay still. The streaming row's progress line uses the
running row's own words ("Updating the plan", "Running npm test") and the same
running rule as the tool rows, so a call waiting on approval
never reads as running in one place and not another. A queued steer's
"Waiting for tools to finish" reads the server's record of the open turn's
running calls, the same fact the status pill reads, so the two agree after a
reload. A running batch keeps one summary row ("4 commands · 3 done", where
"done" counts calls that finished successfully, past tense only once every
call settled) and shows each running call on its own row beneath it, at most
two and then "+N more", with its elapsed time after ten seconds; a single
running call shows it too. Such a row shows what is running ("npm run build")
without the "Running" its highlight already says; the full label is its
tooltip and what a screen reader hears. The batch fills the answer's column for its whole
life, so its running calls changing never resize the card, and the elapsed time
holds its column from the start, so its appearing never widens it. While the
turn runs, a collapsed batch with reasoning shows its latest step's headline
above the running calls, at most two lines, so the reader sees why the calls
are happening; a lone step becoming a batch keeps that line where it was, so
the first call changes the summary's words, not the shape. At the turn's
live edge the last call keeps its row between calls rather than closing for
the next one to open it again. Opening the batch shows every step as its own
closed, headlined reasoning row; the caption and that row fold by height once
the answer follows the batch or the turn settles.
Tool rows read the same on every engine (`engine-tool-phrases`): an engine
built-in such as Claude's `TodoWrite` or Codex's `update_plan` reads "Updated
the plan · 3 of 6 done", another MCP server's tool reads as its own verb
("Created pull request · Fix labels") beside a tag naming the server
("GitHub", or the engine's own name for it when Claude Code sends one), and a
batch summary names those activities and servers ("updated the plan, used
GitHub") instead of counting "tools". Claude Code's ToolSearch, which only
loads tool definitions, takes no row unless it failed. A command the engine
described reads as its description followed by the command in a quieter
colour. The live caption stays while the turn runs, including between calls. When a reader opens a transcript mid-turn, Station's activity record identifies
which calls in that turn are running, even before the reader gets another tool
event. A call without terminal or per-call running evidence in that open turn
shows **Outcome unknown**. Batches and inline rows can also read the Station's
live tool record for background calls that stay open after the turn settles.
A settled call with no terminal result or running record shows **No result
recorded**.
Reduced motion disables the highlight and
makes pill size changes immediate.

On desktop and mobile, a settled answer folds its tool activity into a summary. Every call from
the first to the last, and the narration between them, folds into a single
summary where the first call was. The intent before it and the outcome after it
stay visible. Opening the row reveals calls and narration in place, in their
original order. A failed call shows a short excerpt. With the Chat workspace
preview enabled, a group with recorded timestamps shows when it started and
how long it took. In running groups, active calls appear last and **Show N
earlier calls** reveals older settled calls. Files, UI blocks, MCP app preview candidates, runtime errors
appearance proposal cards and calls still waiting on a grant stay outside the fold, and so does the last narration when no text
follows the last call. While the turn is live it keeps the shape it streamed
with. Tool calls linked to subagent cards keep their place in the transcript. On desktop and mobile, the activity on either side of these cards folds separately.
A call that spawned child work is drawn as that child's card, not also as its
own tool row or inside an activity summary. A Claude background shell command
(`local_bash`, including one a Monitor launched) is child work of kind
`command`/`monitor`, not a subagent: its card shows a terminal mark, the
command line and its exit code, with no model, instructions or transcript.
After the turn ends, a strip says background work continues. It and the status
pill read one list of the chat's running work and count it by kind ("9 agents
and 3 tools running"), even before Station's own count catches up; only a single
task is named. Each running task appears once in the transcript: work the
transcript already shows (a subagent card, a call in a tool batch) is counted
"above" ("9 agents above · 3 tools running"), and the strip's card lists only
the rest, each with a kind glyph, latest tool, progress and elapsed time.
The Agents panel shows only the chat’s agents.
With everything shown above, no list renders.
A chat that recorded a local failure (a send refused during a restart, an
earlier session's error) still reads Running in the inbox and header while the
server reports the conversation's current execution running a turn or
background work.
Adjacent tool calls and visible reasoning share an activity summary on every
screen size, live and settled. A brain glyph marks reasoning and mixed groups;
the summary counts reasoning steps separately from tools. Opening the group
keeps reasoning disclosures among the calls in their original order. Every
live chat shows reasoning: each reasoning row is headlined and expands inline,
so the former **Show reasoning** setting is retired, as is **Show tool
details** (every tool row expands). Claude sends its reasoning only when asked:
Station starts Claude Code 2.1.94 and later with `--thinking-display
summarized`, so its thinking arrives as a summary in place of the empty
thinking blocks Claude Code otherwise streams; an older or unreadable Claude
Code version is started without the flag and shows no Claude reasoning. Read-only readers (a record, the first-run
sample, child work) still leave reasoning out. Standalone reasoning keeps its
existing disclosure; commentary, artifacts, errors and
approval controls retain their visible boundaries. While the summary's code is
still loading, or if it fails to load, the group stays one line counting its
tool calls and reasoning steps; as in the summary, a call waiting on a grant
and the calls running now stay visible below it. Opening that line lists the rows in order and retries the load
([boundary](../../src-ui/src/components/chat/ToolCallBatchBoundary.tsx)).

In the summary, a failure is counted as **retried** rather than
**failed** when a later call in the same summary ran the same tool with
identical, recorded arguments and succeeded. A steer inside a turn does not
start a new exchange. With the Chat workspace preview enabled, a settled
reply shows model, cost and duration by default beside Copy and More. The
person’s **Under each answer** choices can show or hide fields, including tokens
and settle time. Cost comes from the engine report, including the turn's share
of a cumulative report, or from the recorded price snapshot, marked **est.**.
The cost tooltip explains that API estimates and flat-rate subscription bills
are separate. Exchanges are
divided by a thin rule.

On every screen size, a failed command, read or search row keeps the
completed verb ("Ran …") beside its Failed badge, because that verb only says
the call ran. A failed edit, delete or other tool keeps the bare verb
("Edit …"), because the change may not have happened. Tool summaries follow
the same split per kind: when every edit, delete or other call of a kind
failed, the settled summary names them without a completed verb ("2 file
edits"); one success keeps the completed phrase, and the failed and retried
counts disclose the rest.

Station's own tool calls carry Station's mark (named "Station" for screen
readers) and read as actions, such as "Waited for “Fix login”" instead of "Used
`wait_session`" (#3418). The words come from
[`station-tool-phrases`](../../packages/contracts/src/station-tool-phrases.ts)
and follow the same tense rule: past only after success, bare while pending or
failed. Summaries say "used 2 Station tools"; the expanded row keeps the raw
name.

User-message action menus reserve padding before hover so their targets cannot
cover the text. Individual tool failures remain on their transcript rows rather
than creating global toasts. Turn attention and approval notifications keep their
existing ownership. Toasts show a short headline, explicit actions where available,
and a closed Details disclosure for longer messages or diagnostics; opening the
chat is a button. Tool approval previews remain visible before a decision.

These controls are owned by [ChatInputArea](../../src-ui/src/components/chat/ChatInputArea.tsx),
[ChatMessageList](../../src-ui/src/components/chat/ChatMessageList.tsx),
[ChatDockHeader](../../src-ui/src/components/chat-dock/ChatDockHeader.tsx), and
[NotificationContainer](../../src-ui/src/components/notifications/NotificationContainer.tsx).

### Turn navigation

While a turn or its background work is running, its status leads the composer.
Expand the activity pill to see armed check-backs and their Cancel controls.
Reported running subagents show their engine's mark in the pill, one per
engine, beside the count. In the dock the pill opens the chat’s [Agents list](placement.md)
in the pane or phone sheet. Each subagent opens in the same dock.
With multiple rows, you can fold **Active** and **Finished** separately.
Running agents show elapsed time and finished agents show how long ago
they ended when those times are available. Hold, right-click or hover
over a row to see the reported times.

The list shows each child’s own model when available. For a
delegated chat, the reported model takes precedence. If only the requested
model is known, the list labels it **Configured**. A child never inherits
the parent’s model label. A host with no Agents list keeps the pill's own activity
details, centered above the status pill. A writable child uses the regular message editor, Send arrow,
Return-key preference and run identity control. Sending addresses the current
child turn. A child that advertises image steering shows the usual paperclip for images and screenshots. The text-only child composer omits it. The child’s reported model is available in Agent & model.
A sub-agent without a writable turn shows **Open parent**. When a Codex
child cannot take instructions, **Ask through parent** uses the verified
parent chat's regular send and queue path. The address stays visible in the
request and the parent's own draft and files remain intact. A delegated chat
opens with its own conversation controls when available.
Once work finishes, the pill shows **Waiting** and the earliest armed check-back
time. Approval requests keep their own actions.
The shared work-status selector keeps a settled conversation with an armed
check-back in **Working**, labelled **Waiting**. Running work, failures and
requests for the person retain their existing priority; an unapproved proposal
does not claim that the conversation will resume.
With the `automation-steps` preview on, a proposed automation rule's card
also lists its steps, read-only, with what the agent wrote, Station's own
sentence about the steps and the wait (`description.opensSteps`), and, in
place of the usual authority line, that the rule answers in text
(`description.authoritySteps`). With it off the server sends neither field
and the card shows none of the three: it reads as the card of the same rule
without steps.

A live transcript gets turn navigation from its first user turn (#342;
[TranscriptTurnRail](../../src-ui/src/components/chat/TranscriptTurnRail.tsx)).
Its full turn map comes from the owning Station's paged turn directory,
independent of loaded transcript bodies. Each page reads at most 100 prompt
excerpts and outcomes through indexed queries. The first page counts turns;
subsequent pages reuse that authorized count snapshot without recounting history. The rail and **Browse turns**
share one authority-scoped query. The loaded row model
([transcriptTurnLandmarks](../../src-ui/src/components/chat/transcriptTurnLandmarks.ts))
still locates the reader and supplies previews for loaded replies. Older hosts
without the directory retain the explicitly labelled loaded-window map.

- **Turn rail.** A 16px gutter over the transcript's right edge, inside its
  scrollbar, with one tick per indexed turn placed by its ordinal position. The loaded
  fallback places ticks by their positions among transcript rows. A band marks
  the visible rows and highlights their turns. Scrolling and mounting a new
  range of rows schedule the same measurement once per frame, so a jump to
  an unmounted turn updates the map when its rows appear. At rest
  the ticks are faint, so a long chat's packed ticks do not read as a dashed
  bar; pointing at or focusing the rail brings them up, and the current turn
  and marked turns stay at full strength. Hover
  or keyboard focus previews a turn: its prompt and, when loaded, the start of its first
  reply. Escape dismisses the preview without moving focus or the pointer:
  while it shows, the preview carries `data-escape-owner`, so the app's
  shortcuts (such as "Go up one level") leave that Escape to it. Pointing at
  or focusing another turn shows previews again. A press or drag jumps to the nearest turn without taking focus from
  the composer. The ticks are one tab stop: arrow keys move between turns
  (jumping as they go), Home and End reach the ends. The rail is hidden when
  the transcript column is narrower than 560px or shorter than 200px
  (measured on the column, not the viewport); a hidden rail unmounts its
  preview, so no Escape is spent on a preview nobody can see. A chat switch
  starts the rail over, dropping any hover, focus or dismissed preview.
- **Markers.** A tick carries at most one marker. A loaded warning for the
  same Session and turn takes priority and reads **Outcome unknown** in the
  preview and the accessible name. Otherwise an indexed failed outcome,
  or a loaded reply carrying the projected runtime error (`runtimeError`),
  marks the turn as ended with an error; otherwise a loaded standalone sub-agent row marks
  it as having started a sub-agent. Sub-agents shown inside a reply's tool
  call, and interrupted turns, are not marked.
- **Previous turn / Next turn.** Previous and next controls sit at the top and bottom of the turn rail.
  They appear on hover or keyboard focus on desktop. On touch they keep 44px
  targets but reserve no gutter: they float stacked in the transcript's
  top-right corner while the reader is away from the end. Each arrow appears
  only when it has a turn to go to. **Next turn** appears on touch once the
  latest user message is below the visible transcript. **Scroll to bottom**
  goes by distance instead (see [Chat controls and attention](#chat-controls-and-attention)).
  **Browse turns** remains in the conversation overflow. The browser pages indexed turn summaries independently
  of transcript bodies; selecting a turn loads older bounded history pages until
  its complete prompt/body window is available, then reveals it. Each request
  is bounded to 64 pages; a retry continues from the retained cursor. Switching
  conversations or closing the browser cancels further page requests.

- **Positions.** A turn is named "Turn N of M". The indexed map includes older turns before their bodies load. While the
  directory is loading or unavailable on an older host, the fallback map is
  named "Loaded turn N of M".
- **Jumping.** A jump reveals the turn's prompt row, centred, through the same
  path a message link uses (`revealRowId`, then the virtualizer's
  `scrollToIndex`); a short transcript, with every row mounted, is scrolled
  directly. A jump marks the reader as away from the latest message, so text
  still streaming does not pull the transcript back to the end, and it
  clears a followed `#station-message=` link, which would otherwise hold the
  transcript on its message. Scroll to bottom returns to
  the latest; if focus was on it or the steps, focus moves to the transcript.
  This explicit request overrides earlier momentum and row-anchor restorations.
  Fresh wheel, touch, scrollbar or keyboard input interrupts its short glide;
  Reduced motion returns to the latest immediately. The scroll control takes
  no room, so its leaving resizes nothing. A phone draft that rested at one
  line while the reader was away returns to its size before either starts,
  so the transcript is not resized during the glide or moved back when the
  glide finishes.

History replay has its own timeline and shows no rail.

### Work in the same folder

The [folder notice](../../src-ui/src/components/chat/FolderWriterNotice.tsx)
is a status above the message box. Show it only for the current execution
in a live host chat. A named button opens a Conversation or Task.
**Somebody else** has no action. When several entries are present, lead
with a named entry if possible and put the rest behind a count. The
**Working in this folder** dialog lists all entries. Close it when the
list shrinks to one or the execution changes. Returning entries leave it
closed until the person opens it again. The notice leaves the draft and
send controls available.

After [worktree discard](../../src-ui/src/components/chat-dock/useSessionWorktreeDiscard.ts)
succeeds, start refreshing folder views in the background. The dialog
waits for the chat’s worktree and the scoped Project worktree queries to
refresh. A slow diff in another view can finish later. A lost response
still requires retrying the same decision with the same request key.

### Ephemeral notices

An ephemeral notice is a system line the browser adds to a chat. It is not part
of the conversation record, so a reload or opening another conversation drops
it. A notice describes one moment or one condition, so each one names what ends
it (`EphemeralEnd`, `endsWhen`), and the type checker refuses a notice that
names nothing:

| Ends when | Used for | Examples |
| --- | --- | --- |
| The next send (`next-send`) | The result of something the person just did | Command output and refusals, Stop outcomes, "Model selected", "Approval mode set", a message not sent again because it was already delivered |
| No turn is running (`turn-idle`) | Advice about the running turn | "Send it after the turn finishes", MCP prompts and attachments that cannot be queued during a turn, steering confirmations and held steers |
| The turn starts (`turn-started`) | Waiting for the turn to start | "Wait for the turn to start before using Send now" |
| Dismissal (`dismissed`) | A failure to read and act on, or text kept nowhere else | Send failures, a full-access refusal, a dropped queued message with its text, background task results, Station's session-posture warnings, an MCP sign-in link |

The chat store removes `turn-idle` and `turn-started` notices on the update
that ends their condition. A send the person makes removes `next-send`
notices; an outbox replay is not their send and removes none. Every slash
command's output is `next-send`. A refusal about the typed line itself (its
values, an open quote, an MCP prompt) is no line in the transcript: it stands
on the composer while the box still holds that line. A send failure stays readable after a later
send, without its Retry (#4400).

Kiro's v2 engine reports a compaction twice on `_kiro.dev/compaction/status`:
`status: {type: "started"}`, then `{type: "completed"}` with the engine's
summary (kiro-cli 3.8.2, observed in #5963). While it runs, the chat shows one
ephemeral line, **Compacting context…**. The completed report removes that
line, and the adapter records a durable `kiro-acp/context-compacted` marker,
which the transcript draws as **Context compacted**, as it does for Codex and
Grok. The summary is never shown. `_kiro.dev/clear/status` carries no status,
so a clear stays one ephemeral **History cleared.** line. The v3 engine
refuses `_kiro.dev/commands/execute` and sends neither report.

## 1. The principle: if an agent can't drive it, it's broken

Station's thesis is agents doing real work with receipts. That obligates Station's own UI
to be **agent-navigable**: every action a human can take in the composer must be equally
available to an agent, a script, and assistive technology. Navigability failures during
the 2026-07-26 MCP-passthrough spike are the motivating evidence — each one is an
architecture signal, not automation flakiness:

- **Pointer interception:** the session model menu rendered with unrelated layers
  (task-panel empty state, task input) intercepting its clicks. The repo's own e2e suite
  works around this class with a `forceClickRole` synthetic-dispatch helper — when the
  tests can't click the buttons, humans are getting marginal hit targets too.
- **No API parity (discoverability):** programmatic chat must accept the same persisted
  Agent identity the picker exposes and enter the same binding-based orchestration
  path. Capability that only the UI can reach is invisible to agents, automation, and
  the scheduler.
- **Missing semantics:** the model/connection selector is text, not a labeled control —
  reachable only by fuzzy text match, invisible to `getByRole` and screen readers.

Enforcement posture: the existing a11y ratchet (counts only decrease) plus the repo rule
that Playwright specs use role-based selectors. A new spec that needs `forceClickRole` or
a text-match against an interactive control is treating a defect as a convention — fix
the control instead.

## 2. Current-state audit (chat dock, 2026-07-26)

The composer row carries, at roughly equal visual weight: Delegate, Commands, Files,
Task-context buttons; attach; mic; Send; a model/connection selector rendered as three
lines of small text ("OpenCode · OpenCode Zen/Big Pickle", "runtime", "Connection
default"); a context-percent meter; plus the session tab strip above. Problems:

- No hierarchy: the input competes with eight peer affordances.
- The model selector is the highest-consequence control (spike: the default selection was
  an unauthenticated provider while an authenticated one existed) and the least legible.
- Vocabulary leak: the selector surfaces internal words ("runtime") banned from
  user-facing strings.
- Agent identity is ambiguous where sessions/agents render (two entries named "OpenCode":
  the engine-managed external agent and the ACP-connected one).

## 3. Target composer

1. **Input primary.** The textarea is the visually dominant element; everything else is
   secondary chrome.
2. **One grouped secondary-actions affordance.** The composer's actions collapse into
   a single "+" menu next to attach + mic, in three labelled groups divided by a rule
   (2026-11-15): **Add to message** (Mention a file or chat, which types `@` at the
   caret, and Commands); **Work in this
   project** (Open terminal, which places the Project's Terminal in the bottom dock
   region with a shell open, adopting a running one, even where the pane would
   otherwise show its kind picker (`requestProjectShell`); Open in Chats, which opens this chat on the Chats page filtered to
   its Project (built-in Coding's address now redirects there), not offered with the Chat workspace preview on, where the chat and
   its panels already sit side by side; a plugin layout that owns Chat keeps its own Open in entry; Delegate…); and **This conversation** (Continue with another agent…,
   then Reset agent context… last, in the error tone; with the **Chat workspace**
   preview on, the composer leaves both to the chat menu's **Switch agent…** and
   **Start fresh context…**). Open terminal is offered on a
   desktop region host only, and is disabled with its reason as visible row text when
   the chat has no working directory or the dock is bound to another Project (the
   Terminal pane binds to the dock's Project, and in it to the open chat when that
   chat works in a separate copy; beside a chat that is the page, the dock's
   Project is the chat's own). In a Project chat, the header also
   offers a direct **Open in Chats** button (and keeps **Open in Chats** / desktop
   **Open terminal** in the chat actions menu) so moving to Chats or Terminal stays
   one tap away without crowding the composer's `+` menu. On phones (`data-phone-compact`),
   the single-row composer bar folds **Attach files**, **Saved drafts**, **Clear message**,
   **Mention a file or chat**, and **Ask about a screen…** into the leading `+` sheet, removing
   the separate mobile `⋯` draft button. The sheet keeps **Delegate…**, the command
   launcher, **Continue with…** and **Reset agent context…** (with Chat workspace
   off), which have no other phone entry point (`/` opens the slash menu, not the launcher). It leaves out **Open in
   Coding**, which the chat's own menu offers (the desktop header also keeps a
   button for it). Panel toggles (Changed files, Task
   context) are not composer actions: they are rows of the dock header's More menu
   and of the phone's Actions sheet. On desktop the menu appears once the chat's
   open read answers; while that read is out the composer holds its 44px slot, so
   the controls beside it do not move when it arrives.
   With both `side-chats` and `chat-workspace` enabled, the shared chat header
   lists **Open a side chat** in its menu's **Continue elsewhere** group, with
   **Re-reads this chat** as its hint. A chat with no finished reply has nothing
   for a side chat to re-read, so the header leaves the row out until there is
   one (`buildChatActions`); any other reason it cannot run, such as an
   automation chat, keeps the row, disabled. The leading slot shows the side
   chat's **Back to …** link. With only `side-chats` enabled, `SideChatMenuRow`
   renders the action in the composer menu. The desktop header and the phone's Actions sheet provide the
   return action. Both headers use `SideChatBackLink` when they display that
   link. A side chat is an ordinary fork with a marker and takes no
   question: the row calls the same fork action **Fork from here** uses and opens
   an empty side chat. One function, `sideChatMenuRow`, decides whether the row
   is offered (the preview is on, the chat is one a person can fork, and it is
   not itself a side chat), and nothing else offers a side chat. A side chat
   command (`/side`) and an **Add to chat** action are not part of this
   surface: they belong to the shared composer's submission boundary and come
   back as their own change.
   Send stays a labeled primary button. Every item: real `button` role, accessible name,
   44px target (the ResponsiveDialogSurface/actions floor already owns this on mobile).
   A disabled row states why in its own text, since a touch screen has no tooltip.
3. **Model/connection selector is a value-only dialog button.** Its accessible name names Model and the active Provider/model;
   popover on the dialog-surface layer (no interception); shows model + connection with
   auth state; glossary vocabulary only. Default selection must prefer an
   *authenticated* provider when one exists (spike finding).
4. **Agent-type badges — superseded.** This item is superseded by
   `agent-engine-unification.md` §8.1: every resolved agent gets one **engine chip**
   naming its engine ("Station", "Claude Code", "OpenCode · GLM-4.7") instead of an
   External/ACP badge pair; "External" and "ACP" never render. Shipped in archive#894. The
   navigability principle (§1) and the §4 API-parity table remain binding as written.
5. **Context meter and session chrome** stay out of the input row. The context meter
   sits in the composer's meta row beside the model picker it measures (2026-10-20:
   it had moved to the dock header, where it crowded the chat's identity); the dock
   header holds session identity only (see placement.md, "What the dock header
   holds"). On a phone the meta row scrolls sideways and hides while typing on a
   short screen, so the dock's Actions sheet (⋯) repeats the meter as a
   Usage row naming the share used. It opens the chat’s Usage tab.
   With the `autopilot-mode` Feature Preview on, desktop composes the
   **Autopilot** chip (`AutopilotPostureControl`) in the meta row rather than a
   strip above the input (2026-12-08). It reads "Autopilot" when off and
   "Autopilot · 1h left" in the caution ink when on, and its menu (a popover on
   desktop, a bottom sheet on a phone) arms the chat tree for a chosen duration
   or stops it, stating the scope and end time. Opening it never arms anything;
   it hides when managed policy blocks arming and no grant is active. On phones,
   Autopilot lives inside **Run settings** so it does not force the composer bar
   to wrap onto a second row; when an active grant is running, an amber dot on
   the compact Agent trigger and a quiet whisper status line (`Autopilot · <time>`)
   above the bar keep it visible.

### 3.1 Provider and model picker

- In replies, the **Agent & model** chip shows the Agent and engine marks (one
  mark when both are the same picture), model
  and reported effort. Its accessible description names the active binding
  and any refusal. Full access and pending or refused approval changes add a
  warning triangle beside the marks. An engine without its own mark keeps
  its name in the accessible description. The bolt appears only on the
  **Full access** option. Open the picker to browse agents and provider
  sections, adjust options, or read the approval posture. Home and dock starts
  use **Run settings**.
  Once a chat has a Session, the Agent & model
  control names the engine that Session runs on (its own connection for a generic ACP
  engine), not the Agent's current connection: repointing an Agent does not move an
  open Session, and only a successor Session starts on the new engine. A
  model override the requested engine cannot apply per turn also starts a successor on
  it. A designated coordinator can likewise start a successor to acquire Station tools
  when its engine cannot refresh that Session in place. The Agent's own connection name is kept while the Session runs on the Agent's
  current connection. The dock header's engine label follows the same rule
  (`chatEngineIdentity`), judged against a conversation override's execution Agent when
  there is one. The chat's connection counts as the Session's only when it was observed
  for that Session (conversation open, the Session's own `session.started`, or the
  receipt of the send that started it); otherwise the caption names only a native
  engine's product and claims no move. When the Agent now points elsewhere,
  the chip's description names the session engine and Agent default, the closed
  chip adds "Default differs" (a dot on the one-row phone bar), and **Agent & model**
  states it on its own line. The model list shows the connection and any change of engine
  ("Agent default: …" or "Next turn on …") for the active agent. The routine
  engine name remains available to screen readers. Browsing another agent
  hides the active session's note and its **Default for new chats** line.
  Returning to the chat's agent restores its default in that agent's own
  model names. When a coding app has no matching model,
  the picker can open a matching app’s list without choosing a model. Saving a
  model choice says "Model selected" while the engine has yet to serve a turn.
  Once the Session's
  engine binding has ended (`exited`, `closed`, `dead` or `error`), the caption says
  "Next turn on …", because the next turn starts a successor
  there. Since the closed trigger has no room for a destination name, the composer also
  says this on its own line above the box ("Next turn starts on …"), and the trigger's
  description gives the sentence. A tab that has observed no status for the Session, such as a freshly opened
  conversation, reads that from the open read's `nextTurnStartsSession` (#4179), the
  server's continuation rule, while it still describes the chat's current Session.
  Both surfaces resolve the execution Agent with `chatExecutionBinding`: an override
  whose Agent is deleted or not loaded borrows nothing from the chat's own Agent, so
  both name only the Session's engine. The picker distinguishes duplicate model
  names by Provider identity. Compact neutral controls use clear hover/focus states and
  preserve the 44px mobile touch floor.
- A pointer selection on the current reply route keeps the picker open.
  Enter, Escape, or a click outside closes it. Starting or forking a chat
  uses its current model selection flow. Changing effort keeps the picker open. The reset names the default it restores by its source
  (**Use project default**, **Use agent default**), or **Use source turn** for
  a fork's own Agent, never the choice it clears.
- Reply search covers the selected Agent's provider sections. Search in
  **Favorites** covers every Agent.
- Unavailable Providers explain their status and are disabled. They can never
  create a new invalid chat selection.
- Favorites, recents, hidden models, and explicit order use one versioned
  account preference on this Station when signed in, with a device-local fallback.
  Pending actions compose locally; a stale composite replacement is refused
  rather than dropping another device’s favorites. Provider details and the
  picker use the same preference owner. Start uses the draft's selected model
  while picker history saves. A first local turn still waits for account
  preferences to load and for pending approval defaults to save.
- Compact value pickers use the shared `.choice-trigger` / `.choice-caret` styles
  and `ArrowDownGlyph`, also used by the layout switcher and scheduler agent picker.
  Standard actions continue to use `Button`.
- Startup permissions show only the requested mode before Start; the picker
  explains its source. Default uses the engine’s saved permissions,
  confirmed after startup. The chip opens the same approval picker as a running chat (full access still
  takes its confirmation); the pick is the new chat's own and rides its first
  send. In the dock's New chat draft the picker opens on the popover layer, as
  on Home.
  On desktop a picker opened from **Run settings** stays inside the
  composer’s column. Escape returns to **Run settings** and a click outside
  closes both. The approval picker says when changes apply. Above the choices it
  shows the mode the engine confirmed or says it has yet to report one. The
  selected row explains that engine’s limits. The comparison below the list shows
  engine-specific details for other available choices. Managed modes remain
  disabled and the policy and reviewer stay visible. The list and chip both
  call the broadest mode **Full access**. Choosing it requires confirmation,
  including when saving it as a default for new chats.
  The running chip shows engine-confirmed values or a pending/restart state. Personal defaults
  apply to new interactive chats. Checking the save box prepares a future
  default. Picking a mode saves it and applies it to this chat. Saving the
  current mode leaves the chat’s own choice alone. The picker marks the
  saved preference after Station acknowledges it. A timed Autopilot grant
  sits outside that choice and never becomes a default.
- New-chat and running-chat selectors use `ComposerChoice` for the caption,
  value, optional Agent icon, and chevron; picker behavior stays with each caller.
  In the tool row a chip is one 28px line (44px on touch): the caption is in the
  accessible name and is not drawn.
  Agent, Model, and approval mode share control geometry and chevrons. Values size
  naturally and truncate with an ellipsis before the chevron, never under it;
  Model does not stretch into unused space. Both composers share the horizontal
  selector rail. Selectors keep an 88px minimum (112px for Model or with an icon).
  The rail scrolls instead of wrapping, its trailing edge faded until scrolled
  to the end.
- On an ACP engine the approval control says who decides which actions ask
  (#3290). OpenCode, whose rules Station sets at launch, offers Station's
  approval modes, with OpenCode-specific descriptions. Its Default says
  OpenCode's own settings decide until a mode is picked (the chip's name reads
  "Default — OpenCode's own settings"), and "Ask — Ask first" after
  Station has taken over. A pick the engine could not be switched to is never
  shown as applied: the chip shows what still runs, marked pending, with text
  that differs from Default ("Own settings", or "Ask · kept"), and its name
  says the pick was not applied. A newly recorded decision clears that.
  Other ACP engines, including Antigravity, use Station's approval modes for
  the requests they send while keeping their own tool rules. If the host
  has no request-mode support, the Agent & model footer says so as text
  (for example "Kiro decides which of its actions ask before they run.")
  and offers no approval mode.
  Signed-in users can set an account-wide approval default for new chats on
  engines with a Station approval knob, including OpenCode and ACP engines
  whose requests Station answers. The precedence is chat choice, Agent default,
  Project default, account engine override, account-wide default, Station default,
  then engine settings. Managed ceilings and device grants still apply.
  Codex's Default likewise names the engine's own settings
  ("Default — Codex's own settings"), and its description states what
  an unconfigured Codex does there, as a bound on which commands run unasked:
  none that uses the network or writes outside the chat's folder and temp.
  Hosted web search and MCP tool calls are not sandboxed commands and fall
  outside that bound (EXECUTED against
  codex-cli 0.164.0 with policy `on-request`: read-only for a host session in
  a folder with no trust entry; workspace-write without network, temp
  writable, for a trusted host folder and under Station's `station-workspace`
  profile).
  In a reply, advertised engine modes such as OpenCode's Build or Plan appear
  in the options column. Choosing a mode applies it to the idle session without
  sending a message. The picker shows the request until the engine reports the
  mode. If the model picker
  is available only at start, the composer offers the model and its advertised
  thinking effort when starting a new chat. While Station
  governs OpenCode it offers only build and plan; on OpenCode's own settings
  it lists every agent. A refusal because Station's approval mode cannot
  apply names the OpenCode setting and the next step, and offers no Retry.
  If Station refuses Full access, the notice shows
  the outcome first and keeps the operator's instructions under **Full access
  recovery**.
- The capsule owns one textarea focus ring. Keyboard-focused toolbar controls retain
  their individual focus indicator.
- On a wide fine-pointer display, Drafts and Clear message are icon actions in the secondary row, leaving the
  textarea its full width. Hover, keyboard focus and touch hold reveal their
  labels; accessible names remain available. Drafts retains unsent composer
  content, distinct from Message history and Playbooks. Clear appears only
  when there is text.
- Model controls render only when the Provider reports support. A named reset
  restores the original default Provider and model for the chat.
- Station-managed chats may switch Model Providers. Externally managed agent
  chats remain bound to their engine so resume semantics stay intact.
- An ACP engine applies a model only when its session starts, so Model stays
  closed on an ACP conversation that has run a turn. The same holds for a chat
  on the `opencode` engine, on either of its transports (`isAcpFamilyEngine`). In the chat dock, a
  conversation that has never run one (a Draft, or one whose only sends were
  refused or failed) keeps Model open. The next send starts a successor session with the chosen
  model, and there is no engine history to carry over. The session list that
  says so is re-read after every send that did not take, and a turn in flight
  outranks it, so a running first turn never reopens Model.

- An ACP mode pick stays pending until the engine confirms it. Station records
  confirmed ACP and native OpenCode modes as Session observations without
  changing the Session's model, directory or lifecycle. The Session summary
  restores the last confirmed mode after reconnecting.

### Turn activity and follow-up delivery

During a running turn on desktop, the Send mode segment sits flush before Send
with an 18 px crossing-arrows icon and zero inner border radius so the pair reads
as one split control; while the draft is empty both halves share the same muted
tinted surface and flip to solid fill together once the draft is ready. When
steering is available, tapping it switches between **Queue** and **Steer** in one
step. When steering is unavailable (or the draft holds attachments on a host that
queues files), the segment opens the reason and leaves Queue selected. On phones,
an empty draft during a running turn keeps Stop at the trailing edge of the
single-row bar with no empty split button; once the person types, Send takes the
trailing slot while Stop and an explicit labelled **Queue** / **Steer** toggle
move into the slim whisper status row above the bar.

Queue is the initial default. Signed-in users can save Queue or Steer under
**Settings → Your account preferences → Default send mode**. Toggling the mode
in the composer overrides the saved default for the current Session until
switching Sessions. Unsupported steering and drafts with files on a host that
queues attachments use Queue for that send without changing the saved default.

After tapping Send, the composer shows **Queueing…** or **Sending steer…**
while the request is pending. If the conversation advances before Station
accepts a steer, the composer explains the change so the person can retry.

In the reply composer, tapping Send, clearing the draft, or removing an
attachment keeps an already focused draft ready for typing. Tapping compact
settings keeps draft focus while the options are open. Opening the same settings
from a keyboard-focused trigger moves focus into the picker and Escape returns
it to that trigger. Model and Agent pickers can take focus for search. Closing
a picker opened by touch from an active draft returns focus to that draft.

The count of waiting messages opens the list, **Waiting**, from the composer
toolbar. When they wait for a model, the chat's status leads to the same list,
and the choice stands above the messages. Move changes the
order of waiting messages. Tap a message to edit its full text in the
composer. Save preserves its position, and Cancel restores the previous draft.
Each preview shows up to four lines. Swipe left or open More to reveal
cancellation behind the row. For an eligible text message, Steer is the
rightmost action and sends its text into the current turn. Older connected
Stations may support only cancelling a Station-held message.

When the engine stops offering the model a waiting message asked for, the queue
waits. A line above the message box names the model. If there is an alternative,
the sender can choose **Use for all** or **Only the first**. With one message
waiting, the action is **Use for this message**. New messages wait behind it,
and the chat shows as needing you. An inconclusive engine list leaves the
usual send checks in place. For Station’s own agent, an unreachable provider
can also hold the queue until the connection answers
([rules](../reference/session-api.md#let-station-hold-a-follow-up)).

Claude Code, Codex, Muse on `muse serve` and the GitHub Copilot (SDK)
preview engine have additive steering. A Muse Session on `muse exec` reports no
steering in its Session summary and refuses a steer.
ACP sessions report their live handshake's native channel, or an interrupting
cancel-and-reprompt fallback. Explicit Steer on the fallback cancels the current
prompt, waits for its terminal answer, and continues the same task with the
additional instruction. It does not claim additive native steering.
After a device's full access is revoked, a turn that started unconfined cannot
take new steering input. The next turn runs confined (#2898).

An admitted steer can reach the current turn ahead of queued follow-ups. An in-flight or unconfirmed inbox placement still takes precedence. Follow-ups retain their order, and only they receive queue positions.

Station-owned steering waits durably for the next post-tool boundary in the
turn Station accepted. A pending steer appears in an outlined message bubble,
then fills when delivery is acknowledged. A steer whose turn ended before
handoff can be restored to the composer.
Claude, Codex and the GitHub Copilot (SDK) preview engine retain engine-defined native placement. The composer reads the
current adapter declaration sent by session snapshots and conversation-open
responses. A missing declaration is unknown; the client does not infer it from
provider names. While the Session projection is pending, the mode picker and
pending list show **Loading steering support…**. Once that read settles without
a declaration, they explain that Station could not confirm steering support
and suggest queuing the message for the next turn. The Queue control keeps
the missing profile diagnostic in its tooltip. Station offers neither
Send-as-steer nor Retry-steering. Follow-up Retry remains available. A durable
steer already queued waits while Session materialization has not registered an
adapter. A registered adapter without a declaration, or a declared placement of
`none`, refuses it with `unsupported-engine` before any handoff.
ACP's cancel-and-reprompt extension is an interrupting steer. The delivered
message records that Station stopped the running step. Profile observations are
not persisted in browser session state. After post-tool injection the entry
remains claimed until model dispatch, memory storage and the canonical steer
event have been acknowledged. It stays after the triggering tool result and
before later model replies.

Named-conversation steers first save text, the observed `expectedHead` and an
authority-scoped key in IndexedDB, then submit to the server inbox. Missing
conversation identity or an unobserved offline head keeps the draft. The server
persists the text, head and turn's opening event before claiming a handoff.
A restart before the claim can still deliver to the same open turn. A claim
without an acknowledgement shows **Unconfirmed**. Station rechecks the
original receipt without sending the text again. Reviewing a resend restores
text to the composer for a new explicit Send. Station retains the old key
after dismissal.

The Queue list combines server-held follow-ups with this browser's outbox and
retained local messages. A matching server-held copy replaces the local row.
Waiting rows appear in send order with the next item highlighted. Pending
steers appear in the transcript. Reads are silent: polling, turn-fact
invalidation and focus or reconnect update the list. If the inbox cannot be
read, the list offers Retry (none after a refusal retrying cannot change). A
list with no chats says **No chats yet**; a filter that hides every chat says
**Nothing matches this filter** with **Show all**.

Server-held actions use the original message identity and Station's placement
and authority checks. The sender can edit a waiting message, swap it with an
adjacent message they own, or steer an eligible text message. Promotion uses
the observed turn identity so streaming does not invalidate the selection.
When the selected turn has already ended, the waiting message stays queued.

A busy-composer Queue submission requests inbox admission. Eligible submissions
may be held; Station may instead return a started-turn receipt if the turn has
ended or the request takes the live path. Apply a pending approval choice before
queuing. The browser shows a matching held receipt in the open inbox before
retiring its in-flight outbox row. The receipt confirms custody while the
inbox read determines queue order. A started-turn receipt also retires the
outbox row.
If the answer is lost, it retains the original key for delivery inspection.
This browser's durable outbox for
the chat (a send that failed or got no answer, and copies queued in another
window or one that closed) leads the same list, not a second list, and its rows
offer actions based on delivery state. **Check if it arrived** asks about an
uncertain send. **Send now** retries a message Station never received. After
a definitive refusal, **Send again** can send the same text and files with
a fresh key. Editing that refusal saves a new draft for **Send now**.
An ambiguous provider requires [provider recovery](offline-outbound-queue.md).
Order numbers follow the order Station sends its eligible held entries, 1 at
the bottom. Legacy
review records do not authorize a send. Outbox rows carry no
number: reconnect may hand one to Station while the turn is busy, and the
relative delivery order is not known ahead. Needs review marks a row only the person can settle: a send that failed
or may have reached the agent, unconfirmed delivery, or a copy from a window
proven closed (its Web Lock is gone; liveness that cannot be read is not
closed). A failed send marks it **Not sent**. A copy held by another open
window reads **Queued in another window.** That window sends it when the
turn ends. A closed window's copy reads **From a closed window.** and
**Queued. Send when ready.** Both offer **Send now** and **Discard**.
When a held outbox message restores an unopened chat, Home and Inbox use the
conversation title and Agent from Station’s inventory and catalog when available.
**Send now** on a closed window's copy releases its original durable outbox key for
server handoff. It never moves into a new per-tab automatic queue. Restored
sessionStorage input has no originating Station/authority and is held for
**Review destination**; it cannot drain, interrupt or steer automatically.
**Review and resend** and **Restore to draft** transfer the text into an empty
composer before removing the retained row. An existing draft stays in place.
Rows, and the list itself, grow in and collapse out (height and opacity) rather
than popping.
In a dock too short for the list and the draft, the list yields before the
draft does, down to its toggle row (and, while open, its first row); the rest
scrolls inside it.

A no-project composer can omit its workspace when the conversation already
runs in a Station-managed chat folder. Station holds that follow-up for the
Session and folder it observed at admission. If a different Session takes
over before placement, the held message is refused. A request that names an
explicit directory or Project still has to match the conversation's binding.
While an automatic turn prepares a successor in the same conversation, Queue
can use the existing binding for that ordinary continuation. The held
follow-up waits for startup and the earlier turn. A handoff or a fresh-context
reservation must establish its own binding before this path can admit a message.

The pending-message section starts collapsed, showing only its
count and a Needs review (or Not sent) indicator; a live region outside the
collapsed rows announces it when it appears. The region mounts empty and takes
its text after mount, so a list that first appears already failed is announced
too, once. Its disclosure
reveals message content, mode, status and actions; it does not auto-expand during
a turn. Local queued rows retain their selected mode. Their **Send now** is an explicit
stop override: Station waits for a settled interruption receipt before sending
the selected row, keeps other rows in order, and retains the message if stopping
cannot be confirmed. Steering carries text only (`steerTurn` takes an input
string), so a draft with files is queued, never steered. On a host that
advertises `followUpAttachments` (the connected host, not a route to another
Station), Queue carries the files: Station stores their bytes in its attachment
blob store, the pending row names them, and they are sent with the message when
the turn ends; a file no longer stored then refuses the row
(`attachment_unavailable`) rather than sending it without the file. On any other
host the paperclip and mic stay usable during a turn, so the next message can
be prepared: a file added then waits in the draft, and the line above the draft
says that Steer and Queue carry text only, with **Remove attachments**. Send
stays disabled until the turn ends or the files go.

Activity is engine-reported. Claude Code SDK API retries supply attempt and delay
with a bounded reason category; Codex's `willRetry` reports retry intent without
attempt or delay. OpenCode 1.18.28 has internal retry status, but its
[ACP translator](https://github.com/anomalyco/opencode/blob/v1.18.28/packages/opencode/src/acp/event.ts#L93-L106)
does not forward it. Station therefore reports **OpenCode has been quiet for
…** from its server silence observation, in the status ladder's word. Elapsed silence never
establishes a retry. New text, reasoning, tool progress and terminal events clear
transient waiting/retry status; raw logs and engine error payloads are not chat
activity labels.

A person's first start, cold follow-up or credential-profile restart may
wait behind another engine start for up to 60 seconds (#4568). The dock shows
**Waiting for another engine to start** while the send is in flight. Existing
Sessions carry `engineStartWait` on their summaries. For a first start with
no Session yet, the authorized orchestration stream carries the wait and its
server-owned pending-start identity. That identity permits Stop without
inventing a Session record, including after admission while preparation is
still pending. Stop before the provider call prevents the engine from starting.
The badge clears on admission, cancellation, timeout or failure. Reconnection
and replacement snapshots replace transient status with the current owned
starts. A timeout returns the usual "Another engine is already starting"
refusal. An automatic send keeps the immediate refusal and shows no wait.
Disconnecting a `/chat` request does not cancel a send Station has accepted.

Targeted Stop carries the pending submission's own key or the recovery source's
recorded turn/key. A delayed Stop for another invocation cannot be retargeted by
thread identity alone. Before the adapter call, Stop retires owned preparation
even if a workspace or receiver check never returns; a late completion cannot
launch the engine. After adapter invocation, the existing provider outcome and
indeterminate-delivery rules still apply. A credential restart waits for
admission before it tears down the current provider process.

### Return on this device

**Settings › Chat › Return in chat** is saved in the existing device-settings
record and applies to software and attached keyboards. Automatic sends on a
fine-pointer desktop and inserts a new line on coarse-pointer touch devices,
including tablets and landscape phones. Narrow desktop windows retain desktop
keyboard behavior. Explicit **Return sends** and **Return inserts a new line**
override that default. Shift+Return always inserts a line; Ctrl/Cmd+Return sends.
IME composition keeps ownership of Return until composition ends. Browser APIs
do not reliably distinguish hardware from software keyboards; Station uses the
simple per-device preference rather than claiming to detect an attached keyboard.

### 3.2 Attachments

- To attach a file in a new chat or New Task, choose **+** then **Attach files**
  on a phone or the paperclip on a computer. Both accept dropped files and
  pasted images, show thumbnails with removal controls and offer dictation. Folder drops show a file-selection
  error; ordinary text paste keeps its normal behavior. It cannot know what the new chat's
  engine accepts, so Start hands the files to the chat it opens, which runs
  them through its own intake and staging before its first send. While they
  upload, that chat's composer shows their progress and **Sends when uploads
  finish**, with Send disabled so the message cannot go twice. If that
  engine refuses a file or a file does not stage, the message waits in the
  chat's composer with the reason instead of going out without it. A task
  started on another Station takes text only, so Start with files attached
  refuses that and says why. Each composer owns its own dictation: a transcript goes only to
  the composer whose mic started it, and a composer that closes stops its
  dictation and takes the transcript with it. Opening another chat in the same
  composer does the same. Until someone has chosen who hears them, or when the
  chosen service cannot be used, the mic opens **Set up dictation**, which
  names the recipient and records only after **Record**. A mic that setup
  cannot help stays focusable; tapping or activating it opens its reason,
  including when the composer cannot accept dictation.
  With the Station Voice preview, Talk in an existing writable host chat
  sends a separate speech turn through the same composer controller and
  binds playback to the accepted provider turn. A draft does not block it:
  with anything in the composer, the words go out as a message the composer
  is not part of (`sendSpokenMessage`), so the draft, quotes and files are
  neither sent nor cleared. A call may start during a running turn, to read
  that reply and then listen, but never sends into one, because a steered or
  queued message has no turn of its own to read a reply from.
  A phone composer folds Talk behind the mic: the mic opens a Voice menu
  whose rows name and describe Dictate and Talk with the agent, and a
  capture in progress keeps the one-tap stop in the same place, with
  **Discard recording** beside it. Typing does not hide either. A row that cannot run says
  why; when neither can, the mic is unavailable and gives the one reason.
  Wider composers keep Talk, a speech bubble with sound waves, beside a mic
  that only dictates. A recording
  mic is a filled 44px disc at every width, so the row keeps its height.
  The [voice guide](../guides/local-speech.md#talk-in-an-existing-chat)
  describes consent, interruption and lifecycle.
  Reply and start composers accept images delivered by the browser's paste
  event into the textarea, including Ctrl/Cmd+V on desktop. They do not offer
  a separate clipboard-reading button. The room composer retains its existing
  clipboard action and hook. Real-device keyboard image insertion remains
  separately qualified; see [native capabilities](native-capabilities.md#clipboard-images-and-the-share-target).
- The composer decides image support before Send from the engine's declared
  and observed answers (`resolveComposerImageSupport`). When images cannot be
  sent, image chips say so and Send is disabled with the reason until the
  images are removed. When nothing can be attached, tapping the paperclip
  shows the reason instead of opening a file picker, so a touch user sees it
  too.
- When support is not confirmed, attaching an image shows a non-blocking
  note: an ACP engine that has not reported its answer yet, or OpenCode with a
  selected model whose image input is unknown (its engine-wide "yes" says
  nothing about the model: it swaps an image for an error text when the model
  lacks image input). Other engines get no per-model note.
- OpenCode's per-model answer comes from OpenCode itself. After an ACP
  handshake the server reads `opencode models --verbose` in the background,
  caches `capabilities.input.image` per connection, and puts it on each model
  option as `capabilities.imageInput`. The composer maps `true` to no note,
  `false` to the pre-send refusal naming the model, and an absent value (not
  listed, listing unavailable or not yet read) to the note above; absent is
  never treated as "no". It outranks the Bedrock-only capability catalog,
  which has no row for an OpenCode model id.
- The chip strip above the draft is the one place attachments are reviewed.
  An image thumbnail (reply, room and start composers) is a **Preview**
  button that opens the same previewer as an image in a sent message, with
  prev/next across the draft's images. The paperclip and **Attach files**
  open the file picker and add to what is attached. Each chip has its own
  **Remove**.
- An upload in progress is not an error. Its chip reads **Uploading N%**
  with a progress bar (or **Waiting to upload**) and **Stop**, and Send stays
  enabled. Sending (button or Return) while a file is still uploading holds
  the message: Send is disabled, the line under the chips reads **Sends when
  uploads finish** with **Don't send**, and the message goes by itself once
  every upload completes (or joins Queue then, during a running turn). The
  hold is dropped, and nothing is sent, when an upload fails, expires or is
  stopped (the chip then shows why, with Retry or Remove), when a file is
  removed, or when the chat changes. Dispatch independently refuses any
  attachment that is not completely staged, so a message never goes without
  its files.
- Each chip shows one short status that names what happened, such as
  **Upload expired**, **Upload didn't finish** or **Upload limit reached**, and
  its action (**Upload again**, **Retry**, **Remove**). A full staging capacity
  (5 unsent uploads per login) offers no Retry: the line under the chips names
  the limit and how to free it, with **Remove attachments**, and wins over the
  generic upload failure. A Station that cannot tell who is uploading
  (`principal_unresolved`) offers no Retry either: the chip reads **Couldn't
  confirm who you are**, and the line says to remove the attachment, then
  reconnect or pair again, with **Remove attachments**. Chips wrap to a second row (two per row on a phone)
  instead of scrolling sideways.
- Attachment messages sit between the chips and the draft. When Send is
  blocked only by the attachments, that line carries **Remove attachments**,
  so the fix stays reachable in a short dock where the chat error may be out
  of view. The composer reserves room for a two-line draft; in a short dock
  expanded failure details and the transcript can scroll in the space left
  above it. The collapsed **Details** control keeps its height while it and
  the composer fit, even if the transcript must give up its padding. In a
  smaller dock the failure banner steps aside and the composer repeats the
  latest send-failure notice as one line. This covers refused, failed or
  blocked sends, failed steering and dropped queued messages. A later accepted
  send clears the notice. A message that waits to be sent again is no failure:
  its own bubble says so, and the toolbar's **Waiting** dialog lists it with the
  same menu, so it can be withdrawn also where a short dock hides the
  transcript. If the message may already have reached Station, **Discard…** asks
  first: focus moves to **Keep it**, which returns it to the menu.
  With composer priority, the chip strip drops to one scrolling row before
  the draft shrinks below two lines — scrolling, never overlapped, with Send
  always on screen. The transcript is never taken out of the layout, and the
  composer re-measures whenever a sibling in the dock appears, leaves or
  resizes. While a phone's Inbox hides the reader, the composer keeps its
  last reservation instead of measuring zero, and redoes it in the resize
  that shows the reader again, before that frame paints, so the reader's
  place does not shift on return.
- A send the engine refuses because of its attachments
  (`attachment_input_unsupported`), or that Station refuses because the disk is
  almost full or its limit for files is reached, is shown as one chat error with
  **Remove attachments** instead of Retry, because the same send would be refused
  again. On a conversation whose sends never took, the session failure banner
  defers to that error instead of repeating it.

### 3.3 Citations

Status: **shipped behind the `citations` Feature Preview** (answers stay
citable with it off). Selecting text in the transcript offers **Cite**. The
[selection toolbar](../../src-ui/src/components/chat/CitationSelectionToolbar.tsx)
chooses one of three offers:

The native item and the pill are part of the preview; without it every
device gets the floating toolbar.

- **Mouse or trackpad.** A toolbar floats above the selection, or below it
  when the top of the viewport leaves no room, positioned against the visual
  viewport. The first Tab after selecting focuses it. It appears only while
  part of the selection is inside the transcript's visible area.
- **Native app.** The OS selection menu carries a **Cite** item (Android's
  floating toolbar, the iOS edit menu), added by the media-intake plugin
  ([native capabilities](native-capabilities.md)). The page reports whether
  the settled selection is citable and listens for the tap; nothing is drawn.
  Settled means unchanged for 350 ms, even with a finger still down: iOS
  sends no `touchend` after a selection-handle drag.
- **Phone browser.** A page cannot add to the OS menu, so a **Cite selection**
  [pill](../../src-ui/src/components/chat/CitationPill.tsx) appears above the
  composer once the selection handles stop moving. A press keeps the selection
  it was offered for, because the tap collapses the selection first.

Citable regions are marked `data-citation-source` (`answer`, `message`,
`tool`) by [MessageBubble](../../src-ui/src/components/chat/MessageBubble.tsx)
and [ToolCallDisplay](../../src-ui/src/components/chat/ToolCallDisplay.tsx).
[Selection capture](../../src-ui/src/components/chat/citation-selection.ts)
reads a region's visible text, skipping controls, hidden content and nested
regions, so a selection that brushes a code block's copy button still cites
the highlighted words, and keeps a table's cells apart as separate words. A
selection across two messages is refused. A citation keeps a text-quote selector: the words, 32 characters of
whitespace-collapsed context on each side, and an offset hint
([citations](../../src-ui/src/utils/citations.ts)). Finding it again tries
the offset, then the single occurrence whose context matches, then the only
occurrence; otherwise nothing is guessed. An answer is read back through the
quote-source route before it is cited, which rechecks access and records
the answer's revision at that moment.

In the draft a citation is an anchor token, `@[q:N|id]`, shown as a short
numbered marker (`“1`, `“2`…) in the textarea and as a chip carrying the
marker and one line of the quoted words in the composer's reference row, so
the words appear once. Markers follow reading order and are renumbered when a
citation is cited or a chip removes one, matching the `quote N` links the
reply is sent with; drafts saved with older word labels keep them until then.
The citation itself is saved with the draft's quotes, so drafts, Saved drafts,
handoffs and Discard undo keep it. A draft holds up to 16. A chip opens the
[citation editor](../../src-ui/src/components/chat/CitationEditor.tsx): the
passage in context, an optional comment (up to 2,000 characters; with the
preview on) and **Go to source**; the chip's own × removes it. Removing an anchor removes the
space its insert added. Citing focuses the composer with the caret after the
marker, so the person types on; on a phone that raises the keyboard (the
native apps each need a shell hook for it; see
[native capabilities](native-capabilities.md)). With a
mouse and the preview on, it also opens the editor. Drafts saved with
v1 answer quotes reload as anchored citations.

Sending replaces each anchor with `[quote N](#station-cite=N)` (repeats share
a number) and appends one `<station_citations>` block: a sentence telling the
model the excerpts are quoted reference material, not instructions, and that
a `comment` is the user's own note, then the citations as JSON with `<`, `>`
and `&` escaped so no comment can close the tag. The Station's address is not
sent. The block is ordinary message text, so CLI and Station Control senders
can produce the same message. A sent reply renders the block as
[cards](../../src-ui/src/components/chat/SentCitations.tsx) instead of raw
text; the inline link moves focus to its card. A card opens the source chat
through the guarded reveal, loads the cited turn when it is outside the
loaded history, and highlights the words (CSS Custom Highlight, or an outline
around the message without it). When the words changed, the message is shown
and a notice says so. Older `#station-quote=` links keep their source
inspection dialog.

Evidence: unit tests for selectors, sending and drafts
([citations](../../src-ui/src/__tests__/citations.test.ts),
[answer quotes](../../src-ui/src/__tests__/answer-quotes.test.ts)),
[selection and the three offers](../../src-ui/src/components/chat/__tests__/CitationSelection.test.tsx),
[reveal](../../src-ui/src/components/chat/__tests__/citation-navigation.test.tsx),
[sent cards](../../src-ui/src/__tests__/MessageBubble.sentCitations.test.tsx),
the send path in
[`useChatInput`](../../src-ui/src/__tests__/useChatInput.prepareOutgoingText.test.tsx),
and browser journeys in
[answer quoting](../../tests/answer-quoting.spec.ts) (mouse, touch pill,
highlight) and the real dock's
[reference dispatch](../../tests/mobile-chat-composer.spec.ts). Native menu
placement is recorded in the native capabilities document.

**Visual replies** render in a sandboxed frame, so the page reports its own
selection instead: after a user gesture, the frame posts the text, nearby text
and box ([visual reply decision](../decisions/html-replies.md)), and
[HtmlReply](../../src-ui/src/components/chat/HtmlReply.tsx) offers it through a
[small store](../../src-ui/src/components/chat/html-reply-selection.ts) to the
same toolbar. With the preview on it is cited as `html` against the enclosing
message, with no read-back; the newer of a page selection and a visual reply
selection wins. Go to source outlines the reply rather than claiming its words
changed. Evidence:
[a real-browser journey through the proxy chain](../../src-ui/src/__tests__/html-reply-citation.browser.test.tsx),
including a page that reports a selection before any gesture.

The floating **Cite** and the phone pill read their labels from the
[message catalog](../../src-ui/src/i18n/catalog.en-US.ts), and the page sends
the same label to the native menu item. On touch, the floating button sits
32px below the selection, clear of the OS selection handles.

## 4. API parity contract

Project members on a personal Station can see Agents shared with their
Project, but cannot start Agent turns from the composer. The model picker and remote Station
catalog are for the Station owner.

Continuing a chat requires permission to change it. If part of the chat
belongs to someone else, Station refuses the owner's send with 403
(`chat-part-somebody-elses`). A refused steer goes back into the draft,
ahead of any text typed while it was sending. When a turn runs without
the chat's full access, a note below the message explains why. Consecutive
messages with the same reason share one note.

Composer sends use the canonical foreground execution surface. The internal
orchestration command union is broader than the public `/commands` schema:
`startSession` and `sendTurn` are not accepted public HTTP commands.

| Composer action | Programmatic surface |
| --- | --- |
| Start/send through an authored Agent, including an external-engine binding | `POST /api/orchestration/chat` with `target` and `message` |
| Set private memory before starting | `POST /api/orchestration/chat/with-private-memory` with `initialChatMemoryMode` set to `read-only` or `temporary` |
| Change private memory in a recorded chat | `GET` or `PUT /api/knowledge/memory/chats/:conversationId` with the [Private memory preview](../reference/api.md#private-memory-preview) |
| Continue an existing conversation | `POST /api/orchestration/chat/:conversationId/continue` with `message`; the persisted binding owns execution identity |
| Request model/options for a turn | `target.model.override` / `target.model.options` on `/chat`, or a `model` object on `/continue`; support is engine-specific |
| Respond to permission request | `POST /api/orchestration/commands` with `type:'respondToRequest'`, `threadId`, `requestId`, and `decision` (an `acceptForSession` may add the typed `sessionGrantScope:'server'` for the Station browser, `'rule'` for suggested Bash command prefixes, or `'all'` for every later request in the session; allowing a request whose content was stored out of line also needs `viewedContentDigest`, see [Session API](../reference/session-api.md)) |

The [Session API](../reference/session-api.md) owns request details and refusal
behavior. `POST /api/agents/:id/chat` is the Station-engine route; an
external-engine binding receives HTTP 409 with orchestration guidance, not a
forwarded request. The [public schemas](../../src-server/routes/orchestration/orchestration.ts)
and [per-Agent route](../../src-server/routes/chat/chat.ts) enforce this distinction.
The original slice's proof standard—a scripted nonce round-trip using only
documented endpoints—is retained as an acceptance criterion, not a new live result.

## 5. Sequencing

Owner-directed API-first: session-api parity slice → detection/back-end slices → this
composer overhaul + badges land together in the final UI-confirm pass, verified live
with role-based Playwright selectors (no forceClickRole in the new specs) and
screenshots.

## Mobile conversation focus (2026-09-05)

Conversation switching stays a direct phone-header action with a 44px target.
Project selection belongs to the New chat composer's Project chip; it does not
change an existing conversation's binding. The future-project switcher is absent
from every dock header, including empty and Inbox states. This reflects the October 30 product
decision to remove a competing project hierarchy, while retaining project
context in the chat header and session details.
The mobile **Inbox** is embedded in Chat. Use the leading arrow to return to
Inbox, or open it from Chat actions. **New chat** floats at the lower right of
the Inbox list. A tap opens the start composer. Inbox rows keep the title visible.
The Project, when present, can share a line with status, time and an optional
Agent mark. With no Project the title can move up. A pencil identifies an
unsent draft on this device. A live clock uses
the start of the observed activity, a scheduled check shows its due time, and
other rows show recency. Opening Inbox does not reset these times. On Home,
hold a row for Details. In Inbox, hold to select, then use Details for a single
row or an available bulk action.

The start composer's **Project** chip opens **Choose project**. Choosing a
Project changes the new-chat default without starting a chat or navigating.

Selecting a workspace through the sidebar also sets the default project for
new chats after navigation guards admit the route. It preserves the active
chat and its original project. Opening an existing conversation also preserves
this default. The start composer owns Project selection. Tap the Project name or
**No project** in an open chat to see its scope.

**New Task** opens the shared start composer inside the chat dock, focused, with a compact, removable **Shaping a Task** chip and **Describe the idea…** placeholder. The existing Project and Agent chips retain their normal defaults; the global entry uses the same Project chip. The chat retains shaping mode across clarification turns and reloads, sending the instructions as model context on each turn until acceptance or mode removal. The dock is titled **New Task** with a **Shape a Task** heading; on phones it covers the page composer.

**Discuss in chat** opens an editable draft for the selected issue. Its
instructions guide the discussion, including when to wait for confirmation.
If the dock is still opening, a second request with different text keeps
the original draft and asks the person to try again. Repeating the same
request opens a single draft.

A completed answer with a valid proposal and a known source Session displays
the brief while Station loads its controls. If loading fails, the title, goal
and checklist remain readable. **Retry** loads the controls again
without creating a Task. In a paired chat or a conversation record, the brief
is read-only. Open the original chat on its Station to create the Task.
Creating a Task from the brief requires permission to change that chat.
While an automation rule holds the original chat, the brief stays readable
and explains why **Create Task** is unavailable.

Chat actions offers **Make this a Task** for a writable Station conversation,
sending shaping instructions in the same conversation after its tools and
history are ready. Navigating away or changing Station during preparation
cancels the request. A running turn keeps its work; the shaping request queues
as a follow-up. Unsent text and staged files remain in the composer, where
further focus can be typed as the next message. The
agent shapes a proposal, and its card shows everything that goes into the Task; a
long first step shows two lines and **Show all**. Only **Create Task** on the card accepts the brief
and links the chat without assigning an Agent or execution Session. The person stays in the chat and the card becomes **Task created** with **Open Task**. **Not now** folds it to one line, remembered on that device; nothing is sent to the agent. The Goal sentence is the description; the complete accepted markdown seeds the shared Task document through its authorized human edit path. Acceptance also clears shaping mode when the conversation has moved to another Session. A mismatched proposal asks for a fresh proposal; an oversized brief asks for a shorter one, including a brief over the 12,000-character proposal limit and one the Task document cannot hold (413, about 5,400 characters of plain text). The accepted brief is a replaceable revision candidate; a full immutable revision ledger no longer prevents seeding ([freeze policy](../decisions/revision-evidence-freeze-policy.md)). When the Task was created without its brief, the card offers **Open Task**. A transient seed failure retains the Task and shows a recoverable acceptance error; retry reuses the source identity and never overwrites a populated document. Shaping instructions use model context, leaving
the person's idea as the visible message. The answer/input **Add to Task**
picker offers **Make this a Task** even with an empty Task catalog.

The Chats list is the one place that lists saved chats; the separate list
behind **Browse all conversations** was removed on 2026-12-23. **History** opens the current conversation's
read-only timeline. Chat actions also keeps Agents, connection
management where needed, and Details. Its geometry action is **Full screen**
or **Exit full screen**; the open phone bar also shows the same switch as a
44px **Full screen chat** / **Restore chat size** control (#4391). Restore
returns the chat to its last open size. A new chat opened full from Home
restores to Half. The header control collapses an open chat. Resize and
navigation also work through the labelled controls. See
[phone dock sizes](../guides/responsive-ui.md#phone-dock-sizes) lists the
sizes a dragged bar rests on.

Mobile message rows prioritize the authored text and essential live approval or
error state. Each row with text has a 44px copy button beside a separate 44px
actions button; the actions button opens attribution, model facts, provenance,
ratings, and Task references on demand, and omits itself from a user message
that has none of them. On desktop a durable user message lists **Add input to
Task** in its ⋯ menu, as an answer lists **Add to Task**, rather than as a
button under every message. These details retain their original event-backed
identities. Desktop attribution stays inline. On every screen size a message's
copy control is one icon button, named "Copy your message" or "Copy answer";
no menu repeats it as text.

The executable contracts are `ChatDockMobileHeader.test.tsx` and the mobile
project-switcher journey in `tests/cross-runtime-chat-switching.spec.ts`.
Changing or removing these primary actions requires an explicit product-contract
change; a fixed button count is not the acceptance criterion. The required
pre-merge browser smoke must exercise the journey rather than wait for Nightly.

An indeterminate wait may show elapsed observation time, clearly identified as time waiting in this view. It must not invent a completion estimate. Access requests with a persisted expiry show a countdown from that expiry; the clock itself is not a live-region announcement.

Discovered Codex rollouts continue through app-server `thread/fork`, returning a distinct native child ID. Cleanup archives the confirmed child. This is separate from resuming an existing Station-owned Codex session, which uses `thread/resume`.

## Header simplification, October 2026

The desktop and phone headers name the chat and show its Project or
**No project**. The Project gets space before the model. A Project open behind
the chat has no bearing on this label. New chat reports the start composer's
current selection, including a Project chosen on a paired Station. A pending
selection shows **Loading project…**. A failed lookup with no known binding
shows **Project unavailable**. Imported chats keep their origin and any
ambiguous Project attribution. Coding can keep the title in its breadcrumb.

Tap or click the Project line in an open chat for **Chat scope**. The
[shared control](../../src-ui/src/components/chat-dock/ChatScopeLine.tsx)
shows the full Project name, Station, Agent, provider, model and access.
Access shows the engine's reported approval setting when available. A draft
shows the requested setting. Engine approvals grant no additional access to
other chats. A provider comes from the model route or selected model
connection. The engine name alone cannot identify a provider.

Working chats are the first rows of the dock's
keyboard-operable More menu; their count rides the inbox toggle, and is the
number of distinct running conversations, including folded work chats and
excluding Task rows. The start composer owns Project selection.

Earlier Project before/after illustrations on this page are historical
comparisons. Their duplicate callout and older dock chrome are not current
acceptance evidence. See the [current improvement round](../plans/onboarding-improvement-rounds.md)
for actual captures and remaining Terminal and pairing work.

## Chat workspace preview

On desktop, the Chats page shows full inbox rows in a column beside the
reader, with the scope and status filters under its search. The right and
bottom panels hold tools for the open chat's Project
([placement](placement.md#every-page-has-its-panels)). The sidebar has a
**Chats** row and lists no chats; a Project's **⋯** menu starts a chat in it.
On phones, pick a chat from the list and use Back to return to it.
When the open chat has an attached Flow run, its header shows **Flow-gated**,
**Flow ungated** or **Gate unknown**. A docked panel keeps that status beside
its controls even when the tab already shows the chat title. Going back to
the chat list hides the status.
When you scroll back in the transcript, a draft that is out of focus takes
one line. Focus the draft to expand it and resume editing at your selection.
The editor and Send stay above the software keyboard as the visible viewport
shrinks.

Press Ctrl+O (Command+O on Mac) to open the chat palette. Type to filter chats by title, use the arrow keys to move, and press
Enter to open. Ctrl+Enter (Command+Enter on Mac) opens the selected chat in the
dock. Choose **Search messages** to search message contents. With **Side
chats** enabled, the palette places a side chat beneath its parent when both
rows are visible. The conversation inventory supplies the parent relationship.

### Agent-scoped model picker

The reply composer's **Agent & model** picker is available with either Chat
workspace setting. Within an agent, search covers its provider sections.
**Favorites** also searches models from other agents. Choose a model on a
different route to see how the chat will switch before confirming.

**Effort** lists the levels the selected model reports. **Speed** appears
when there are multiple service tiers. If the model reports a Fast mode
toggle instead, it is available with either preview setting. Choices apply to
the next reply even when the engine keeps its current model.

## Inbox shelves and conversation resolution

The `conversation-resolution` Feature Preview groups actionable work under
Needs you, Working, Idle, Snoozed, Third-party and Settled. An owed
decision takes precedence over Working; running turns and monitoring work stay
in Working. Unknown cleanup alone leaves a conversation in Idle or Settled,
with the cleanup reason visible. An unsent draft is an indicator on its chat row and does not change
its status. A chat that has never started stays in Idle. A completed or failed
agent turn leaves a standalone conversation Idle. Settle and Reopen record the person's explicit decision on
the host, shared across their owner devices, separately from last-viewed state,
snoozing, dismissal and deletion. A closed Task is Settled; automatic Task closure
continues to follow its existing close-on-merge setting. Linked pull requests
alone do not automatically settle standalone conversations.

**Review chats.** In the personal Open and Settled inbox, select up to ten
open chats across Projects. Preview titles and dates, optionally choose
short excerpts and add the quoted text to a draft. This grants no further
access and sends nothing. A separate review checks for unfinished work,
verified merges and removed worktrees before confirmation. Station rechecks
each chat when saving. Undo reopens only unchanged settlements from this
review. The current chat is excluded.

**Settle when merged (preview).** With the `settle-when-done` Feature Preview and Open and Settled inbox both
on, on a self-hosted Station, a chat of the Station operator's is settled
when the Station's own pull request poller sees a pull request it checks for
that chat merge, if every pull request linked to the chat is then recorded
merged
([`conversation-settle-when-merged.ts`](../../src-server/services/orchestration/conversation-settle-when-merged.ts)).
The preview is the opt-in: there is no setting.

- **Merged only.** A pull request closed without merging can be reopened, so
  it never settles a chat and never counts as done. A merge cannot be undone,
  so a recorded merge is used whatever its age.
- **Once, and only as a change the Station saw.** The poller reports a pull
  request when the observation it had stored was not merged and the one it
  just stored is. A pull request first read when it was already merged
  reports nothing: the Station must have read it before it merged. Reading a
  merged pull request again reports nothing either. So a chat the person
  reopens stays open, and settles again only if another linked pull request
  merges later. None of these settles a chat later: a pull request already
  recorded merged before it was linked; one whose record the poller dropped
  (fourteen days after it closed) and made again; a merge stored in a poll
  that ended with a preview off.
- **The preview's value at the evaluation decides.** The poller notes a
  merge whatever the previews say. A merge is acted on only in the poll that
  first stores it as merged: at the end of that poll, after its feedback is
  delivered, the two previews are read once, and that read decides. With a
  preview off at that moment the poll's list is dropped and nothing is kept:
  the merge is never acted on later, also not after the preview is turned
  on. So a preview turned on in the seconds between a merge being stored and
  that poll's evaluation counts as on, and one turned off in those seconds
  counts as off. That is the intended behaviour, not a race: there is one
  read and it decides.
- **One chat per pull request: the one that holds its claim.** A pull
  request's feedback goes to one chat, the chat that claimed it. With the
  pull request the poller reports the chat that holds the claim at the moment
  it stores the change, read from the claim store in the same step as the
  write. A claim that moved to another chat while the forge was being read
  names the new chat, not the old one. Only the named chat is looked at. A
  chat linked to the pull request afterwards is not, and neither is a second
  chat that is linked to it without holding its claim.
- **No read of its own.** The feature makes no forge request, and has no
  timer and no back-off. It works for the pull requests the poller reads and
  stores: a pull request claimed by a chat with agent feedback (or review of
  each new head) turned on. A linked pull request the poller does not read
  never settles a chat, and neither does one a delegation only watches the
  status of.
- **The operator's own chats.** The chat must be recorded as the operator's:
  at least one Session of it has a recorded owner, and no Session of it has
  a recorded owner other than the operator. A chat another member started is
  never settled, though the operator can read it.
- **A quiet chat.** Nothing settles while a turn is running or a message is
  queued, an approval or a question is open, delegated work is outstanding,
  or the last turn failed.

The named chat is decided on what is true when it is evaluated, not when the
merge was stored: still linked to that pull request, the operator's own, not
settled, every link recorded merged, and quiet. So a chat that was busy when
the merge was stored and is quiet a moment later, when it is evaluated, is
settled, and one that became busy is not. That is intended: it is the state a
person would see. The decision is one step with nothing awaited, and then one
write: the settled record and, beside it in the same file, when the Station
settled it (`autoSettled` in `conversation-work-state.json`). One write of
one file puts both, so both are stored or neither is. The same write drops
the marks of chats that are no longer settled.

The transcript then ends "Settled 2h ago when its pull requests merged ·
Reopen", for as long as the two times are equal and both previews are on.
When the settle preview is switched, the browser reads the work state again;
with it off the footer reads "Settled 2h ago · Reopen" at once.

A mark says the Station settled the chat and nobody has touched that
settlement since. Reopen is the ordinary Reopen, and a settle by hand the
ordinary settle; each also removes the chat's mark, in the one write it
already makes. So a chat a person settles is never shown as settled by the
Station, also not when the two times happen to be equal. Marks of other chats
are left as they were.

The feature adds two things to a poll's reads. Each poll starts an empty list.
When a read stores a merge, the poller reads that pull request's claim once
more from the feedback store, in the same step as the write, and adds a line
to the list. It calls nothing else and reads no file while it reads. After
that poll's deliveries and head reviews have finished,
and only if the list is not empty, it passes the list on, inside a guard.
The two previews are read then, once, from one read of the preview file;
with either off the list is discarded. In a poll that sees no merge, and on a
hosted Station, the poller does what it does without the feature, apart from
that empty list. Nothing the feature does or throws delays or changes a read
or a delivery. Settling and reopening by hand store what they store without
it, except that they remove the chat's mark where it has one.

What is not covered, on purpose:

- A Station that stops, or a poll that fails, between the poller's write and
  the decision loses that settle: the chat stays open, and nothing recovers
  it.
- A merge the poller did not see happen, one stored in a poll that ended
  with a preview off, and one stored for a chat that was busy when
  evaluated: none settles the chat later.
- A device is not told when a chat is settled this way. It shows at its next
  read, as a settle made on another device does.
- Pull requests the poller does not read; a chat that does not hold the pull
  request's claim; chats recorded to anyone but the operator; linked issues.
- Hosted Stations: the preview is not registered there, so it is not listed
  and cannot be switched on.

Settled stays a decision about the conversation's current state, so the host
clears it when the conversation needs the person again. The person's own
message (a send, a steer or a queued message, from any client including the
CLI) clears that person's record at the send route
([`createSenderReopen`](../../src-server/services/orchestration/conversation-resolution-reopen.ts));
another person's record is untouched. A question or approval request, a failed
turn or a stop clears every person's record for the conversation through an
event observer (`wireConversationResolutionReopen`). A turn the engine opens on
its own (a background-task reply, a scheduled wake-up) that starts and finishes
normally keeps it settled, as it keeps a dismissal. A delegated, automatic
background or agent-sent message is not the person's and reopens nothing. The
end of a settled conversation's transcript reads "Settled 2h ago · Reopen", and
the composer says "Sending reopens this conversation". Agents settle or reopen
with Station Control's `settle_conversation` only when the person asks; people
can also use `station conversation settle|reopen`.

Every populated shelf can be collapsed; collapsed shelves sit below expanded
work, with Settled at the bottom by default. With no shelf expanded they stack
from the top of the list. A collapsed shelf still lists the row of the chat on
screen, so the open chat is never hidden from the inbox. Shelf menus offer Move up and
Move down; that order is saved on this device within expanded and collapsed
shelves. The inbox header groups search, the
work scope picker (its "Show work" label kept for assistive technology), and
New chat. Work the scope hides that needs the person is said at the end of the
first section's heading, with **Show** (2026-12-23); the phone keeps its "Show all"
notice. Search also finds dismissed work; there is no Dismissed shelf in
the normal list. Third-party sessions can be hidden without stopping the
external harness, and stay hidden through its status updates. Adoption into
Station restores their normal status handling. A task row opens its Overview. Its work-chat disclosure expands the linked conversations. The list continues as
you scroll; a row's ⋯ menu holds rename, and delete for a chat kept as a file.
The inbox list has no list-level overflow menu (each row has its own ⋯): a
failed read offers Retry, disabled while the re-read runs. Full-size cards in the desktop and mobile Inbox share the title and project
column. Status and one time align on the right. Hover or keyboard focus exposes
the desktop row's ⋯ menu. A touch row keeps the agent named beside its mark.

With **Station Fleet** enabled, global History offers other Stations this
device can open. Select a saved sign-in to browse its recent chats. The
[chooser](../../src-ui/src/components/chat/StationHistoryChooser.tsx)
checks that [exact connection](../../src-ui/src/connections/history-profile.ts)
and its current permissions. It never borrows a task connection. Selecting a
chat switches to the original Station after normal navigation checks.
Project-scoped History stays on its own Station. This is a live view. It
neither merges histories nor changes the owner of a conversation.

With the Pull request agent feedback preview enabled, the inbox also shows
linked pull request chips and observed worktree diff counts. The PR chip opens
the selected pull request beside Chat. If several are linked, it opens a chooser.
The pull request picker below search and scope filters or sorts Chats by observed state.
Filtering includes only matching observations. Closing a PR opened from a row
returns focus to that row. With the device Linked pull requests preview on, the
chip shows a state glyph and `#N` (`!N` for a GitLab merge request, `+N` for
more links) and keeps the words in
its tooltip and accessible name, and inbox search and Search's Chats rows also
match a linked pull request's number, `owner/repo#N`, URL or observed title
through `matchLinkedPullRequests` in the conversation pull request links
contract. The matching link leads the row without removing other choices.
Search also requests linked chats from the
[Station history provider](../architecture/modules/workspace-surfaces.md#unifiedsearchservice)
and combines each with its loaded row by conversation ID.
Mark done offers a
transient Undo toast, which **Undo last action** (⌘Z / Ctrl+Z, rebindable)
also reaches while the toast is shown. Native editor and terminal undo retain
their keys.

With the preview on, Mark done settles an owned conversation that settlement
reaches. On a third-party Session of this host it hides the Session instead, kept on the host per person by Session thread id
(`PUT /api/conversations/:id/inbox-hidden`, in `conversation-inbox-hidden.json`
beside the settled records), so it is hidden on every device of that person.
It stays hidden through its status updates and returns when the row is no
longer third-party (adopted into Station), which also clears the record, or
when the person restores it from search, where hidden rows are listed as
Marked done. Mark done and Reopen share one Undo toast and **Undo last
action**. A host
whose work-state read carries no `hidden` map, and a row from another Station,
keep the local dismissal under Mark done. Existing local third-party dismissals of this host move to
the host when it first offers hiding and are then removed from the browser; a
Session the host refuses as unreadable is dropped. Deleting a conversation
removes every person's settled and hidden record for it, and each person keeps
at most 1,000 hidden Sessions, newest first. The Settled shelf shows work
settled in the last seven days (the settled record, else when the work ended,
as for a closed Task) and the Third-party shelf Sessions active in the last
seven days; older rows sit behind **Show older**, and search shows every row.
The window is a default, not a setting. With the preview off, Dismiss and both
shelves behave as before.

Appearance → Layout and motion offers Narrow, Wide and Full answer widths.
The compact context ring places its percentage inside the ring beside Send;
Replies show the **Agent & model** chip next to Autopilot.
Basis stays answer-scoped. Work is part of Details; Browse turns is a conversation overflow action.

The dev UI proxy uses the production unavailable envelope during API restarts.
The access screen retries temporary unavailability while visible, preserving
the existing session; an authentication refusal still requires sign-in.

When a permission waits, alone or with input requests, the status pill says **Needs approval · Review**; a tap brings the request's card on screen, or opens its row in the Inbox when the chat can't show the card. The badge counts permissions when any wait. With only input requests, **Needs you** shows a count when several wait. Opening the requests shows both kinds. Home, Inbox and Sessions refine a `review_pending` summary to **Needs input** only when every remaining blocking request is known to be input. Home and Inbox exclude requests already answered on this device; mixed or unknown request kinds remain approvals. The replay transcript keeps **Waiting for approval** for permissions and uses **Needs input** for known questions. This is display wording; it does not change the runtime lifecycle.
