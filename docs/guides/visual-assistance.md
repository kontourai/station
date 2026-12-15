# Ask about a screen

Turn on **Settings → Advanced → Feature previews → Visual assistance** for
this Station. The preview starts off. Ask and Guide need an image-capable
[invoke model](../reference/api.md#global-invoke-no-agent-context) on Station.
The model can differ from the Agent in your chat.

1. In a writable chat on this Station, open **+ → Ask about a screen**.
   Choose a JPEG or PNG up to 16 MiB, or **Share a window** if your browser
   offers it. You can also choose **Ask** on a live [Browser](browser-workspace.md)
   or [Device](mobile-device-workspace.md) view.
2. Check the picture for private information. Tap to mark a point or choose
   **Retake** on a live view to replace the pictures. A point describes the
   last picture only.
3. Type your request or hold **Hold to talk**. With the button focused, hold
   Space to speak. Release to edit the transcript. Choose what happens next.

| Mode | What happens when you confirm |
| --- | --- |
| Ask | **Get answer** sends your question and pictures to the Station model for an answer. |
| Guide | **Show me** asks the model to explain the next step. A ring marks the suggested location when the model gives one. Check it before clicking. |
| Draft | **Add to draft** adds the request and pictures to the indicated chat. A live view needs a chat in the same Project. Check the draft, Agent and permissions before you send. Normal chat approvals and Stop apply. |

Ask and Guide have no tools and cannot click. They can use provider credits.
**Cancel** closes the request. The provider may already have received
it and charged for it. **Read aloud** uses your selected speech provider.
Choose **Stop reading** to interrupt it.

## What Station captures

A shared window supplies video without system audio for up to 30 seconds.
**Stop sharing** ends the stream and keeps the pictures for review. Closing
the dialog or hiding the page discards that review. Use a window you
can keep visible alongside Station.

While you hold the microphone on a live view, Station checks for a changed
picture once a second for up to 30 seconds. It keeps the first three distinct
successive captures and the latest one, with relative times. Select a thumbnail to inspect it.
Choose **Remove picture** to exclude it. Only the reviewed images and request go to Ask or Guide.
Draft can upload attachments to Station while preparing the draft, before Send.

Speech goes to the configured recognizer when you use the microphone. Browser
recognition can use an external service. See [Local speech](local-speech.md)
for transcription on the Station host. Say “ask mode”, “guide mode”, “draft
mode”, “retake”, “clear point” or “stop sharing” as a separate utterance to
change the review without asking the model. Speech never submits the request.

For desktop guidance through an external tool server, see the
[optional Freefall adapter](../../examples/freefall/README.md). It has its own
permissions and screen capture, independent of this preview.
