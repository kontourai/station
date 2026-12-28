interface GlyphProps {
  className?: string;
}

/**
 * One 16px stroke glyph from a path. Exported so a lazily loaded surface can
 * keep its own glyphs in its own chunk (the Diff pane's toolbar) rather than
 * adding them to this eagerly loaded module.
 */
export function glyph(path: string) {
  return function Glyph({ className }: GlyphProps) {
    return (
      <svg
        aria-hidden="true"
        className={className}
        fill="none"
        focusable="false"
        height="1em"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
        viewBox="0 0 16 16"
        width="1em"
      >
        <path d={path} />
      </svg>
    );
  };
}

export const AgentGlyph = /* @__PURE__ */ glyph(
  'M4 13v-1.5A2.5 2.5 0 0 1 6.5 9h3a2.5 2.5 0 0 1 2.5 2.5V13M8 2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
);
export const ArchiveGlyph = /* @__PURE__ */ glyph(
  'M2.5 5.5h11v8h-11v-8ZM2 2.5h12v3H2v-3Zm4 6h4',
);
export const SendModeGlyph = /* @__PURE__ */ glyph(
  'M2.5 4.5h2c2.5 0 4.5 7 7 7h2m-2-2 2 2-2 2M2.5 11.5h2c2.5 0 4.5-7 7-7h2m-2-2 2 2-2 2',
);
export const ArrowDownGlyph = /* @__PURE__ */ glyph('M3 5.5l5 5 5-5');
/** Corners pointing out — grow a surface to full screen (#4391). */
export const ExpandGlyph = /* @__PURE__ */ glyph(
  'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
);
/** Arrows to both edges: make something as wide as the screen. */
export const FitGlyph = /* @__PURE__ */ glyph(
  'M1.5 3v10M14.5 3v10M4 8h8M6 6 4 8l2 2M10 6l2 2-2 2',
);
/** Corners pointing in — return a full-screen surface to its peek size. */
export const RestoreGlyph = /* @__PURE__ */ glyph(
  'M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5',
);
export const ArrowLeftGlyph = /* @__PURE__ */ glyph('M10.5 3 5.5 8l5 5');
export const ArrowRightGlyph = /* @__PURE__ */ glyph('M5.5 3l5 5-5 5');
export const SendGlyph = /* @__PURE__ */ glyph(
  'M8 12.67V3.33M3.33 8 8 3.33 12.67 8',
);
/** Something leaves here for somewhere else; not "opens in a new window". */
export const ArrowUpRightGlyph = /* @__PURE__ */ glyph(
  'M4.5 11.5l7-7M6 4.5h5.5V10',
);
export const ArrowUpGlyph = /* @__PURE__ */ glyph('M3 10l5-5 5 5');
export const AttachmentGlyph = /* @__PURE__ */ glyph(
  'm6 8.5 3.8-3.8a2 2 0 1 1 2.8 2.8L7.4 12.7a3 3 0 0 1-4.2-4.2l5-5',
);
/** A notification bell — the header's Notifications control. */
export const BellGlyph = /* @__PURE__ */ glyph(
  'M12 5.5A4 4 0 0 0 4 5.5c0 4.7-2 6-2 6h12s-2-1.3-2-6M9.2 14a1.4 1.4 0 0 1-2.4 0',
);
/** Kanban columns — the Console Board pane tile. */
export const BoardGlyph = /* @__PURE__ */ glyph(
  'M2.5 3h3.2v10H2.5V3Zm3.9 0h3.2v7H6.4V3Zm3.9 0h3.2v5h-3.2V3Z',
);
/**
 * A git branch: a trunk node, a branch node, and the fork joining them.
 *
 * Replaces `⎇` (U+2387 ALTERNATIVE KEY SYMBOL), which four surfaces drew as
 * the branch marker. That codepoint means "Alt"; it resembles a branch by
 * accident, and it is outside the bundled font subsets, so on a host without
 * a font covering Miscellaneous Technical it drew a tofu box in place of the
 * repository's branch (#1649).
 */
