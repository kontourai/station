# Station UI consistency review

Snapshot from 12 December 2026. This review follows the [whole-app journeys](../plans/whole-app-ux-campaign.md). It records a browser audit and specific repairs. Physical devices, production providers and full release qualification remain open.

## Highest-impact findings

- **Files & connections.** The operator of a new local Project saw “Project not found” when opening Library with the preview on. The Project was available elsewhere. The Library routes now resolve the current person before the existing operator check. Upload and preview both use that check.
- **Chat recovery.** An unverified open could offer Retry, Resync and Start new chat at once. The composer keeps Resync when its status control is available. The notice supplies Retry when that control cannot show it. Starting over keeps the draft. A separate history failure can still be retried independently.
- **Finding controls.** Settings used to send both Appearance links to the top of the page. The outgoing Settings page also removed the next page’s section from the URL. Section validation now stops at the route boundary. **Choose accent** focuses the destination control. **Text size** is now editable directly in Settings. The original Settings catalog ids still work.
- **Apps.** **Your apps** opens the personal library. **Discover** finds new apps. Home shows the extra Discover tip only on phones, where the drawer hides the sidebar.
- **Keyboard and voice access.** A toast used to contain buttons inside another button. Navigation, dismissal and actions now have separate keyboard controls. A turn with its own Open command gets no duplicate. Shortcut buttons include their displayed binding. Region choices and Resync separate their visible words. A scrollable empty transcript uses the same overflow check as a dialog.
- **Skills.** Keep the name as the row name and the source and description as metadata. A source repeated inside a long group remains useful when its heading has scrolled away. Tests query both the name and the description. The 13 December follow-up below addresses the automated warning. Speech input still needs a device check.

## Changes checked in this branch

| Journey | Problem observed | Change and evidence |
| --- | --- | --- |
| Check logs and diagnostics | Search and time bounds used raw fields. The phone search and disclosures were undersized. | Logs and Monitoring use the kit fields. Framed pages share the phone field minimum. Search has a name and a separate clear action. The Profile copy button and Tasks view switch also have larger touch targets. |
| Choose an engine | Long explanations push the third choice down. A local model looks as though it requires a key. Unavailable installs can promise a one-command install. | Lead with the relevant plan or key. Explain Ollama and conditional key entry. Show install hints only for an offered recipe. Component tests cover operator, viewer, pending, refusal and action routing. |
| Find a setting | Quiet hours and text size returned no matching control. The phone picker kept naming the old topic. | The Settings and palette catalog shares the new search terms. The picker shows All sections. Clear search restores focus and the prior topic. The overview uses the same navigable row for Customize as its neighbours. |
| Set delivery preferences | At 320, 390 and 1440 CSS pixels, the selected agent level was clipped. On phones, editing used 14px text. Losing the device list silently removed controls. | Shared fields and checkboxes, room for the selected value, and a retry scoped to devices. The device name distinguishes each Hide content control. Tests check field-specific writes and preserved values. |
| Choose a voice service | Two copies of the selector allowed choosing a service marked unavailable. | One selector handles both lists, disables unavailable options and explains an empty list. Selecting local speech persisted across a browser reload. No audio was recorded. |
| Search chats | With Chat workspace on, the filter hit area crossed into Search by 4px and the displayed shortcut was missing from the accessible name. | The toolbar uses the next spacing token and derives the name from its contents. Both controls opened their respective surfaces in Chromium. |
| Open or collapse a Project | With Chat workspace enabled, the invisible New chat button covered the centre of the disclosure and 4px of the Project link. Targets moved on hover. | Kept New chat visible in its own flex slot and reserved space for reordering. Removing the idle positioning rule in the live page restored the three distinct hit centres and allowed collapse, expand and keyboard focus. |
| Read Settings on a phone | The global field minimum lost to local editor styles. Update metadata could extend past a narrow screen. Permissions nested small cards inside another tinted panel. | Applied the field minimum at the Settings scope, kept 44px targets, allowed metadata to wrap and paired each permission label with its current value. Removed one focus-outline suppression. |
| Open another Station | The address and name inputs measured 43px tall. Code and QR actions measured 18px. | The Connect stylesheet gives them a 44px minimum on narrow or touch devices. The rebuilt saved Stations screen cleared those four reports. |

