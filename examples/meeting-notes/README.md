# Meeting Notes

Meeting Notes is a Station example plugin for saving a text transcript as a
Knowledge store record, requesting a structured note from an Agent, and
browsing or searching the resulting records. Its Ask tab returns excerpts;
it does not generate an answer. A build or component test does not establish
that a live model, microphone, Obsidian vault, or Neo4j connection works.

The [Knowledge guide](../../docs/guides/knowledge.md) owns store registration,
indexing, and provider setup. The K5 section in the
[foundation design](../../docs/design/knowledge-foundation.md) records the
original delivery plan and deviations; it is historical context, not a live
qualification receipt.

## Customize without changing Station

Start with the **Team summary template** in Apps → Library → Meeting Notes
settings. For example, enter “List risks, decisions and the owner of each
follow-up.” Choose **Team template** in Capture. The preview shows the
instructions before you compile. Settings are shared plaintext on the Station.
Keep secrets out. Up to 1,200 characters are used.

| Owner | Responsibility | Where to customize |
| --- | --- | --- |
| Station core | Install consent, permissions, settings persistence, local speech tools and queues, Agent runtime, Knowledge roots and Tasks | Configure the existing services on your Station. No meeting-specific route or registry entry is required. |
| Public SDK | Authenticated clients, hooks and shared UI | [preferences](src/preferences.ts) reads manifest settings. [recording](src/recording.ts) calls `transcribeAudio`. [Capture](src/CaptureModal.tsx) writes records. [follow-ups](src/MeetingActions.tsx) uses `useCreateTaskMutation`. |
| Plugin | Capture and review, templates, model instructions, Library actions, record layout and reminder export | Edit [plugin.json](plugin.json), [layout.json](layout.json), [the compiler](agents/compile/agent.json) and [src](src/). Keep the compiler’s response keys in sync with [validation](src/compile.ts). |
| Optional companion | Call detection in the user's browser and native microphone activity | Extend [site detection](companion/meeting.js) or [desktop mappings](companion/native.py) and [the service allowlist](src/detection.ts). The bridge carries presence hints only. |

For a standalone copy, extract the plugin directory outside any Station
checkout. Use Node 24 and a Station CLI with the matching host SDK. From the
extracted directory run the following commands.

```sh
station target
station plugin build
station plugin preview .
station plugin install .
```

Use a development Station for a customized copy. This example retains the
`meeting-notes` plugin and layout IDs and the `compile` Agent slug. A second
copy with those IDs can collide with an existing install. The host supplies
the SDK at runtime. Audio needs a host exposing
`@kontourai/station-sdk/client`’s `transcribeAudio` and automatic saving needs
registered Knowledge root IDs. The npm SDK 0.8.0 declarations lack these
APIs. Capture checks the host at runtime, hides audio controls without the
speech client, and requires a registration ID for automatic saving. Installing
an npm library alone cannot upgrade the host. The optional
[build script](build.ts) uses the public Station shared builder. The repository
commands and relative links to Station documentation below are for contributors.

## Prerequisites and local build

Use a configured Station and explicitly select a writable personal or active-
Project root backed by `kit-default-store` or `kit-obsidian-store`. The picker
filters roots by relevance, not write capability: the read-only
`root:conversations` can be listed but refuses record creation. Root selection
is a UI filter, not an authorization boundary.

Compiling requires the installed `compile` Agent and a usable model connection.
Semantic search separately needs an embedding-capable connection and an index
built for the selected roots. Saving and file-based browsing do not need Neo4j.

```bash
# From the Station repository root; use its managed dependencies.
npm run dependencies:ci
npm run build --prefix examples/meeting-notes
./station target
./station plugin preview ./examples/meeting-notes
./station plugin install ./examples/meeting-notes
```

Preview and install target the selected Station; follow its person-approved
plugin lifecycle. Add the `meeting-notes` layout to a Project and open it.
Building alone does not install the plugin, register a root, or configure an
Agent/model. See the [plugin guide](../../docs/guides/plugins.md).

## Record and review a meeting

