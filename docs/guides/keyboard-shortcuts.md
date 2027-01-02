# Keyboard shortcuts

Open **Settings → Keyboard shortcuts** to search Station commands by their
plain-language names.

- Select a shortcut, then press the new key combination.
- If a new binding or restored default belongs to another registered command, Station explains the conflict before
  saving. Choose **Replace** to clear the old command and move the shortcut, or
  **Cancel** to leave both unchanged.
- **Clear** removes a shortcut. **Restore default** returns the command to its
  current registered default binding, which may come from a plugin or command skill.
- Each row explains the registered condition. **Advanced** shows its exact
  rule and explains how modal and input ownership can take priority. Commands
  are listed when registered in the current view. The four commands of the Chats
  page are always listed, marked **Chats page**. A listed command with a
  cleared binding shows **Not set**.
- Some known browser-reserved combinations carry a warning. They may work more reliably
  in the desktop app because a browser can intercept them first.

Shortcut changes are stored in this browser/app profile's versioned
`station-device-settings-v1` local-storage envelope. The older
`station.device-settings` record is a migration input. Overrides and command-skill
shortcuts are included in Settings export/import; they do not automatically
synchronize across Devices. The editor is read-only in the mobile layout,
including narrow desktop windows.

## Agent and model

In the reply composer’s **Agent & model** picker, use the arrow keys to move
through models and Enter to select. Mod+1 through Mod+9 select a model by its
position in the displayed list. Closing the picker returns those keys to chat
switching. **Change this chat’s permission mode** in the command palette opens
the picker at its approval control.

## Command palette

Press **⌘K** on macOS or **Ctrl+K** on Windows and Linux to open the command
palette from anywhere in Station, including while you are typing in a field. It
does not open while another dialog is open, and you can rebind it under
**Settings → Keyboard shortcuts**. You can also choose **Search or run a command**
in the header, which shows the current shortcut. On a phone it is a search
icon, so a touch device without a keyboard can open the palette too.

With **Chat workspace** enabled, **This chat** comes first when the current
chat has actions to offer. For example, select **Details** or type `Rename`
to find the rename action in a writable chat.

With nothing typed, **Go to** lists Home, Automations, Projects, apps, Customize
and its items, the Station by name, Devices with access, Discover apps and
Settings. Search for `phone` to find **Devices with access**. The list uses
two columns on a wide screen and one on a phone. **Actions** includes New
chat, New project, Add a provider and, where available, Connect a device.
Members do not get commands that run apps. **Chats** follows.

Type to search a ranked list of places, actions and chats. When an unfiltered
search has no matches, **Ask Station about …** opens a new chat with your text
as a draft. Start with `>` for actions only. Typing `>` on its own keeps
the four common actions at the top. Among close matches, items you use often
rank higher. **Reset command history** clears that preference on this device.

With the **Chat workspace** Feature Preview enabled, you can search Settings
pages and controls by title or terms such as `sandbox`. In the command palette,
Settings and Actions appear in labeled groups. If nothing matches, select
**Ask Station** or press **⌘Enter** (**Ctrl+Enter**) to open a new chat draft.
When a chat is open,
**Change this chat’s permission mode** opens its permission picker if the
engine supports it. **Review pending approvals** opens the Inbox when
approvals are waiting. It counts distinct chats when every waiting approval
can be linked to a known chat. **Copy link**, or **⌘C** (**Ctrl+C**) with no text
selected, copies a link to the current chat or page.

**Global find** includes chat titles, Tasks and messages in the same ranked
list. Type two characters to search Task and message content. For an agent’s
answer, that is everything it wrote, also between its tools. After an update,
Station adds older answers in the background; until then the message results
are marked as partial. The **Chats**, **Tasks**, **Messages** and
**Commands** filters narrow the list. With no query, **Tasks** shows recent
Tasks. Search from a Project starts there. Use **Project scope** to switch
Projects or choose **All Projects**.

Find a chat by its title, Agent or observed branch. Select **Load more chats**
to include older recorded chats and then saved files. A Station with limited
history can return only some matches.

The **Messages** filter also offers **Search connected Stations**.

Select a message excerpt to read the original message. Use **Next page** and
**Previous page** for long messages. **Retry** requests the same page again
after a temporary failure. **Back to search** returns to your query and keeps the
selected result in view if it’s still available.

Use the arrow keys to move and Enter to open the highlighted item. **⌘Enter**
(or **Ctrl+Enter**) opens an app beside the page in a dock region. For other
rows, it works like Enter. Escape or a click outside closes the palette.
Phones use a bottom sheet with one column and 44px rows. Row shortcuts and the
keyboard footer appear on wider layouts with a fine pointer.

