# Local speech and media tools

**Local speech** and **Walkthroughs** are Station-wide **Feature Previews, off by
default**. The operator enables them in **Settings → Advanced → Feature previews**
(`/settings?view=feature-previews&highlight=feature-previews`). **Local speech**
gates `POST /api/transcription` and the **Station (local)** speech-to-text provider.
**Walkthroughs** gates recording imports and reads; see the [import guide](walkthroughs.md).
The runtime owns both previews and their shared services in
[local-media-runtime.ts](../../src-server/runtime/bootstrap/local-media-runtime.ts).
Choices persist and apply immediately without a restart.

The operator-only `/api/media-tools/status` and `/api/media-tools/download` routes
are available when **either** preview is enabled. With both off they return
HTTP 404, `success:false`, `code:'feature_preview_disabled'`,
`previewId:'walkthroughs'`, and the Settings path above; the explanation offers
either switch. Transcription uses the same refusal with `previewId:'local-speech'`.
The CLI preserves the server explanation and exits nonzero. A preview grants
neither operator authority nor download consent. No automatic download occurs.

Existing device decoding may use host-installed or already downloaded ffmpeg
with both previews off. It never downloads. The decoder's consent remedy leads
to the gated media-tools routes, so the operator must enable either preview and
consent before acquiring missing tools. Disabling hides access to the download
routes without removing installed executables or breaking existing decoding.

Station acquires optional ffmpeg/ffprobe, sherpa-onnx and the English Parakeet
TDT 110M int8 model only after operator consent. Nothing is fetched by status
or transcription. A GUI-launched server probes standard install prefixes as
well as PATH. Host-installed tools take precedence over verified downloads
under `<STATION_HOME>/media-tools/<component>/<version>/`.
Install directories are keyed by version label rather than asset digest, and
Station does not prune old versions.

```sh
station media-tools status
station media-tools download --yes
station media-tools status
```

Status reports component, version, pinned download bytes, origin/resolution,
active byte progress and any download failure. A consented retry restarts a
failed component. Downloads are coalesced within the server process. A crash
can leave a private staging directory; it is never admitted as an installation.
The resolver admits a downloaded install only with the matching pin marker and
required files. The local home is operator-owned; the marker is not a defense
against an operator changing installed executables.

The [pin table](../../src-server/services/media-tools/media-tools-pins.ts) owns
URLs, byte lengths and SHA-256 trust roots. The downloader bounds compressed
bytes, verifies length and digest, refuses traversal and all archive links or
special entries before extraction, checks the extracted tree and promotes a
complete staging directory. gzip outputs have fixed names and a 256 MiB
expanded limit. Native tar supplies bz2 support (Windows 10+ tar is required).
The selected pinned tar bundles have no links. Each asset has a 60-second
receive-idle deadline, refreshed by bytes, and a one-hour total cap; steady
downloads may take more than five minutes. License files are private readable
files without executable permission.

macOS arm64/x64 uses universal2 shared no-TTS; Linux x64 uses shared no-TTS;
Linux arm64 uses shared CPU because v2.0.0 publishes no arm64 no-TTS bundle.
Windows x64 uses shared MD Release no-TTS with adjacent DLLs. Windows arm64
reports `unsupported-platform` when no host installation satisfies the request.
The model is shared across supported platforms. A host model may be selected
with `STATION_SPEECH_MODEL_DIR` pointing at its four ONNX/token files.
Third-party attribution is in [NOTICE](../../packaging/licenses/media-tools/NOTICE),
copied to `dist-server/third-party/media-tools/NOTICE` on server builds. FFmpeg's
verified platform license is installed alongside its executables.

## Backup and update rollback

`media-tools/` contains re-acquirable downloads, so both `station home backup`
and supervised update snapshots exclude it. Import artifacts and transcripts
remain product state and are backed up. Update rollback leaves the versioned
install directories in place. Acquiring a trial version does not prune older
pins, so the rolled-back version can still resolve its own matching install.
If that install was removed or lacks required files, status reports
`needs-consent`; it never silently downloads. A home restored from a new backup
requires host-installed tools or fresh operator download consent.

## Dictate a message

Press the microphone in a new or existing chat. The first time, **Set up
dictation** opens before anything records. Choose who hears you under
**Transcribe with**. The same control is in **Settings → Voice → Dictation**.
Services are grouped by where processing happens:

| Group | Who receives the recording |
| --- | --- |
| On this Station | The named Station. Needs **Local speech**. English only. |
| Browser service, may go online | The browser's speech service, which may process audio online. |
| Direct from this device | A Speaches server you connected, until reload. |
| Chosen by an extension | The extension decides. Station does not claim it is local. |

**Off** refuses recording, including from a plugin that starts a built-in
service itself. Off is saved, and differs from never having chosen. Nothing
is chosen for you. A saved service that is missing stays named as unavailable
until you pick another.

