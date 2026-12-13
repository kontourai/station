# Settle when merged captures

Retention: visual evidence for the pull request that settles a chat when its
pull requests are seen to merge (#5105); retain with its review history.

Each image is cropped to the surface it shows. They were taken from an
isolated lane instance with every engine off. No provider turn was sent.

- `settled-footer-1440-light.png`, `settled-footer-1440-dark.png`,
  `settled-footer-390-light.png`, `settled-footer-390-dark.png`: the end of a
  chat the Station settled because its pull requests merged.

What the captures do and do not show: the record behind them was written
into the lane home's work-state file in the shape the automatic settle writes
(a settled time and the same time as its automatic mark). The app read it
through the real route and drew it, and Reopen from that footer removed the
settled record. No pull request was merged on a forge to produce it.

These four were taken on an earlier revision of this work. The footer was
checked again on the running app at this revision and reads the same, so
they were not retaken.
