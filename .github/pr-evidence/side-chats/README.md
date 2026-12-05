# Side chats captures (#5865)

Retention: source-pinned visual evidence for this pull request; retain with its
review history. Captured in headless Chromium from an isolated Station instance
in watch mode, with the `side-chats` Feature Preview on. Every engine was off;
the one chat turn in these captures ran on the free scripted model
(`scripts/dev-scripted-model.mjs`). Each image is cropped to the chat dock.
They show UI state only, not native shell rendering.

The four `composer-menu-row-*`, `slash-menu-*` and `add-to-chat-row-*` files
are the same surface at 1440 px and 390 px, light and dark.

- `composer-menu-row-*`: **Ask in a side chat** in the composer's **+** menu,
  with its cost as the row's hint.
- `slash-menu-*`: `/side` in the slash menu.
- `side-chat-header-and-inbox-1440-*`: a side chat after its question was
  answered. The header links back to the chat it was asked from, and the Inbox
  lists it under that chat ("1 side chat").
- `unsent-side-chat-1440-light.png`: a side chat opened from the menu row,
  before anything was asked.
- `side-chat-back-row-390-*`: the way back on a phone, as a row of the chat's
  **⋯** sheet. A long parent title wraps the row onto two lines.
- `inbox-fold-390-*`: the phone's Chats list with the side chat folded under
  its parent.
- `add-to-chat-row-*`: **Add to chat** in a side chat's **+** menu.
- `history-side-chats-1440-*`: History lists one row, the parent, with the side
  chat under **Side chats**. The "Forked to … (unavailable)" line under it is
  an ordinary fork that was deleted during testing; Station lists a deleted
  ordinary fork that way with or without this change. Side chats closed before
  they were sent leave no line.

Not captured: History at 390 px.
