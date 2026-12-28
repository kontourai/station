# Ask about a screen

Turn on **Settings → Advanced → Feature previews → Visual assistance** for
this Station. On a personal Station, ask the Station owner to enable it.
The preview starts off. Ask and Guide need an image-capable
[invoke model](../reference/api.md#global-invoke-no-agent-context) on Station.
The model can differ from the Agent in your chat.

## Talk while you drive

On an interactive [Browser](browser-workspace.md) or
[Device](mobile-device-workspace.md) view, choose **Ask → Share live view**.
Browser also needs **Browser artifacts**. Keep clicking, scrolling or typing.
Try “What changed when I saved?” or “Where do I go next?”

- Type and press the up arrow to send. For dictation, tap the microphone,
  then the check mark to review your words. **⋯ → Recent questions** shows earlier replies.
  The microphone appears once you choose a dictation service in **Settings →
  Voice**.
- With browser WebSpeech input and playback available, tap the waveform
  (**Hands-free**), then **Start listening**.
  Each pause in speech can send a question automatically. Station reads the start
  of the reply aloud, then listens again. Say “pause” while listening or choose
  **Pause** at any time. **Resume** restarts picture capture with the mic off.
- A marker can suggest a location. You can click through it. It clears when
  Station detects a different picture. The Station model has no tools.

Sharing samples the pane locally, more often as you interact. Each question
sends up to four pictures from the last 15 seconds, including the current
view. Station includes up to three earlier exchanges for follow-up questions.
The model receives selected pictures when you ask. It can miss quick changes.
Keep sensitive information out of view. Speech and model providers can charge
for each turn.

To work with an Agent, select **Use the open chat** before sharing. Keep a
writable, image-capable chat open in the same Project on this Station with
its composer clear. **Send** or hands-free speech adds the pictures and
question to that chat. The Agent can use its normal tools and approvals.
With [Station Voice](local-speech.md#talk-in-an-existing-chat) enabled,
browser playback uses your chosen speed and the voice assigned to that Agent.
Sharing alone leaves control with you. On Device, tap **You** beside the
device name to hand control back to the Agent. Tap **Agent** to take it back.
In Browser, choose **Hand back to agent** in the control menu. Tap the page
to drive again.

**Pause** clears recent pictures and stops listening and playback. The red **End** button
also clears local conversation history. Hiding the page ends sharing. These
actions cannot recall pictures already sent or stop accepted chat work.
Check the chat for approvals or use its **Stop** action.

## Review pictures before sharing

1. In a writable chat on this Station, open **+ → Ask about a screen**.
   Choose a JPEG or PNG up to 16 MiB, or **Share a window** if your browser
   offers it. On a live view choose **Ask → ⋯ → Review a snapshot**.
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
change the review without asking the model. In snapshot review, speech alone never sends the request.

For desktop guidance through an external tool server, see the
[optional Freefall adapter](../../examples/freefall/README.md). It has its own
permissions and screen capture, independent of this preview.