export const BranchGlyph = /* @__PURE__ */ glyph(
  'M4 2.5V10M2 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M10 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M12 6a6 6 0 0 1-6 6',
);
export const BrainGlyph = /* @__PURE__ */ glyph(
  'M6.2 3.2A2.3 2.3 0 0 0 2.5 5a2.2 2.2 0 0 0 .7 4.2A2.4 2.4 0 0 0 6.5 12v1.5M9.8 3.2A2.3 2.3 0 0 1 13.5 5a2.2 2.2 0 0 1-.7 4.2A2.4 2.4 0 0 1 9.5 12v1.5M8 2.5v11M5.5 6H8m2.5 3H8',
);
export const CalendarGlyph = /* @__PURE__ */ glyph(
  'M3 3.5h10v10H3v-10Zm0 3h10M5.5 2v3m5-3v3',
);
export const ClockGlyph = /* @__PURE__ */ glyph(
  'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM8 5v3.2l2.2 1.3',
);
export const CameraGlyph = /* @__PURE__ */ glyph(
  'M2.5 5h2l1-1.5h5L11.5 5h2v7h-11V5ZM8 6.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
);
export const ChartGlyph = /* @__PURE__ */ glyph(
  'M3 13V8m5 5V3m5 10V6M2 13.5h12',
);
/** A list with ticks: a Tasks view. `CheckGlyph` stays for done and selected. */
export const ChecklistGlyph = /* @__PURE__ */ glyph(
  'M2.5 4.5l1 1 2-2M2.5 9l1 1 2-2M7.5 4.5h6M7.5 9h6M7.5 12.5h6',
);
export const CheckGlyph = /* @__PURE__ */ glyph('m3 8 3.2 3.2L13 4.5');
export const TrashGlyph = /* @__PURE__ */ glyph(
  'M2 4h12M6 4V2h4v2M3.33 4l.67 10h8l.67-10M6.67 6.67v4.66M9.33 6.67v4.66',
);
export const CloseGlyph = /* @__PURE__ */ glyph('M3.5 3.5l9 9m0-9-9 9');
/** Angle brackets and slash — the Coding pane tile. */
export const CodeGlyph = /* @__PURE__ */ glyph(
  'm5 5-3 3 3 3m6-6 3 3-3 3M9.5 3.5l-3 9',
);
/** #2312: discard (delete) — a bin, not the Archive box, which implies recoverable. */
export const CopyGlyph = /* @__PURE__ */ glyph(
  'M5.5 5.5V3.5A1 1 0 0 1 6.5 2.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M3.5 5.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z',
);
export const DiscardGlyph = /* @__PURE__ */ glyph(
  'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4',
);
export const DatabaseGlyph = /* @__PURE__ */ glyph(
  'M3 4c0-1 2.2-1.8 5-1.8S13 3 13 4s-2.2 1.8-5 1.8S3 5 3 4Zm0 0v4c0 1 2.2 1.8 5 1.8S13 9 13 8V4m-10 4v4c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V8',
);
/** Two compared branch nodes (git-compare) — the Diff pane tile. */
/** A personal dashboard: independent tiles rather than workflow columns. */
export const DashboardGlyph = /* @__PURE__ */ glyph(
  'M2.5 2.5h4v4h-4v-4Zm7 0h4v4h-4v-4Zm-7 7h4v4h-4v-4Zm7 0h4v4h-4v-4Z',
);
export const DiffGlyph = /* @__PURE__ */ glyph(
  'M4.5 6.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4Zm0 0v7M11.5 9.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm0 0v-7',
);
export const DocumentGlyph = /* @__PURE__ */ glyph(
  'M4 2.5h5l3 3v8H4v-11Zm5 0v3h3M6 8h4m-4 2.5h4',
);
export const EditGlyph = /* @__PURE__ */ glyph(
  'm3 11-.5 2.5L5 13l7.5-7.5-2-2L3 11Zm6.5-6.5 2 2',
);
/** A processor for a generic engine. The bolt identifies Full access only. */
export const EngineGlyph = /* @__PURE__ */ glyph(
  'M4 3.5h8a.5.5 0 0 1 .5.5v8a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5ZM6 1.5v2m4-2v2m-4 9v2m4-2v2M1.5 6h2m-2 4h2m9-4h2m-2 4h2M7 7h2v2H7Z',
);
export const FullAccessGlyph = /* @__PURE__ */ glyph(
  'm9 1.8-6 7h4l-1 5.4 7-8H9l0-4.4Z',
);
/** An arrow leaving a box: opens on the forge, in the browser. */
export const ExternalLinkGlyph = /* @__PURE__ */ glyph(
  'M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3',
);
export const LinkGlyph = /* @__PURE__ */ glyph(
  'm6 10 4-4M6.5 5.5l2-2a2.8 2.8 0 0 1 4 4l-2 2m-1 1-2 2a2.8 2.8 0 0 1-4-4l2-2',
);
export const FolderGlyph = /* @__PURE__ */ glyph(
  'M2.5 4.5h4l1.3 1.5h5.7v7h-11v-8.5Z',
);
export const GlobeGlyph = /* @__PURE__ */ glyph(
  'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm0 0c1.5 1.6 2.2 3.6 2.2 6S9.5 12.4 8 14M8 2C6.5 3.6 5.8 5.6 5.8 8s.7 4.4 2.2 6M2.3 8h11.4',
);
export const HandGlyph = /* @__PURE__ */ glyph(
  'M4.5 8V4.5a1 1 0 0 1 2 0V7m0-3.5a1 1 0 0 1 2 0V7m0-3a1 1 0 0 1 2 0v3m0-2a1 1 0 0 1 2 0v4a4 4 0 0 1-4 4H7a4 4 0 0 1-3.4-1.9L2 8.7a1.2 1.2 0 0 1 2-.7l1 1',
);
/** A house — the Home pane tile. */
export const HomeGlyph = /* @__PURE__ */ glyph(
  'm2.5 8 5.5-5.5L13.5 8M4.5 6.5v7h7v-7',
);
export const InboxGlyph = /* @__PURE__ */ glyph(
  'M3 3h10v10H3V3Zm0 6h3l1 1.5h2L10 9h3',
);
export const LightbulbGlyph = /* @__PURE__ */ glyph(
  'M5.5 11h5M6 13.5h4M8 2.2a4 4 0 0 0-2.5 7.1c.5.4.5.7.5 1.2h4c0-.5 0-.8.5-1.2A4 4 0 0 0 8 2.2Z',
);
export const InfoGlyph = /* @__PURE__ */ glyph(
  'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Zm0 4.7V11M8 5.2v.1',
);
export const LockGlyph = /* @__PURE__ */ glyph(
  'M3.5 7h9v6.5h-9V7Zm2-0V4.8a2.5 2.5 0 0 1 5 0V7M8 9.5v1.8',
);
export const MenuGlyph = /* @__PURE__ */ glyph('M2.5 4h11M2.5 8h11M2.5 12h11');
export const MessageGlyph = /* @__PURE__ */ glyph(
  'M2.5 3h11v8h-6L4 13.5V11H2.5V3Zm3 3h5m-5 2.5h3',
);
export const MicGlyph = /* @__PURE__ */ glyph(
  'M5.5 3.5a2.5 2.5 0 0 1 5 0V8a2.5 2.5 0 0 1-5 0V3.5ZM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2m-2 0h4',
);
/**
 * Used only by the LAZY `OverflowMenu`, and kept here anyway: relocating it to an
 * inline SVG in that chunk was measured at 18 gzip entry bytes, against
 * twenty-odd lines re-declaring the factory's own viewBox and stroke-width —
 * which is the hand-rolled-SVG shape #1552 D1 exists to remove. Recorded because
 * "a lazy-only glyph in an eager module" is normally worth relocating; here the
 * measurement said otherwise.
 */
