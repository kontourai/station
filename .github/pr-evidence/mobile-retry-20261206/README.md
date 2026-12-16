# Short mobile chat dock: Retry Discard

Retention: until 2027-04-30

Review evidence for #5930. Both frames use the 375 × 667 Chromium fixture
with a simulated 250px visual viewport and a queued retry. In the baseline,
the reconnect warning covers the original Discard action. The candidate
puts Discard in the visible composer row instead.

| Frame | Production build source revision | PNG SHA-256 |
| --- | --- | --- |
| [Before](before.png) | `d420ae0fc160307f03b080383fd6aaf61bb4d816` | `9972a26160997f7b81c763ec2e90eb730ecbaf1ba4d9937fd5c6f2d06870919c` |
| [After](after.png) | `e4a0ec474640d3cc22374eb5b2de8ff114348fd4` | `939c2d37fe83b96d62486162a645f6cb50caab9ebfaca2cbb77cbd897b00387e` |

These frames show reachability only. Scrolling and focus return have separate
browser assertions. No physical-device, live delivery, or speed claim.
