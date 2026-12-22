import { revealHiddenCharacters } from '@kontourai/station-shared/display-reveal';
import { type ReactNode, useMemo } from 'react';

/**
 * #3382: raw text exactly as written, except that each hidden character (a
 * bidi control, a zero-width character, a control other than LF and tab) is
 * shown as its own muted «U+XXXX» token instead of being applied. The DOM
 * text is then the value in logical order.
 */
export function RevealedText({ text }: { text: string }) {
  const segments = useMemo(() => revealHiddenCharacters(text), [text]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          isolateRightToLeft(segment.text, index)
        ) : (
          <span
            // Segments are positions in one string and never reorder.
            key={index}
            className="tool-call__hidden-char"
            title={`Hidden character: ${segment.name}. Shown here instead of being applied.`}
          >
            {segment.token}
          </span>
        ),
      )}
    </>
  );
}

/** A maximal run of right-to-left letters (Hebrew, Arabic, Syriac, Thaana,
 * N'Ko, …), with their combining marks. Nothing else: no spaces, digits,
 * punctuation or Latin. */
const RIGHT_TO_LEFT_RUN =
  /([\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]+)/u;

/**
 * #3382: each run of right-to-left letters in its own `<bdi>`, inside a
 * left-to-right block, so the run reads right to left inside itself and
 * nothing else moves. Only the letters are isolated: wrapping a whole word
 * moved its Latin part too, so `echo שלום;rm` read as "echo rm;…" and
 * `שלום/../../etc/passwd` as "etc/passwd/../../…". Unisolated, the runs
 * reorder their neighbours (`cp שלום עולם` shows its arguments swapped).
 */
export function isolateRightToLeft(text: string, key: number): ReactNode {
  const parts = text.split(RIGHT_TO_LEFT_RUN);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    // `split` with a capture puts every run at an odd index.
    index % 2 === 1 ? (
      // Parts are positions in one string and never reorder.
      <bdi key={`${key}:${index}`}>{part}</bdi>
    ) : (
      part
    ),
  );
}
