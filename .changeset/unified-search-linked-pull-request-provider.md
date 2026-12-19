---
'@kontourai/station-contracts': minor
'@kontourai/station-sdk': minor
---

A unified search result may carry an optional `provider`, the forge of the
linked pull request a chat result matched (`github` or `gitlab`), so a client
can name it a pull or a merge request. A Station sends it only when the
request opts in with `POST /api/search?include=provider`; without the opt-in
the rows are unchanged, so older clients never see the field. `searchStation`
sends the opt-in and accepts the field as text; against a Station that
ignores the opt-in its rows simply carry no `provider`. The SDK search client
now drops a row field it does not know instead of rejecting the response.