export const MonitorGlyph = /* @__PURE__ */ glyph(
  'M2.5 3.5h11v8h-11zM6 14h4M8 11.5V14',
);
export const MoonGlyph = /* @__PURE__ */ glyph(
  'M13 10.5A6 6 0 0 1 5.5 3 5.5 5.5 0 1 0 13 10.5Z',
);
export const MoneyGlyph = /* @__PURE__ */ glyph(
  'M8 2v12m3-9.5H6.5a2 2 0 0 0 0 4h3a2 2 0 0 1 0 4H5',
);
/** A conversation bubble with a plus: start a new chat (not "edit"). */
export const NewChatGlyph = /* @__PURE__ */ glyph(
  'M2.5 3.5h11v8h-6L4 14v-2.5H2.5v-8ZM8 5.5v4M6 7.5h4',
);
/** A broken signal: a wifi fan crossed by a slash. The connection is down. */
export const OfflineGlyph = /* @__PURE__ */ glyph(
  'M2.5 2.5l11 11M1.8 6a9 9 0 0 1 3-1.8M14.2 6a9 9 0 0 0-4.6-2.3M4.4 9a5.5 5.5 0 0 1 1.9-1.2M11.6 9a5.5 5.5 0 0 0-2.3-1.4M8 12.2h.01',
);
export const OutboxGlyph = /* @__PURE__ */ glyph(
  'M3 3h10v10H3V3Zm0 6h3l1 1.5h2L10 9h3M8 8V2m-2 2 2-2 2 2',
);
/** A clipboard: paste from the system clipboard (room composer's Paste image). */
export const PasteGlyph = /* @__PURE__ */ glyph(
  'M10.5 3h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h1M6 2h4v2H6Z',
);
export const PauseGlyph = /* @__PURE__ */ glyph('M5.5 3.5v9m5-9v9');
/**
 * Two overlapping people — the panel footer's presence slot (#2059). Distinct
 * from `AgentGlyph`'s single figure, which names one agent rather than the
 * people sharing a workspace.
 */