A Station choice belongs to that computer: Station saves the connection and
the identity the Station reports, not its display name. On another Station,
setup asks you to choose again. A choice saved by an earlier version has no
identity, so it needs one confirmation. Someone who relied on the browser
default without choosing it is also asked once. A Station that does not
report its identity cannot be chosen. Neither can one this app is not
connected and signed in to: setup says so and the choice returns with the
connection.

After choosing, press **Record**. Finishing setup or a download never starts
the microphone. Press the microphone again to stop. The words join your draft
once, after anything you typed, and are never sent. **Discard recording**
releases the microphone and uploads nothing. On a phone with **Station
Voice** on, the microphone opens a menu first: choose **Dictate**, which also
says who hears you. Station uploads the clip and transcribes it on the host.
The microphone is released before upload; the control shows **Cancel
transcription** while waiting. This is batch dictation, with no interim text.
It needs MediaRecorder, microphone permission, and HTTPS or loopback.

If the Station lacks speech tools, setup and Voice settings show its name,
the model and the missing size. The operator can choose **Download**, which
requests only the missing components. **Speech components** lists versions
and sizes. **Customize → Providers → Speech services** shows the same status
in detail and needs only **Local speech**. Direct servers there still need
**Station Voice**. Closing the page does not stop an admitted download, and
reopening shows its progress. A failed download waits for **Retry**. The CLI
commands above work too.

Only the operator can read this status. Anyone else is told so and can still
dictate: the Station answers when they record. Before the first recording the
app checks the status once. Missing tools or an unreachable Station open
setup instead of losing a recording. A press waits for that check. Opening
another chat, starting the draft, or changing the service or Station first
drops the press, and only a new one records. In setup, **Record** is off
while a check runs and after one fails.
Unsupported hosts, queue overflow, timeouts, recording limits and microphone
failures show a remedy beside the composer. It stays
until the next attempt. Nothing retries or downloads automatically. The client bounds recording to 60 minutes
and 32 MiB; the server also validates the uploaded clip.

The UI follows the same live preview query as destination visibility. Disabling
removes the provider and cancels its capture/upload when that choice is observed;
changing Station, choosing a service (even the same one), leaving the chat or
closing the owning composer also discards pending dictation. The server preview switch itself does not cancel recognition already admitted.
A toggle made in another client is observed on the existing query’s next
refresh; the route still rechecks persisted preview state on every request.

## Test the microphone and transcription

**Settings → Voice → Dictation** has two tests. Run the first when nothing is
recognized: it says whether sound reaches the microphone at all.

- **Test microphone** records up to 10 seconds, shows the input level and
  offers playback. The clip stays in this page's memory until you test again
  or leave. No speech service hears it and nothing is uploaded.
- **Test transcription** says who receives the sample, then records up to 15
  seconds and shows the recognized words exactly as returned. They are not
  added to a chat or sent. A new recording is always made: the microphone
  test's clip is never reused.

Neither starts on its own. Hiding the page, leaving it, or changing the
service or Station ends a test and discards what it recorded. A test cannot
run during a call, a dictation or the other test. Without audio analysis the
microphone test offers playback but no level.

## Talk in an existing chat

Enable **Station Voice** under **Settings → Advanced → Feature previews**.
This adds controls without asking for microphone access or installing models.
**Local speech** is a separate choice, needed only for Station transcription.
For a first call, open **Settings → Voice**. Choose input and
playback services. With browser playback you can preview an installed voice
and change its speed. Select **Manage speech services** to open **Customize →
Providers**. Use Back to return to your saved playback settings.
**Voice for** can assign a browser voice to one agent
on the selected Station. Clear the assignment to use the shared voice again.
These choices stay on this device. Browser recognition
and online voices may send audio or text to an external service. Selecting
Station transcription does not change where the chat model or playback runs.

In a writable chat on the selected Station, choose **Talk**, the speech
bubble with sound waves beside the microphone, check the agent and services,
then **Start call**. A phone composer shows one voice control:
choose the microphone, then **Talk with** the agent. **Dictate** in the same
menu writes your words into the message without sending them. Allow microphone
access on this device. When a call cannot start, its row and its sheet say
what it needs, such as another playback service. When this device can neither
dictate nor call, the microphone is dimmed and choosing it gives the one
reason. A minimized call floats over the page and takes no place in the
composer. On a computer the call and its minimized strip stand above the
composer you called from, clear of its message field, **Agent & model** and
**Send**.

A browser gives no microphone to a page opened over plain HTTP at a network
address. There the reason offers a way on. When the Station reports an HTTPS
address, **Open over HTTPS** opens the same page on it; that address is a
different site to the browser, so you sign in again there. When it reports
none and a Routes preview is on, **Set up HTTPS** opens Settings › Devices ›
Routes. When the Station's routes cannot be read, the reason stands alone.

