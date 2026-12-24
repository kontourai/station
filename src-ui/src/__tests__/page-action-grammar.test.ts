/**
 * archive#4463 (Button): the audit found the five primary
 * page-header actions using three label grammars and two sizes — "New
 * agent", "+ Install Plugin", "+ Add Job", "+ New Skill", "Add model
 * connection". The fix collapsed them onto one rule: "Verb noun", first
 * word capitalized, no `+` prefix (the button IS the add affordance, so a
 * `+` restates what the primary-filled treatment already says).
 *
 * This is a source-scan inventory, not a render test, deliberately: the five
 * actions live behind different providers/contexts (SplitPaneLayout,
 * PageFrameActions, the Customize section frame's copy table), so asserting on their
 * literal source strings is the narrowest layer that still catches a
 * regression — a `+` returning to any one of them reds this file without
 * standing up five separate view trees.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const VERB_NOUN_GRAMMAR = /^[A-Z][a-z]+(?: [a-z][a-z]*)+$/;

function extractBetween(
  content: string,
  startMarker: string,
  endMarker: string,
): string {
  const start = content.indexOf(startMarker);
  if (start === -1) {
    throw new Error(`marker not found: ${startMarker}`);
  }
  const end = content.indexOf(endMarker, start + startMarker.length);
  if (end === -1) {
    throw new Error(`marker not found after ${startMarker}: ${endMarker}`);
  }
  return content.slice(start, end);
}

/** Every label a prop can show: `prop="One"`, or each text in `prop={…}`. */
function propLabels(content: string, prop: string): string[] {
  const match = content.match(
    new RegExp(`\\b${prop}=(?:"([^"]+)"|\\{([^}]*)\\})`),
  );
  if (!match) return [];
  if (match[1]) return [match[1]];
  return [...match[2].matchAll(/'([^']+)'/g)].map(([, label]) => label);
}

function extractAddLabels(file: string): string[] {
  const labels = propLabels(readFileSync(file, 'utf8'), 'addLabel');
  if (labels.length === 0) {
    throw new Error(`no addLabel text found in ${file}`);
  }
  return labels;
}

/**
 * Reads the Providers item's addLabel out of the Customize section frame's
 * copy table (the item that hosts the model connection list).
 */
function extractProvidersAddLabel(file: string): string {
  const content = readFileSync(file, 'utf8');
  const providersEntry = extractBetween(content, '  providers: {', '},');
  const match = providersEntry.match(/addLabel: '([^']+)'/);
  if (!match) {
    throw new Error(
      `no addLabel: '...' found in the providers entry of ${file}`,
    );
  }
  return match[1];
}

/** Reads the page-header action's labels, whichever control renders it. */
function extractPageActionLabels(file: string): string[] {
  const actions = extractBetween(
    readFileSync(file, 'utf8'),
    '<PageFrameActions>',
    '</PageFrameActions>',
  );
  const labels = propLabels(actions, 'triggerText');
  if (labels.length > 0) return labels;
  const match = actions.match(/\{mobile \? '[^']+' : '([^']+)'\}/);
  if (!match) {
    throw new Error(`no page-header action label found in ${file}`);
  }
  return [match[1]];
}

/** Reads the label text off ScheduleView's page-header primary `<Button>`. */
function extractScheduleAddLabel(file: string): string {
  const content = readFileSync(file, 'utf8');
  const actionsBlock = extractBetween(
    content,
    '<PageFrameActions>',
    '</PageFrameActions>',
  );
  // The JSX tag's closing `>` must be matched precisely: a naive `[\s\S]*?>`
  // stops at the FIRST `>` in the block, which is the one inside
  // `onClick={ => setShowAddForm(true)}` — an arrow function, not the tag
  // close. Requiring the `>` to sit alone on its own (whitespace-only) line,
  // as this file's formatting always renders it, disambiguates the two.
  const match = actionsBlock.match(
    /<Button\b[\s\S]*?\n\s*variant="primary"[\s\S]*?\n\s*>\s*\n\s*([^<{\n]+?)\s*\n\s*<\/Button>/,
  );
  if (!match) {
    throw new Error(`no primary <Button> label found in ${file}`);
  }
  return match[1].trim();
}

describe('primary page-action label grammar (station#4463 slice 5)', () => {
  test('Agents: "New agent"', () => {
    expect(
      extractPageActionLabels(
        'src-ui/src/views/agent-editor/AgentsListPage.tsx',
      ),
    ).toEqual(['New agent']);
  });

  test('Plugins: "Install plugin" or "Ask to add"', () => {
    expect(
      extractAddLabels('src-ui/src/views/PluginManagementView.tsx'),
    ).toEqual(['Install plugin', 'Ask to add']);
  });

  test('Automations: "New automation"', () => {
    expect(extractScheduleAddLabel('src-ui/src/views/ScheduleView.tsx')).toBe(
      'New automation',
    );
  });

  test('Skills: "New skill"', () => {
    expect(extractPageActionLabels('src-ui/src/views/SkillsView.tsx')).toEqual([
      'New skill',
    ]);
  });

  test('Providers: "Add provider"', () => {
    expect(
      extractProvidersAddLabel('src-ui/src/views/CustomizeSectionFrame.tsx'),
    ).toBe('Add provider');
  });

  test('all of them read as "Verb noun" (capitalized first word, lowercase rest)', () => {
    const labels = [
      ...extractPageActionLabels(
        'src-ui/src/views/agent-editor/AgentsListPage.tsx',
      ),
      ...extractAddLabels('src-ui/src/views/PluginManagementView.tsx'),
      extractScheduleAddLabel('src-ui/src/views/ScheduleView.tsx'),
      ...extractPageActionLabels('src-ui/src/views/SkillsView.tsx'),
      extractProvidersAddLabel('src-ui/src/views/CustomizeSectionFrame.tsx'),
    ];
    for (const label of labels) {
      expect(label).toMatch(VERB_NOUN_GRAMMAR);
    }
  });
});
