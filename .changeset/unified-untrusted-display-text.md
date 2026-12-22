---
"@kontourai/station-contracts": minor
"@kontourai/station-shared": patch
---

Show untrusted text the same way on every approval and label surface. The new
`@kontourai/station-contracts/display-text` subpath owns `displayText` and the
line, join, bound and truncation helpers, and
`@kontourai/station-shared/display-text` re-exports it unchanged.
`sanitizeUntrustedDisplayText` now bounds `displayText`: it keeps the joiner
inside an emoji sequence, turns control characters into spaces so words no
longer merge, and still removes bidi and invisible characters. `displayText`
also removes a joiner at the edge of a word, where it joins nothing, and now
removes every format character except ZWJ and ZWNJ, including the shorthand
and musical format controls and interlinear annotation marks it used to let
through.
