---
'@kontourai/station-sdk': minor
---

`useProjectTaskRoomHistoryQuery` accepts `enabled`, so a caller can wait for
room discovery to grant history before reading it. It defaults to `true`.
`useProjectTaskRoomDiscoveryQuery` drops earlier grants when Station refuses
the room.