## Evidence and limits

- **Broad sample.** [Gallery run 48979444975](https://github.com/kontourai/station/actions/runs/48979444975), artifact 16621850533, revision `183e524c6d`, supplied 430 captures, including 218 phone captures. The local Gallery startup exceeded its deadline. The hosted sample matched the earlier 430 screen names. The branch base `7839614440` added four Station overview combinations. The sample predates the repairs and cannot approve their pixels.
- **Gallery signals.** In the earlier hosted sample, across 16,223 measured controls, 74 screen and finding pairs appeared on 14 screens. These include 48 small targets in six mobile captures, two horizontal overflows, 16 label mismatches, four keyboard-scroll findings, three overlapping actions and one nested interactive toast. The same defect can appear in several captures. One peer connection capture needed a second attempt. The existing findings allowlist was left intact.
- **Future state.** On an isolated personal Station, 103 switches were off and one was on initially. All 104 offered previews were enabled, read back from the server and counted in the UI. Developer tools and all eight developer previews were switched on and checked after reload. Guided engine setup, Continue after restart, Visual skills and Inbox Task questions were already on as transitional entries. The runtime catalog is the authority. Product defaults and the operator's settings did not change.
- **Live route pass.** On the working tree based on `7839614440`, the initial preview pass captured 49 routes each at 390px dark and 1440px light. They comprised the 25 root and Station destinations and 24 Settings sections. At 390px, Device hosts and Plugin visibility initially showed only the shell. Both rendered when checked again with an explicit section wait. A visible main landmark alone is insufficient evidence. The desktop sidebar pair repeated on 48 routes.
- **Project pass.** A disposable Project added 11 destinations at both widths in light mode. They included Overview, Room, Tasks, Files & connections, and seven Project settings views. The Library failed at both widths. The empty Tasks view's List action measured 41 × 44px. No editable phone field in this sample fell below 16px. On a 320px dark screen, the Settings path from search to saving Quiet hours, reloading, clearing an empty search and finding Text size also worked.
- **Hit testing.** At 390px the dock intercepted the lower edge of Keyboard shortcuts and Refresh sources. Their centres remained reachable. All nine sampled points on each control, the Instructions field and Managed limit were reachable after scrolling to centre. At 1440px, Check now, Retry check and See why each owned all nine sampled points despite overlapping row rectangles. The engine switch lost one corner to the row link. These probes check hit geometry only.
- **Typography.** The advisory found 38 undersized fields across Agent runs (14), Host options (10), Account (4), Chat (4), Knowledge (3), Sources (2) and System (1). A rebuilt 390px light pass found zero in those sections. The [Chromium regression](../../src-ui/src/__tests__/notification-settings.browser.test.tsx) exercises the rendered notification components with Station's styles and fonts at 320, 390 and 1440px, including Compact at 90% and 125%. React tests separately exercise saves and failures. WebKit focus zoom and physical touch remain unverified.

## Follow-up validation

The combined-preview pass was repeated on an isolated build at `6787321e8a`. The server offered 104 switches. All 104 read back enabled. After reloading Developer tools, the master switch and eight device switches were on. The operator uploaded a text file to a new Project, reloaded and opened its contents. The compiled desktop sidebar kept all three hit centres through hover, collapse, expand and keyboard focus. On a 320px dark screen Quiet hours survived reload. Clearing search restored focus.

A second check caught a real route failure missed by the mock navigation test. The new Appearance URL lost its section before the page rendered. At `9cf2f23545` the browser opened the accent picker from Settings, verified focus on entry and reload, applied a color and reset it. Board creation, edit, launch, deletion and keyboard return ran at 390px and 1440px in both themes. Two real Stations exercised delegated chat, draft recovery after a refusal and relay reads across health checks. A live contributor could read the Project room and received the account-bound device refusal on the Library listing. The first version of that test expected a later Project-level refusal and failed on the actual 403.

On a third combined-preview pass at `5baa3d0417`, keyboard activation, reload and Back reached both Appearance destinations at 390px, 1024px and 1440px. All 104 previews and eight developer switches were enabled. Opening Logs and expanding the time range exposed five fields with 16px text at both touch widths. On a 390px screen shortened to 455px, the last automation template, Knowledge disclosure, last shortcut and Tasks view switch remained reachable after scrolling.

That pass found more issues inside the destinations. The four Text size labels ran together and measured only 21px high. Monitoring offered a 9 × 15px remove button. The Tasks switch was 44px wide on a tablet but only 26px high. The selected Skills filter failed contrast in light mode. A targeted Gallery capture also measured 13px in Search apps.

- Text size now uses Station's segmented control. At 320px, the browser selected 125%, reloaded, measured four separate labels at least 44px square with room for their text, then reset to 100%.
- Each applied Monitoring filter is one button. The browser pressed the agent label at 390px and checked the event list recovered. Board creation, search, editing and deletion passed in both themes at 390px and 1440px, including the search text minimum on phones.
- Tasks uses the touch minimum in both dimensions. The selected Skills filter uses the normal text color against its tinted background.
- The 15-screen Gallery comparison against the stored references reported pixel changes on all 15. The more recent hosted sample already showed differences in the connection sheet, sidebar and Settings layout. The product checks reported 31 previously listed findings absent and eight remaining, all Skills label warnings. Those counts apply only to this sample before the last fixes. The review leaves the references and allowlist intact.

The next 49-screen capture at `1a4d6cd0d0` exposed two more issues. The Project message field and thread reply measured 14px in both phone themes. The compact composer now uses the 16px field minimum for its font and line calculations. Both scenes check the rendered value. Desktop recovery reached the disabled inbox Retry control, but a 200ms timeout expired before Playwright produced the expected error wording. The test now checks disabled state, sends five pointer presses over the control with its response held, and checks the request count before and after recovery.

The combined-preview pass also verified 44px or larger targets for all four text sizes, the active Monitoring filter, Skills' **All** filter and the Tasks switch at 390px and 1024px with a touch pointer. The selected Skills filter cleared the light-mode contrast finding. The remaining Skills row label warnings require separate voice testing.

## Further product checks

The following table separates the original survey from scenarios that need seeded work, a running provider or a particular device. Opening a route alone does not qualify its workflow.

| Area | Evidence available | Next check and decision |
| --- | --- | --- |
| Home, Chats, history and inbox | Live empty states and sidebar, Gallery recovery captures | Preserve the selected Project and unsent text through reconnect, close and Back. Distinguish “no chats” from “couldn't load”. |
| Agents, Customize, Engines, Providers, Tools and Knowledge | Live routes, setup and inventory states | Verify that each secondary action fires once without opening the stretched row link. Check the switches with touch and keyboard, including failure and retry. |
| Project, Room, Tasks, files, Git and pull requests | Live empty Project, repaired Library and missing repository, plus Gallery review and repository access states | Follow a real task from a question through a review decision and return to the exact thread. Check that a missing repository offers one setup path. No live dispatch, terminal, commit or PR action was exercised. |
| Apps, Boards, Skills and plugins | Live Discover and Skills, hosted inventory and overlay states | Verify the selected chip in custom themes. Try a long skill name with a badge, import failure and retry. Check undo and plugin recovery after an interrupted edit. |
| Automations and Standing Agents | Live empty states and templates | Distinguish a preview from a scheduled run. Check timezone, cancel, pending save and a failed run with no duplicate job. Do not count opening a template as a run. |
| Stations, devices, fleet, people, access and sharing | Live local management pages, Gallery pending, invalid, denied and decided requests | Verify the paired device label is clickable over the full row. Exercise consent, expiry and return with two principals. A local browser does not establish remote access, native pairing or physical-device behavior. |
| Appearance, Profile and shortcuts | Live controls in both layouts | Verify the full hit area of visually hidden radios, including the extended targets on segmented controls. Inspect the custom accent, profile copy button and disabled shortcut names. Test keyboard focus, system theme and 125% text. |
| Developer, logs, monitoring and usage | Live Logs and Monitoring, Gallery telemetry states | Test filtering a long record, pausing refresh and returning without losing position. |

## Follow-up on 13 December 2026

On an isolated build based on `96312c9aa8`, all 105 offered Station previews and
eight device previews read back enabled. The same 320px Text size journey
passed with defaults and with those previews together. The test resets the
Station switches after checking reload. The phone route sweep separately
exercises the client with every preview in its current catalog enabled.

| Journey | What the follow-up checked |
| --- | --- |
| Select a skill or Station | The skill title is the button. The badge and description remain available through its accessible description. All nine sampled points opened the same target in phone WebKit and desktop Chromium hit tests. The Station menu already includes both the saved name and state in its accessible name. The switcher opened from the keyboard and Escape restored focus. Four Gallery scenes check online and disabled choices. |
| Use a switch or check a server | The engine state word and the corners of the track belong to the switch. The server name and status open details, with a separate Check now action. Phone tests add, check, rename, enable, disable and remove a server. They compare the displayed check time with the latest response. |
| Import or update | A rejected request preserves the batch. A real partial import gives each file a result and lets the operator open the saved Markdown. An unreadable file leaves no partial batch ready to send. A skill named `new` opens separately from Write one. A controlled plugin update fails once, then the installed version changes after retry. |
| Recover work | Two clients see a held message after reload. Cancelling one of two identical messages removes only its delivery key. A saved Task answer survives restart. Review covers lost transport, denied refresh, comments, a seeded walkthrough, a keyboard pin on a real browser capture and four Timeline images loaded by scrolling in both themes. |
| Schedule and monitor | Cancelling or pressing again during save creates no extra job. A refused name keeps the prompt, and correcting it saves one job with the local time zone. The test uses a controlled scheduler. Monitoring finds the end of a long record after pausing and resuming. |
| Pair and regain access | A phone-sized browser retains its pairing across restart. The suite checks independent revocation, denial and subsequent approval by another principal. |

The full local Gallery captured 434 screens, including 220 phone layouts,
and measured 16,275 controls. All 80 historical allowances were absent and
were removed. The capture found three overlapping tool actions and seven
small fields across emoji search, Board setup and session context. A focused
12-screen capture after the fixes included all eight affected screens and
reported zero findings with the empty allowlist. The full run preceded the
last fixes. Stored pixel references were unchanged.

WebKit at 390px kept search at 16px and viewport scale at 1 through focus.
The original desktop WebKit sign-in stalled during startup. Deferring
offline registration until the first screen is ready allowed sign-in,
keyboard navigation and a saved-session link in a fresh browser context.
A separate desktop WebKit reload with an active service worker still
stalled at startup. The phone test exercises an in-place reload.
Browser checks leave physical touch, Voice Control, native pairing, live
provider execution and release qualification unverified.

## Unattended checks

The [weekly browser jobs](../guides/testing.md#combined-preview-journey)
repeat the Settings and phone checks in Chromium and WebKit. The desktop
case starts signed out with a fine pointer. It checks the destination of
each Settings shortcut and keyboard focus on the current text size.
The route sweep writes the current Station previews in a temporary home,
checks each destination inside the main landmark and restores the catalog.
Search must retain focus at a readable size without zoom. Skills must
expose the row's description, accept edge taps and open from the keyboard.
A microphone denial must leave the draft intact. A successful retry must
append the dictated words once without sending.

At 320px and 125% text, **Full width** extended 14px beyond the screen.
Display now groups the four related settings in one card. Choices share
an even column layout. Card headings line up with row labels, and the
font menus fill the row on phones. The journey
checks every choice in Answer width, Mode, Density, Motion and Text size
for clipping, alignment, overlap and touch size. Settings search lets
people choose a size directly, without a trip through Theme.

The [macOS jobs](../strategy/daily-driver-qualification.md) exercise
Keychain recovery and local transcription. Physical touch, a hardware
microphone, system Voice Control and complete native pairing still need
separate evidence. Live provider execution is opt-in.

## Keeping the next change small

Use the [UI instructions](../../src-ui/AGENTS.md) and [Gallery product assertions](../guides/testing.md#gallery-product-assertions). Reproduce the task from its normal entry point with the default configuration, then with relevant previews together in a temporary home. Wait for the destination's actual control. Check the saved result after reload, the failure path, and keyboard return.

Prefer a shared control or state component before adding a selector. Check the selected value, focus outline, trailing actions and scroll boundaries in the actual container. Gallery now fails on new editable phone fields below 16px. Use a focused failing regression for a confirmed bug. Keep measured exceptions shrinking and distinguish browser observations from provider, native and release evidence.
