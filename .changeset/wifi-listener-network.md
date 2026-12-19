---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

Add the Wi-Fi listener behind the `lan-listener` Feature Preview, which is off
by default. `AppConfig.lanListenerEnabled` lets a Station that accepts only
local connections listen over plain HTTP on this computer's private address on
the default route's network. It listens only while the computer is on the
network it was turned on for, identified by interface, subnet and gateway MAC
address. `LanListenerStatus` reports `disabled`, `listening`, `paused`,
`unavailable` or `not-needed`. `paused` means the computer is on another
network. `POST /config/lan-listener/network` ("Use this network") confirms the
current network. Only the operator in person on that computer may call it,
never an agent or a paired device. The SDK adds `confirmLanListenerNetwork`
and `useConfirmLanListenerNetworkMutation`, which reject with the route's
sentence and HTTP `status`.
