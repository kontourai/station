# Share an answer

You can send someone a link to one answer from a chat you can change.
Read access alone doesn’t let you create a link. Anyone who has the link
can read that answer, without signing in, until it expires or you revoke it.

## Create a link

1. Under the answer, open **More answer actions** and choose
   **Answer details**. On a phone, open the answer's **⋯** and choose
   **Provenance**.
2. In the **Provenance** dialog, choose **Share answer**.
3. Station creates a link that expires in 7 days. **Copy link** copies the
   same link while the details stay expanded. If the browser blocks copying,
   copy it yourself before collapsing the details or closing the dialog.

Before sharing, open Station at an address the reader can reach. A local
address points back to the reader’s computer. Anyone who has the link and
can reach your Station can still read the answer. Revoke old links when you
replace them.

**Share answer** appears on answers with provenance in a browser using
`http` or `https`, and not in a chat an automation rule started
([automations](automations.md)). To share from the desktop or phone app,
open Station in a browser first. Pair only your own trusted browser and
check the access you grant it. The reader just needs the link.

## What the reader sees

The link opens a page that shows the answer's text as plain paragraphs and a
summary of how it was produced. Under **How this answer was made**, select
the engine name to see the available details.

- Only the answer's text is shared, up to 40 paragraphs of 20,000 characters
  each; the page says how many paragraphs were left out.
- Tool inputs and results, attachments and the rest of the conversation are
  not shared. Tools appear only by name.
- The page shows the label if you set one. The link also gives the reader
  the conversation and turn identifiers.

Station checks the answer each time someone opens the link. If the answer
has changed, the conversation is deleted, or you lose access to it, the page
says the answer is no longer available.

## Revoke a link

Open **Settings → Privacy & sharing → Links to your answers**. Match the **Live**
link ID to the one shown when you copied it. Expand **Turn** to check the
full turn identifier.

Choose **Revoke**, then **Revoke link**. Settings marks the link **Revoked**.
Anyone who opens it again sees **This share was revoked**. People who
already opened the answer may still have a copy.

Revoked and expired links stay in the list. You cannot copy a link again,
rename it, or extend it from Settings.

## Limits

- A link lasts 7 days by default. Through the API you can set a label and a
  lifetime of up to 90 days.
- A Station keeps at most 500 links, including revoked and expired ones.
- A hosted Station does not offer answer sharing yet.
- Opening links is rate limited, so a page that is opened very often may ask
  the reader to try again later.

For the API and the security design, see
[answer share permalinks](https://github.com/kontourai/station/blob/main/docs/design/answer-share-permalinks.md).