Install the plugin with its `agents.invoke` grant. In **Apps → Library**, open
Meeting Notes settings and enable **Meeting assistant (Feature Preview)**.
Enable **Local speech** under **Settings → Advanced → Feature previews**
for recording or import and follow the [speech setup](../../docs/guides/local-speech.md)
to install the tools and English model on the selected Station. Both switches
start off. Paste, text upload and manual compilation remain available without
them. Capture refreshes both the plugin settings and the preview catalog.
Closing Capture, changing Station or observing a disabled or failed setting or preview
stops capture and cancels queued uploads. A running server operation may finish.

1. Open **Capture** over HTTPS or loopback in a browser with MediaRecorder.
   Get permission from everyone first. Choose **Record meeting** or respond
   to a call prompt. For remote calls, share a tab or screen **with audio**,
   then allow the microphone. Only audio is encoded. The browser keeps the
   sharing indicator active. If the picker offers no audio, turn off **Include
   tab or system audio** for an in-room microphone recording.
2. Wear headphones to keep remote speech out of the mic. Muting the meeting
   app leaves Station's microphone live. Use **Pause** in Station to exclude
   both sources. End with **Stop recording**. Ending the browser share or
   losing a track also ends capture. Check the [audio meters](src/MeetingVisuals.tsx)
   while people speak. Mic shows your microphone and Call shows the shared audio.
   If Call stays silent during remote speech, check the shared tab and its audio.
   The meters use local Web Audio samples. Recording can continue when meters
   are unavailable.
3. Audio goes to the selected Station, which can be a different machine.
   [The recorder](src/recording.ts) sends separate files for Mic and Call
   every 15 minutes, on pause and at stop. **Rolling transcript** shortens
   the interval to 30 seconds, increasing requests and recognition overhead.
   Four hours is the recording limit. Browser timers can run late. File
   boundaries can cut a word. Existing recordings can go through the same
   recognizer via **Import audio**. Selecting a file sends it
   immediately, with a 32 MiB and 60 minute limit. Use WAV, WebM, Ogg or
   MP4/MOV with a [supported audio codec](../../docs/guides/local-speech.md).
4. Keep Capture open. The [review player](src/ReviewAudio.tsx) holds the audio
   in memory. Download individual clips before leaving to keep them. Use
   **Retry failed audio** after fixing a problem. Search the lines, select
   one to play that clip at its timestamp, rename the sources, then choose
   **Append all to transcript** and edit the text. Mic and Call identify
   input channels. Multiple people on one channel share a label.
5. Select a writable Knowledge root and choose a general, sales, engineering
   or custom summary. **Save and compile** saves the transcript before
   requesting a title, summary and action items. To automate this for one
   recording, start with an empty transcript and a selected registered root,
   then check **Save and compile automatically** before recording. It uses
   that root and template. Editing the draft or switching roots during capture
   leaves the recording for manual review. Failed recognition needs manual
   review too. Each successful compilation creates a separate note.
6. Expand an [action item](src/MeetingActions.tsx) below the compiled note
   in Capture. Review the wording, owner and date against the transcript.
   **Create Task** shares the edited title with the displayed Project. It
   keeps the transcript in its existing root and does not dispatch
   work. To set a calendar reminder, choose a local date and time, select
   **Download reminder**, then import the file into your calendar. The file
   requests an alert at the start of a 15-minute event. Calendar settings
   control delivery. A download alone schedules nothing.
7. In **Library**, select the raw meeting transcript and ask a question.
   [Meeting questions](src/MeetingQuestions.tsx) numbers the nonempty lines
   and asks for a supporting line number. The plugin displays the original
   transcript line and withholds answers without a valid citation. Check
   that the selected line actually supports the answer. Compilation and questions send text to the configured
   model, which may be remote and charge for usage. No follow-up runs on its own.

## Optional call detection

In Chrome, open `chrome://extensions`, enable Developer mode, and load
[companion](companion/) unpacked. Keep the directory in place. In Station
select **Watch for meetings**, then click the extension on that Station tab.
Only connect a trusted Station. The **ON** badge indicates the watching tab.
The extension needs access to the meeting sites in its
[manifest](companion/manifest.json). It checks for in-call controls roughly
every three seconds. The Station page receives the service name, a random
session ID and whether desktop detection is connected. No call URLs, titles,
attendee names or media are sent by the extension.

The [browser detector](companion/meeting.js) looks for English leave controls
on Google Meet, Zoom, Teams, Slack, Webex and Discord. Site changes, hidden
controls, frames and translations can defeat these heuristics. To also look
for desktop calls, optionally register the [native host](companion/native.py)
for your current Chrome user with Python 3.9+ on macOS 14.2+ or Windows.
Copy the extension ID from Chrome and run from the repository root.

