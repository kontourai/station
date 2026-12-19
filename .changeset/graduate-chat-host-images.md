---
"@kontourai/station-contracts": minor
---

Add `AppConfig.chatHostImages` and its `chatHostImages` settings registry
entry (Station scope, default on). The setting replaces the
`chat-host-images` Feature Preview, which graduated on December 18, 2026 by
the owner's decision. While the key is absent, a home's saved preview choice
still decides, so an operator who turned the preview off stays off.
`CHAT_HOST_IMAGES_PREVIEW_ID` now names the `graduated` catalog entry that
carries the setting's value for clients, including one reading a chat on
another Station.
