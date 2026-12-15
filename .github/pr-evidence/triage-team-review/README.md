# Recurring triage review

The expanded Settings rule disclosure appears above the Task mandate in
each Chromium component capture. The two sections normally live on separate
screens. Before uses the stepped rule on `80b247fa40`. After uses the same
example with an assigned team and the steps preview on.

| Width | Theme | Before | After |
| --- | --- | --- | --- |
| 390 | Light | [Before](before-light-390.png) | [After](after-light-390.png) |
| 390 | Dark | [Before](before-dark-390.png) | [After](after-dark-390.png) |
| 1440 | Light | [Before](before-light-1440.png) | [After](after-light-1440.png) |
| 1440 | Dark | [Before](before-dark-1440.png) | [After](after-dark-1440.png) |

The isolated fixture renders the disclosure and mandate JSX with Station
styles, local fonts, a settled run and fixture data. It fixes preview
visibility and omits the interactive question and surrounding navigation.
Tab and Enter opened the disclosure. Its summary measured 44 CSS pixels
high after the change. Long text also fit without page overflow at Compact
125%. These captures cover layout and keyboard focus only. They do not test
a deployed account, a physical phone, alert delivery or a live model.