```sh
python3 examples/meeting-notes/companion/install.py YOUR_EXTENSION_ID
```

On Windows use `py -3` in place of `python3`. Reconnect the extension after
installing. The host checks Core Audio process input activity on macOS or
the current user's microphone history in Windows ConsentStore. It reports
known active apps including Zoom, Teams, Slack, Webex, Discord and FaceTime
on Mac. A mic test can trigger a prompt. Muting, stale registry entries or a
helper process with a different name can mislead the detector. It never starts
a recorder. To remove it, remove the manifest printed at install and the
adjacent `station-meetings.py`. On Windows also remove `station-meetings.cmd`
and the current user's `Software\Google\Chrome\NativeMessagingHosts\ai.kontour.station_meetings`
registry key. Remove the unpacked extension in Chrome.

A detected call shows an **Open recorder** toast through the public SDK's
`useToast` hook. For a reminder while another tab or app has focus, turn on
**System notifications** under **Watch for meetings** and allow browser
notifications. Browser and operating system settings control delivery. The
system prompt omits the service name. Both prompts stay on this device and
[the plugin](src/detection.ts) never publishes call presence to the shared
Station notification feed. If permission is blocked, Station's toast and
the in-pane prompt still work.

Opening an alert takes you to the recording controls. Choose your audio
sources and **Record until I leave** or **Dismiss**. No alert starts
recording. The detector follows one
call at a time. After the signal disappears, choose **Keep recording** within
12 seconds to override auto-stop. Lost contact with the extension expires
after 45 seconds. A manual recording ignores call hints. Check the indicator
when leaving a meeting. Keep the pane open in its own tab. Closing or reloading
the pane loses unsaved audio and drafts. Reconnect after reopening.

## Verification

```sh
npm run test:focused -- examples/meeting-notes/src/__tests__/*test*
npm run build --prefix examples/meeting-notes
npm run install:playwright
PLAYWRIGHT_BROWSERS_PATH=0 node examples/meeting-notes/companion/verify.mjs
python3 -B -m unittest discover -s examples/meeting-notes/companion
npm run test:e2e:product -- --spec=tests/meeting-notes.spec.ts
```

The extension test loads the unpacked worker in Chromium and injects its bridge
on a fixture origin. It exercises simulated leave controls. The Python tests
check filtering and framing. The installed-plugin test uses synthetic media
streams, real Chromium encoding, a presence event, the real Agent and store,
and fixture responses for speech and the model. The fixture journey also
checks the calendar download and creates a Task in the isolated Project.
On macOS set
`STATION_REAL_SPEECH=1` on the E2E command to opt into the pinned speech
downloads and `say` narration. Also set `STATION_MEETING_TEST_OLLAMA_PORT` to a
dedicated loopback Ollama port serving `qwen2.5:3b` to test local generation
and the quoted answer. Real conference apps, hardware permission prompts,
background notifications and Windows require separate device checks.

## Capture, compile, and recall

1. **Capture:** choose a writable root, paste a transcript or upload a `.txt`
   file. A loaded-file notice names the file and asks you to review the
   transcript before saving; loading a file does not save a record.
   Choose **Save transcript** when ready. The
   [Capture component](src/CaptureModal.tsx) calls the public
   [`createKnowledgeRecord`](../../packages/sdk/src/client/knowledge.ts)
   client. It writes a `raw` record with category `meeting-transcript` and a
   caller-supplied `station.meeting-notes.capture` provenance label.
2. **Compile:** after saving, choose **Compile**. The
   [compile helper](src/compile.ts) invokes `compile` through the
   [public SDK invocation client](../../packages/sdk/src/api-agent-runtime.ts),
   requests `{title, summary, actionItems}`, and checks that response shape.
   If a local model fills in the schema’s `properties` object, those values
   pass through the same checks.
   It then writes a `compiled` record with category `meeting-note`, a forward
   `source` link to the saved raw ID, and `provenance.source_ids: [rawId]`.
   Review the generated text; schema-shaped output is not proof of accuracy.
