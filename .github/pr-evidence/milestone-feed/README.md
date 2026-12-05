# Milestone feed preview row — issue #5868

Retention: source-pinned visual evidence for this change; retain with its review history.

The only screen this change adds to is Settings → Advanced → Feature previews,
which lists the new `milestone-feed` preview from the server's catalog. No UI
source changed. Each image is cropped to that one row, switched on, on an
isolated instance with every engine turned off.

- `settings-row-desktop-light.png`, `settings-row-desktop-dark.png`: a 1440x900 window.
- `settings-row-phone-light.png`, `settings-row-phone-dark.png`: a 390x844 window.

These show the row's wording and state. They do not show the feed itself,
which has no screen: it is read by `station milestones`, the SDK and the
`list_milestones` tool.
