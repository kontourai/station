# Product workshop

This optional Agent Plugin adds one visual skill in New chat. Describe a goal
in the composer. Choose a focus if you already know what you need. Otherwise,
the agent works from your message and can ask a question. Switch focus in chat
whenever the next decision changes.

From this directory, with a built Station CLI, review the proposed installation
before installing it on your Station.

```sh
station plugin build
station plugin preview "$PWD"
station plugin install "$PWD"
```

Choose **New chat → More start options → Use a visual skill → Product workshop**.
Try “Let a customer reschedule without losing the original booking.” Pick
**Prototype an interaction** and review the draft before sending it. Then ask
what happens if the new time is taken. The agent needs publishing tools for
clickable pages. You can use the skill without the Draft references preview.

The package owns the instructions and focus options. To customize it, edit
[the Skill](skills/product-workshop/SKILL.md) and its
[visual definition](io.kontourai.station/experiences/product-workshop.json)
together. Update the Skill's SHA-256 from its exact bytes, increment the package
and definition versions, build again and review the new installation. Follow
the [authoring guide](../../docs/guides/authoring-skill-experiences.md) for
evaluation. No code in the Station UI selects this package by name.