A call can start while the agent is still replying. It waits, reads that
reply aloud when it lands, then listens. Speech is not sent into a running
turn: **Send message** waits for the turn to end.
Use **Done speaking** to finish a recording. Browser recognition can finish
on its own. Station and Speaches recordings also finish after a pause when
this device supports audio analysis. Review the words and choose **Send message** or **Try again**.
To skip review, select **Send speech automatically and listen after replies**
before starting the call. That choice lasts for one call. A recognition
mistake can submit an unintended request. The chat's usual approvals apply.

Speech uses the same chat and send controls as typed messages. A draft in
the composer does not stop a call: spoken words go out beside it, and the
draft, its quotes and its files stay as they are. Finish a pending approval,
queued-message edit or agent change first. Use the composer for slash commands.
The call reads up to 800 characters of a matching reply. **Interrupt** stops
playback and listens again. **Mute** pauses the exchange. **End call** releases
the microphone without stopping work already sent. Use Ctrl or Command
with Shift and M to mute or resume. Browsers that expose headset microphone
and hang-up actions can forward those controls while the call is active.

Drag the header on desktop or use the bottom sheet on a phone. **Minimize**
keeps the agent, call status and controls in reach. Choose **Expand** to
return to the full call. While listening, the bars show recent microphone
levels for Station and Speaches when audio analysis is available. Browser
recognition pulses when the browser reports speech. The dots mean Station
is transcribing, sending or waiting for a reply. **Muted** stops the indicator.

Leaving the foreground, closing the chat surface or changing services ends
the call. To hear an individual answer, choose **Read aloud** in its answer
actions.

**Settings → Voice → Read aloud** has its own service and **Off**, and says who
receives reply text. **Read aloud** and **Read replies aloud** use that service
for chats on the active Station. Replies from paired Stations stay out of
that service, even when you open the chat through a direct connection.
To use playback there, open that Station as your active connection.

The floating **Voice pill**, under **Realtime voice** in the same settings, uses a separate Nova session. Its transport and
tool availability are independent of speech in an existing chat.

## Connect a Speaches server

