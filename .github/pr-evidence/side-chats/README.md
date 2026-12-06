# Side chats captures (#5865)

Retention: source-pinned visual evidence for this pull request; retain with its
review history. Captured in headless Chromium from an isolated Station instance
in watch mode, with the `side-chats` Feature Preview on. Every engine was off;
the chat turns in these captures ran on the free scripted model
(`scripts/dev-scripted-model.mjs`). Each image is cropped to the chat dock, and
shows UI state only, not native shell rendering.

A side chat is an ordinary fork with a marker, and `/side` takes no question.
The files below are the surfaces at 1440 px and 390 px, light and dark.

- `composer-menu-row-*`: **Open a side chat** in the composer's **+** menu, with
  its cost as the row's hint.
- `slash-menu-*`: `/side` in the slash menu.
- `refused-line-1440-*`: `/side` followed by text. Nothing is created, the line
  stays exactly as typed, and the message says to send `/side` alone. (Not
  captured at 390 px: the message is in the transcript, which the phone's
  capture did not scroll to.)
- `side-chat-empty-*`: the side chat that `/side` alone opened, with an empty
  composer. At 1440 px its header links back to the chat it was asked from and
  the dock's list shows it under that chat ("1 side chat"); at 390 px the way
  back is the row of the **⋯** sheet below.
- `side-chat-back-row-390-*`: **Back to parent chat**, a row of the phone's
  Actions sheet.
- `add-to-chat-row-*`: **Add to chat** in a side chat's **+** menu.
- `history-side-chats-1440-*`: History lists each chat once, with its side chats
  under **Side chats**; a side chat has no row of its own.
- `side-chat-header-and-inbox-1440-*` and `inbox-fold-390-*`: a side chat after a
  question was answered in it, and the phone's Chats list with it folded under
  its parent. These two are from an earlier round and show surfaces that did not
  change since.

Not captured: History at 390 px.
