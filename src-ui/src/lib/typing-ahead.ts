/**
 * What is typed between Start and the new chat's message box.
 *
 * For about half a second neither box is there: the one the message was
 * written in is gone, the chat's is still to come. A field nobody sees holds
 * the focus meanwhile, so no key is lost, a phone's keyboard stays open and an
 * input method can go on. What it collects belongs to the chat that was
 * started, or goes back behind the message if none was.
 */
let field: HTMLTextAreaElement | undefined;
let deliver: ((text: string) => void) | undefined;
let limit: ReturnType<typeof setTimeout> | undefined;

/** A started chat whose box never takes the focus gets the text after this. */
const LONGEST_WAIT_MS = 5_000;

function finish(): string {
  clearTimeout(limit);
  // The space bar on the way from one message to the next is not a word.
  const text = field?.value.trimStart() ?? '';
  field?.remove();
  field = undefined;
  deliver = undefined;
  return text;
}

function handOver() {
  const give = deliver;
  const text = finish();
  if (text) give?.(text);
}

/** Start was pressed by somebody writing: holds the focus from here on. */
export function holdTyping() {
  finish();
  field = document.createElement('textarea');
  // The new chat's box may take the focus from here (`useWorkingChatFocus`).
  field.dataset.workingChatOrigin = '';
  field.setAttribute('aria-label', 'Next message');
  // The size no phone zooms the page for.
  field.style.cssText =
    'position:fixed;inset-block-end:0;inset-inline-start:0;inline-size:1px;block-size:1px;padding:0;border:0;opacity:0;font-size:var(--st-field-floor);pointer-events:none';
  field.addEventListener('keydown', (event) => {
    // The Enter of Start, pressed twice or held, is not a line of its own.
    if (event.key === 'Enter' && !field?.value) event.preventDefault();
  });
  // The focus went on, to the chat's box or where the person put it. Another
  // window taking it is no such move; it comes back here.
  field.addEventListener('blur', () => {
    if (deliver && document.hasFocus()) handOver();
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
}

/** The chat was started: what is typed goes into its box. */
export function giveTypingTo(chat: (text: string) => void) {
  if (!field) return;
  deliver = chat;
  if (document.activeElement !== field) handOver();
  else limit = setTimeout(handOver, LONGEST_WAIT_MS);
}

/**
 * No chat was started. Returns what was typed, for the box that still holds
 * the message, and whether that box should have the focus again.
 */
export function takeTypingBack(): { text: string; focus: boolean } | undefined {
  if (!field || deliver) return undefined;
  const focus = document.activeElement === field;
  return { text: finish(), focus };
}