export const PeopleGlyph = /* @__PURE__ */ glyph(
  'M6 8.5a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Zm0 0c-2 0-3.5 1.2-3.5 2.8V13h7v-1.7c0-1.6-1.5-2.8-3.5-2.8Zm4.4-4.2a2.2 2.2 0 0 1 0 4.2m.6.6c1.5.4 2.5 1.4 2.5 2.7V13',
);
/**
 * A handset — the Device pane's catalog tile (#1969). A phone outline rather
 * than the existing `MonitorGlyph`: the pane's targets are simulators and
 * emulators of phones, and a monitor would read as the desktop shell.
 *
 * The TILE is its only reader (`builtinWorkspacePaneGlyph`, which
 * `WorkspacePaneAvailabilityList` renders). The registry entry's
 * `icon: 'device'` draws nothing today: `SurfaceGlyph` in
 * `RegionToolbarControls` is a three-branch `if` over `chat|activity|home`
 * and returns null for everything else, so a placed Device pane's folded
 * Hide/Show row has an empty glyph slot — as do Agents and all three coding
 * panes. That is a pre-existing gap in one shared helper, not this pane's,
 * and closing it for one surface is a visual change to five.
 */
export const PhoneGlyph = /* @__PURE__ */ glyph(
  'M4.5 1.5h7v13h-7v-13Zm2.5 11h2',
);
export const PinGlyph = /* @__PURE__ */ glyph(
  'm5 2 6 6-2 1.2-.8 3.3-1.5-1.4-3.6 2.8 2.8-3.6L4.5 8.3 7.8 7.5 9 5.5 5 2Z',
);
/** A run triangle — the Flow run console pane tile. */
export const PlayGlyph = /* @__PURE__ */ glyph('M5.5 3.5v9l7-4.5-7-4.5Z');
export const MoreGlyph = /* @__PURE__ */ glyph('M3.5 8h.01M8 8h.01M12.5 8h.01');
export const PlusGlyph = /* @__PURE__ */ glyph('M8 3v10M3 8h10');
/** An arrow into a tray: bring something here, as a clone does. */
export const DownloadGlyph = /* @__PURE__ */ glyph(
  'M8 2.5v7.5m-3-3 3 3 3-3M3 11.5v1a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-1',
);
export const PlugGlyph = /* @__PURE__ */ glyph(
  'M5 2v4m6-4v4M4 6h8v1.5a4 4 0 0 1-8 0V6Zm4 5.5V14',
);
/** Two git nodes feeding a third: an open pull request. */
export const PullRequestGlyph = /* @__PURE__ */ glyph(
  'M4.5 5.5v5M3 4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M3 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M10 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M11.5 10.5V6.5a2 2 0 0 0-2-2H8M9.5 3 8 4.5 9.5 6',
);
/** A pull request whose head is still a draft: the link is dotted. */
export const PullRequestDraftGlyph = /* @__PURE__ */ glyph(
  'M4.5 5.5v5M3 4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M3 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M10 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M11.5 8.5v.01M11.5 5.5v.01',
);
/** A branch joined back into its base: a merged pull request. */
export const PullRequestMergedGlyph = /* @__PURE__ */ glyph(
  'M4.5 5.5v8M3 4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M10 10a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M4.5 5.5a4.5 4.5 0 0 0 4.5 4.5h1',
);
/** A pull request closed without merging. */
export const PullRequestClosedGlyph = /* @__PURE__ */ glyph(
  'M4.5 5.5v5M3 4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M3 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M10 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M10 3l3 3m0-3-3 3',
);
export const QuestionGlyph = /* @__PURE__ */ glyph(
  'M5.7 5.5A2.5 2.5 0 1 1 9 7.9c-.8.3-1 .8-1 1.6M8 12.5h.01',
);
export const RecordGlyph = /* @__PURE__ */ glyph(
  'M8 3a5 5 0 1 0 0 10A5 5 0 0 0 8 3Z',
);
export const RefreshGlyph = /* @__PURE__ */ glyph(
  'M13 5V2.5L11.3 4A5.5 5.5 0 0 0 3 6m0 5v2.5L4.7 12A5.5 5.5 0 0 0 13 10',
);
export const ReopenGlyph = /* @__PURE__ */ glyph(
  'M3 2.5V6h3.5M3.3 5.7A5 5 0 1 1 3 10.5',
);
export const ReturnGlyph = /* @__PURE__ */ glyph(
  'M5 4 2.5 6.5 5 9m-2.5-2.5H10a3 3 0 0 1 3 3V12',
);
export const SearchGlyph = /* @__PURE__ */ glyph(
  'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Zm3.3 7.8 3.2 3.2',
);
export const SettingsGlyph = /* @__PURE__ */ glyph(
  'M8 5.5A2.5 2.5 0 1 0 8 10a2.5 2.5 0 0 0 0-5Zm0-3 .7 1.4 1.5.4 1.3-.8 1 1-0.8 1.3.4 1.5 1.4.7v1.4l-1.4.7-.4 1.5.8 1.3-1 1-1.3-.8-1.5.4-.7 1.4H7l-.7-1.4-1.5-.4-1.3.8-1-1 .8-1.3-.4-1.5-1.4-.7V7l1.4-.7.4-1.5-.8-1.3 1-1 1.3.8 1.5-.4L7 2.5h1Z',
);
export const ShieldGlyph = /* @__PURE__ */ glyph(
  'M8 2 13 4v3.5c0 3-2 5.3-5 6.5-3-1.2-5-3.5-5-6.5V4l5-2Z',
);
export const SparkleGlyph = /* @__PURE__ */ glyph(
  'M8 1.5 9.2 5 12.5 6.5 9.2 8 8 11.5 6.8 8 3.5 6.5 6.8 5 8 1.5Zm4 8 .6 1.8 1.9.7-1.9.7-.6 1.8-.6-1.8-1.9-.7 1.9-.7.6-1.8Z',
);
export const SidebarGlyph = /* @__PURE__ */ glyph(
  'M2.5 3h11v10h-11V3Zm3.5 0v10',
);
export const SunGlyph = /* @__PURE__ */ glyph(
  'M8 3.5v-2m0 13v-2m4.5-4.5h2m-13 0h2m7.7-3.2 1.4-1.4m-9.2 9.2 1.4-1.4m6.4 0 1.4 1.4M3.4 3.4l1.4 1.4M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
);
/**
 * A speech bubble giving off sound: Talk, a spoken exchange with an agent.
 * The bubble is what tells it from `MicGlyph`, which is dictation into a
 * draft, and the waves are what tell it from `MessageGlyph`.
 */