Running an item usually closes the palette and returns focus to the opener.
**Reset command history** keeps the palette open to show the result. A message
from another Station shows where it was found if it cannot open here.

With the [Chat workspace preview](https://github.com/kontourai/station/blob/main/docs/design/chat-composer.md#chat-workspace-preview)
enabled, **⌘O** on macOS or **Ctrl+O** on Windows and Linux opens the chat
palette, also while you write in a message box. Use the arrow keys to move and
Enter to open the selected chat. Ctrl+Enter opens it in the dock. Escape closes
the palette.

**⌘D** shows the chat with the cursor in its message box. Pressed there, it hides
the chat again. In Chats it goes to the message box.

On the desktop Chats page, **⌥↑** and **⌥↓** move through the displayed chats.
**⌘J** opens the next chat that needs you and **⌘\** shows or hides the list.
A hidden list stays hidden the next time you open Station here.
On Windows and Linux, use Alt for Option and Ctrl for Command.

## Shortcut list

Press **⌘/** on macOS or **Ctrl+/** on Windows and Linux, or **?** when focus is
not in a text field, to open the shortcut list. When two commands share a name and key and one always overrides the
other, the list shows only the one that runs.

## Editing chords stay with text

While focus is in a text input, textarea, select, contenteditable editor or
other text box, the editing chords (copy, cut, paste, undo, redo and select all) belong to that
field: a Station command bound to the same chord does not run. Copy and cut
also stay with any selected text elsewhere on the page, so copying part of a
transcript does not cancel a running turn.

## Close a chat tab

In the Station desktop app, press **⌘W** on macOS or **Ctrl+W** on Windows
and Linux to close the visible chat tab. When the Browser pane has focus,
the shortcut goes to Browser. On macOS, **⌘W** uses the normal window-close
behavior when neither tab shortcut handles it. **⌘X** and **Ctrl+X** still
cut selected text. In a web browser, use the chat’s **Close** button if the
browser captures the shortcut.

## Return in chat

Choose **Settings › Chat › Return in chat** on each device. Automatic uses Return
to send on desktop and to insert a new line on touch devices. You can explicitly
choose either behavior, including for an attached tablet keyboard. Shift+Return
always inserts a line; Ctrl/Cmd+Return sends. Return never submits during IME
composition. During a turn, the shortcut uses the composer's selected Queue or
Steer mode. The same keys start a chat from the Home, Project page and New chat
composers. This preference is included in device-settings export/import.

## Undo the last action

After an action that offers **Undo** in a notice, press **⌘Z** on macOS or
**Ctrl+Z** on Windows and Linux to undo the most recent one. This covers
deleting a Board, moving it into a Project, dismissing an inbox conversation and
hiding a third-party session. **Undo last action** is the only command on that
key and can be rebound in Keyboard shortcuts. It declines inside text fields,
contenteditable editors, CodeMirror and terminals, preserving their own Undo,
and does nothing when no notice is waiting. Each press undoes one action,
newest first, among the notices still on screen; choose **Undo** in a notice
to pick which. If an Undo can no longer apply, the notice says why.

Only the latest inbox **Mark done** keeps its notice: marking a second
conversation done closes the first one's, so a second press does not bring the
first back. Once its notice has gone, the conversation is brought back by
searching the inbox for it and choosing **Reopen** under **Marked done**.
Mark done does not stop work or delete conversation history. A chat with an
open request stays visible until you answer. A chat with an unsent message
stays visible until you send or remove the message. Mark done on the
inbox page, a phone bulk Mark done and Discard draft use the same one notice.
The bell popover's per-row Undo is a button in the row and does not answer
**⌘Z**. Closing or reloading the page finishes a Board or Inbox change that is
still waiting. Changing Station cancels that change. The notice for
a conversation marked done only closes, and the conversation stays done.

A key saved for the removed **Undo inbox dismissal** command no longer does
anything; rebind **Undo last action** in Keyboard shortcuts instead.

## Back and Forward

On desktop, the toolbar's Back and Forward arrows move between pages you
visited in Station. History belongs to the current tab and Station. Opening
a new destination or a dialog after Back can clear Forward. Use **⌘[** and
**⌘]** on macOS or **Alt+←** and **Alt+→** on Windows and Linux. On a phone,
use the browser's own Back and Forward.

## Dispatch and limits

The registry orders matching shortcuts by priority, then registry order.
It checks the registered `when` expression and current input/modal state before
running a handler. An active modal suppresses global registry shortcuts,
with the exception of **Quit Station** on Windows and Linux desktop. Escape
and chat shortcuts have additional input-ownership rules: Escape goes up a level
from the page itself, never from inside a panel beside or below it. A visible
row or saved binding does not bypass those conditions or a browser-reserved key.
A handler that returns `false` declines the key: it is not prevented, the next
matching shortcut is tried, and otherwise the browser keeps it. The Coding
stack's Back/Forward chords decline inside editors that own those keys
(CodeMirror, the terminal, a contenteditable editor) and when there is
nowhere to go; in plain text fields they are the stack's Back and Forward.

The editor's replacement dialog considers the first matching enabled command,
including when restoring a default. It does not analyze all conditional overlaps
or guarantee that every chord is conflict-free. The catalog also depends on which
components have registered their commands in the current view.

Space works as a shortcut key, including in existing saved bindings. A bare
Space binding lets a focused text field or control use the key. A chord with
Control, Command, or Alt still follows the command's normal focus and modal
rules.

The [keyboard shortcut module](https://github.com/kontourai/station/blob/main/docs/architecture/module-map.md#keyboard-shortcuts)
connects these rules to the editor, registry, device store, import/export owner
and tests. DOM/storage tests do not qualify every physical keyboard, OS shortcut,
or native shell.

## Browser shortcuts

Mod+Shift+J opens or focuses Browser from Coding. When Browser has focus, Mod+L focuses the address, Mod+R reloads, Mod+Shift+R reloads without cache, Mod+[/] moves through history, and Alt+Left/Right moves through history on non-macOS platforms. Mod+=, Mod+- and Mod+0 change or reset page zoom. Mod means Command on macOS and Control elsewhere.

In the desktop app on a personal Station, **Mod+T** opens a Browser tab and
**Mod+Shift+T** reopens one. **Mod+W** asks before ending the selected Browser session for everyone.
Choose **Cancel** to keep the tab open or **End session** to close it. To stop
watching while others continue, choose **⋯ → Close view**. Web browsers
reserve these shortcuts.

Mod+Shift+S takes a Browser screenshot even while the live page has focus. Screenshot to chat is available in the screenshot tray and command palette. The command palette also offers take control and hand back without default bindings. While the live page has focus, Station suppresses shortcuts such as Mod+K. Screenshot and Browser Close Tab can still run. Tab moves focus out of the page. Find in page is not available on the streamed host yet.

## Device commands

With a Device pane focused, Mod+Shift+S saves its screenshot, including while
the streamed keyboard input has focus. The command palette offers the same Capture and more-actions entries as the
pane, plus Home, Back (Android), Rotate, Take control and Hand control back to
agent. Actions use the pane's current host, session, permissions and busy state.
Commands retire when focus leaves the pane or the pane closes. Tab leaves the
streamed keyboard input before opening the palette with Mod+K.

## Plugin shortcuts

Plugins register shortcuts with the SDK's `useShortcut`. They join the same
registry under `plugin.<plugin>.<id>`, so they appear in the shortcut list
(grouped under **Plugins**) and in Settings, and an active modal suppresses them like
any other. A plugin cannot replace a Station shortcut through the SDK,
because no Station id starts with `plugin.`. Plugin shortcuts rank below
Station's own, so a Station shortcut on the same chord wins whichever
registered first; only Station's "go up a level" Escape fallback yields to a
plugin. Only a verified plugin's pane can register shortcuts.

The command palette (⌘K), Settings (⌘,) and the shortcut list (⌘/) are
reserved, so a user can always get back in control of a misbehaving plugin.
On Windows and Linux desktop, **Quit Station** (default **Ctrl+Q**) is also
reserved. So are the text-editing chords: ⌘C, ⌘V, ⌘X, ⌘Z, ⇧⌘Z and ⌘A, which are Ctrl
off a Mac, and Ctrl+Y.
Station refuses a plugin chord that equals one of their defaults or their
current bindings. If you later move a reserved shortcut onto a plugin's chord,
or move a plugin shortcut onto a reserved one, the plugin's shortcut stops
firing. Off a Mac, `cmd` and `ctrl` are the same chord for this check. A
plugin chord with no Cmd, Ctrl or Alt never fires while focus is in a text
field.

These rules apply to shortcuts registered through the SDK. A plugin that
runs inside Station's own page can still listen for keys directly, so they
are not a sandbox.
