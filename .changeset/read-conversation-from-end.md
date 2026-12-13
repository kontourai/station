---
"@kontourai/station-sdk": minor
"@kontourai/station-cli": minor
---

`readConversation` accepts `from: 'end'` to read the newest page of a conversation first, and `station sessions transcript --from=end` does the same, so a caller can see where a conversation stands without paging from its first message. `prevCursor` walks older. `from: 'end'` beside `cursor` or `aroundMessageId` is refused.