Under **Customize → Providers → Speech services**, select **Set up** beside
[Speaches](https://github.com/speaches-ai/speaches). Enter the origin of an
existing server you trust. Use HTTPS, or HTTP on loopback. On a phone,
`localhost` means the phone. The browser needs direct access and the server
must allow the app origin. Station sends no cookies or credentials. Servers
that require keys need a plugin or an independently managed proxy.

**Check installed models** lists the server's transcription and playback
models. **Browse downloads** also requests its registry. Choose a model and
confirm the destination before downloading. Removing an installed model
requires a separate confirmation and affects everyone using that server.
Disconnect before removing a model. These controls manage Speaches only.

Select input, playback or both. For playback, enter a voice name supported
by the model. **Use selected models** connects this tab. The service receives
recordings for input and reply text for playback. Reloading, changing
Stations or disabling the preview disconnects it. Select an available
service again in **Settings → Voice** to resume. Station never silently
switches a saved service to a different provider.

## Transcription

[Transcriber](../../src-server/services/transcription/transcriber.ts) accepts an
absolute local audio/video path. The [sherpa adapter](../../src-server/services/transcription/sherpa-transcriber.ts)
probes audio metadata, converts to temporary 16 kHz mono PCM WAV, detects silences
with ffmpeg, and recognizes one chunk at a time. It prefers silence midpoints
between 20 and 40 seconds and caps chunks at 40 seconds. Token times are
absolute milliseconds. A forced boundary may cut a word; this is a known
quality limit for continuous speech. Only English is supported by this model. MediaRecorder WebM may omit its
container duration: Station still caps conversion at 60 minutes plus one second,
then requires a finite duration within 60 minutes from the decoded WAV. Unknown
input duration cannot bypass the limit or turn a truncated long recording into
success.

The adapter refuses durations over 60 minutes and local files over 2 GiB,
uses a total 15-minute deadline including queue time, bounds child output and total transcript to
2 MiB, registers owned process groups, and handles AbortSignal cancellation.
Temporary audio is removed on success and failure. One adapter is shared by Walkthrough imports and the transcription route. It
handles one recognition request at a time, with up to four requests waiting in
FIFO order. Four slots accommodate the two-import path and a small dictation
burst while bounding retained uploads. A queued abort or deadline removes its
entry without starting recognition. Overflow is a distinct `failed/busy` result;
HTTP returns 503 with `code:busy` and `Retry-After: 5`; direct dictation does
not retry automatically. Admitted Walkthrough imports retry busy admission
with bounded backoff; see the [import guide](walkthroughs.md#limits-and-storage).
Missing components return `unavailable` with downloads, never an empty success.
Only a completed recognizer that hears no speech may return empty segments.

The [HTTP upload](../../src-server/routes/transcription.ts) accepts raw binary
bytes rather than a caller-selected host path. It checks streamed as well as
declared size (32 MiB), limits upload reading to 60 seconds, and checks current
authentication before upload, transcription and response. It is independent of
a Project. The composed body budget passes a lazy bounded stream, so the
preview and current-principal checks precede reading. Refusals close the upload
connection. The built-UI proxy uses a 60-second media receive-idle window and
a 16-minute transcription response window after upload, preserving the
recognizer deadline through that entry point. The media-tools routes require the operator because they install
executables into the instance home. Both route families mount on personal hosts. Selectors are read for each request
and again before download/recognition after reading its body. Disabling does not
cancel a download or recognition already started. A missing or unreadable preview
store selects off. The preview owner requires real human speech accuracy,
platform loading, resource and operator usability evidence before promotion.
See [API](../reference/api.md#local-speech-and-media-tools),
[SDK](../reference/sdk.md#local-speech-and-media-tools) and
[CLI](../reference/cli.md#local-speech-and-media-tools).


Local dictation accepts self-contained WebM/Matroska, Ogg, MP4/MOV and WAV.
The [input policy](../../src-server/services/media-tools/media-input-policy.ts)
lists FFmpeg decoder names (the whitelist is not a list of codec ids) for
AAC, Opus, Vorbis, ALAC and explicit PCM variants;
foreign containers and codecs return `invalid-input`. Safari's
[MP4/AAC recording](https://webkit.org/blog/11353/mediarecorder-api/),
[WebM/Opus support](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/)
and [ALAC/PCM support](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)
are included. The internal Walkthrough path further limits containers to
MP4/MOV and WebM/Matroska, adding only H.264, HEVC, VP8, VP9 and AV1 video
codecs to that audio policy, including the pinned AV1 decoder names `libaom-av1`
and `libdav1d`. The Linux x64/arm64 ffmpeg and ffprobe gzip pins were downloaded,
size/hash checked, and inspected for those names; this is binary inspection,
not Linux runtime qualification. The
[decoder observations](../../src-server/services/media-tools/__tests__/fixtures/linux-av1-decoders.json)
are bound to the asset pins by the acquisition test.
Both paths retain file-only protocols and refuse
concat/HLS/DASH/SDP and other playlist or virtual inputs.

The downloaded FFmpeg bundle pin remains `b6.1.1`, an old decoder bundle.
The macOS arm64 binary reports FFmpeg 6.0; its bundle release label does not
establish the binary version on every platform.
Length/digest checks establish the pinned bytes, not current security fixes.
The narrow decode policies reduce exposure but do not qualify this old decoder
as current; refreshing and qualifying the pins remains a known preview limit.
Host-installed tools take precedence and have their own version provenance.
Missing input files return `invalid-input`; missing executable paths return
`engine-error`, whose voice remedy directs the operator to media-tools status.
Unexpected unavailable results settle as visible failures instead of leaving
the provider in transcribing state.

Large media uploads require ordinary HTTP transport. The separate
[virtual-application pilot](local-collaboration-lab.md) retains its 16 KiB
request-body contract; these upload ceilings do not broaden that transport.
Native-peer media delivery remains unqualified.

## Evidence

The acquisition tests own corrupt length/digest, literal consent, offline
status, native archive traversal/link refusal and decoder resolution. Adapter
tests own unavailability, duration rejection, absolute timing, cancellation,
FIFO/overflow/deadline behavior and two-import publication through the real class.
`DictationSetup.test.tsx` drives both composers from first press to an
editable draft, including consent, a Station switch, Off, a 403, a press that
outlives its chat and a Station that is not verified. It uses a
fake microphone and responses, not real speech. `VoiceDiagnostics.test.tsx`
checks what each test sends, its limits and what ends it. The browser journey
in `tests/voice-providers.spec.ts` feeds a generated tone to the browser's own
recorder and analyser; neither uses a physical microphone. Provider tests exercise the real provider and authenticated SDK upload with fake
fetch responses matching the route, plus live app registration and removal.
Route tests own operator admission and binary upload bounds. See the adjacent
`__tests__` directories. Run with `npm run test:focused -- <file...>`.

`src-server/services/transcription/__tests__/sherpa-transcriber.real.test.ts`
explicitly skips unless macOS and `STATION_REAL_SPEECH=1` are selected. Opting
in consents to fresh real downloads into a disposable isolated Station home,
macOS `say` narration, and a 610-second input. It fails on missing prerequisites
once opted in. `STATION_REAL_SPEECH_EVIDENCE` may name an external JSONL receipt.
Fixture tests do not qualify Linux/Windows shared-library loading or recognition
quality on unsynthesized human narration; record those platform runs separately.