export const TalkGlyph = /* @__PURE__ */ glyph(
  'M1.5 3h7.5v6.5H5.3L3.3 12V9.5H1.5V3ZM11.4 4.2a3.4 3.4 0 0 1 0 4.1M13.3 2.4a5.9 5.9 0 0 1 0 7.7',
);
export const TargetGlyph = /* @__PURE__ */ glyph(
  'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Zm0 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm0 1.5v1',
);
/** A terminal/shell prompt glyph — the Background tasks sheet's `tool` card icon. */
export const TerminalGlyph = /* @__PURE__ */ glyph(
  'M2.5 3.5h11v9h-11v-9Zm2 3 2.5 2-2.5 2M8 10.5h3',
);
export const ThumbDownGlyph = /* @__PURE__ */ glyph(
  'M6 3h6l1.5 5.5H10L9 13a1.5 1.5 0 0 1-2.8-.8L6 9H3V3h3Zm0 0v6',
);
export const ThumbUpGlyph = /* @__PURE__ */ glyph(
  'M6 13h6l1.5-5.5H10L9 3a1.5 1.5 0 0 0-2.8.8L6 7H3v6h3Zm0 0V7',
);
export const ToggleOffGlyph = /* @__PURE__ */ glyph(
  'M5.5 3.75h5a4.25 4.25 0 0 1 0 8.5h-5a4.25 4.25 0 0 1 0-8.5Zm0 2.8a1.45 1.45 0 1 0 0 2.9 1.45 1.45 0 0 0 0-2.9Z',
);
export const TimeGlyph = /* @__PURE__ */ glyph(
  'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM8 5v3l2 1.5',
);
export const WarningGlyph = /* @__PURE__ */ glyph(
  'M8 2 14 13H2L8 2Zm0 4v3.5m0 2h.01',
);
