---
"@kontourai/station-contracts": minor
---

The Browser's page fits the screen of whoever takes control, and follows it when a phone is turned or a pane changes. **Fit to my screen** is in the bar while the page is another size; it takes control and fits the page. A preset or a size an agent set stays until you press it.

Agents can give `browser_resize` a width and height, or ask it to fit the person's screen.

`BrowserSessionView` has two new optional fields: `fixedSize` says who chose the page's size, and `followedPane` which pane it follows.