3. **Library:** select the root again. The
   [graph pane](src/GraphPane.tsx) reads its file-based record graph and opens
   canonical record details and source links through the public SDK. It does
   not require the semantic index. Capture calls the plain record client, so
   it does not perform the graph-query invalidation offered by the SDK's
   `useCreateKnowledgeRecordMutation`; reload/refetch before concluding that
   a cached graph reflects a new save.
4. **Index explicitly** before expecting the new records in Ask:

   ```bash
   ./station target
   ./station knowledge reindex --root=<selected-root-id>
   ```

   Inspect the selected Station and rebuild result. The
   [record route](../../src-server/routes/knowledge/knowledge-record-routes.ts)
   writes the store; it does not rebuild the retrieval index.
5. **Ask:** the scope starts at all personal + active-Project roots. Choose a
   specific relevant root if needed, then search. [AskPane](src/AskPane.tsx) uses
   `useSearchKnowledgeIndexMutation` and shows title, category, excerpt, and
   score. **View source record** fetches the current full record. The
   [search route](../../src-server/routes/knowledge/knowledge-index-routes.ts)
   re-reads the record and withholds an indexed excerpt the record's current
   body no longer contains, so after an edit the record is missing from Ask
   until you reindex. Ask does not show the route's stale-index report. Open the
   source to inspect its lifecycle. After changing embedding models, roots
   built with the old model return nothing until rebuilt, as described in the
   Knowledge guide.

## Capture and provenance limits

The transcript is text input, not an authenticated meeting recording. The
record route accepts the submitted provenance label; that label does not prove
who spoke or captured the material. Save and Compile retain the submitted
root and text; Compile also retains its source ID. Editing or switching roots
clears the saved IDs, and late results cannot label the changed draft or enable
Compile for it. A pending compile can still write its originally submitted
note. Upload read failures preserve the typed draft and show an error; a late
file read cannot replace newer edits.

The compile helper does not re-read or lock the stored raw record. External
edits or deletion can still invalidate that source relationship. Verify both
records before relying on their provenance; this is not an immutable recording
or a source-revision check.

The extraction prompt originated in the earlier Meeting Transcription modal.
The current owner is [compile.ts](src/compile.ts); do not infer equivalent live
behavior from that shared prompt history. Model invocation and record creation
are separate operations. A failed or uncertain request does not prove that no
model work or record write happened; inspect the result before retrying.

## Optional Neo4j developer surface

The Library's **Files / Neo4j view** toggle uses the public
[`useKnowledgeGraphNeo4jQuery` and sync mutation](../../packages/sdk/src/query-domains/knowledgeStores.ts).
Selecting Neo4j reads that projection; **Sync now** requests a separate write.
Unconfigured or unavailable connections return an explicit error rather than
an empty successful graph.

This is not an ordinary Settings setup path. The
[connection registration](../../src-server/knowledge-store/neo4j-connection.ts)
is process-local, and the runtime mounts the
[graph routes](../../src-server/routes/knowledge/neo4j-graph-routes.ts) without a
production registration caller. Starting Docker or calling the registration
function in a separate script does not configure a running Station. A developer
harness must provide the connection in that same process, including credentials
required by its Neo4j server; the real-driver dependency must also be available.
The generic connection probe establishes TCP reachability only.

The intended dual-root exercise is to capture and recall the same meeting in a
Git-backed Obsidian vault and a default-file root, then explicitly sync a root
into Neo4j and inspect the projected records and `shortestPath`. Treat this as
a qualification procedure, not proof that both adapters or views behave
identically. The projection is not a canonical store or a retrieval index.
Removed source records and changed links need separate reconciliation coverage;
an unchanged-record write count does not prove a fully synchronized graph.

The [Neo4j test file](../../src-server/knowledge-store/__tests__/neo4j-connection.test.ts)
contains TCP and real sync/read/path tests guarded by
`KNOWLEDGE_NEO4J_TEST_URL`. Those live tests currently construct their driver
from the URI alone; a credential-requiring daemon is not configured by that
variable. With the variable unset, live tests are skipped, not passed:

```bash
npm run test:focused -- src-server/knowledge-store/__tests__/neo4j-connection.test.ts
```

Real microphone capture, model-backed compilation, dual-adapter use, and a live
Neo4j journey require separate evidence. Component tests use mocked SDK calls;
store and route tests prove their own boundaries, not the entire installed
plugin journey.
