import { describe, expect, test } from 'vitest';
import { reasoningHeadline } from '../reasoning-headline';

describe('reasoningHeadline', () => {
  test('uses a bold or markdown heading when the step opens with one', () => {
    expect(
      reasoningHeadline(
        '**Inspecting adapter titles**\n\nI need to look at the adapter.',
      ),
    ).toBe('Inspecting adapter titles');
    expect(reasoningHeadline('## Planning the fix\nFirst, …')).toBe(
      'Planning the fix',
    );
  });

  test('otherwise uses the first sentence of the opening paragraph', () => {
    expect(
      reasoningHeadline(
        'The user wants `callLabel` changed. I should read tool-call-labels.ts first.\n\nThen tests.',
      ),
    ).toBe('The user wants callLabel changed.');
    expect(
      reasoningHeadline(
        'Checking whether app.tsx imports the hook\nbefore editing it\n\nNext.',
      ),
    ).toBe('Checking whether app.tsx imports the hook before editing it');
  });

  test('strips links and emphasis, keeps the words', () => {
    expect(
      reasoningHeadline('Read [the guide](https://x.y/z) and *then* decide.'),
    ).toBe('Read the guide and then decide.');
  });

  test('shows untrusted text in its displayed form, cut to one line', () => {
    // Built, not typed: a literal override character in source is itself
    // the hazard this test is about.
    const [rlo, pdf] = [0x202e, 0x202c].map((code) =>
      String.fromCodePoint(code),
    );
    expect(reasoningHeadline(`${rlo}evil${pdf} text here.`)).toBe(
      'evil text here.',
    );
    const long = reasoningHeadline('word '.repeat(60));
    expect(long?.endsWith('…')).toBe(true);
    expect([...(long ?? '')].length).toBe(120);
  });

  test('says nothing for an empty step', () => {
    expect(reasoningHeadline('')).toBeUndefined();
    expect(reasoningHeadline('  \n \n')).toBeUndefined();
    expect(reasoningHeadline('****')).toBeUndefined();
  });
});
