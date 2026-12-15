/**
 * R1 spike: Deck-style card descriptions used by the editor prototype and the round-trip script.
 *
 * They mix what the Nextcloud web UI writes (Nextcloud Text: `-` bullets, `[ ]` tasks, `__underline__`,
 * two-space hard breaks, pipe tables) with what other clients and people type by hand (`*`/`+` bullets,
 * `_emphasis_`, plain text with single newlines, bare URLs).
 */
export interface MarkdownSample {
  id: string;
  title: string;
  markdown: string;
}

export const SAMPLES: MarkdownSample[] = [
  {
    id: 'release',
    title: 'Release 2.4 checklist',
    markdown: [
      '## Goal',
      '',
      'Ship **2.4** to the stores before the *holiday freeze*. ~~Was 2.3.1~~ Scope grew.',
      '',
      '### Tasks',
      '',
      '- [x] Bump version in `app.json`',
      '- [ ] Write release notes',
      '  - [x] English',
      '  - [ ] German',
      '- [ ] Submit for review',
      '',
      '> Reviews take 1–2 days in December.',
      '> Plan for the worst case.',
      '',
      'Tracking: [milestone 2.4](https://example.com/org/app/milestone/24) and https://example.com/status',
      '',
    ].join('\n'),
  },
  {
    id: 'bug',
    title: 'Crash when opening an empty board',
    markdown: [
      '# Steps to reproduce',
      '',
      '1. Create a board with no columns',
      '2. Open it on iOS',
      '3. Pull to refresh',
      '',
      '**Expected:** an empty state  ',
      '**Actual:** the app crashes',
      '',
      '```ts',
      'const first = board.stacks[0].cards; // TypeError',
      '```',
      '',
      '| Device | iOS | Result |',
      '| --- | --- | --- |',
      '| iPhone 15 | 26.1 | crash |',
      '| iPad Air | 26.0 | ok |',
      '',
      'Logs are in `~/Library/Logs/forgor_debug.log`.',
      '',
    ].join('\n'),
  },
  {
    id: 'meeting',
    title: 'Planning meeting notes',
    markdown: [
      'Meeting notes',
      '=============',
      '',
      '* Attendees: Ana, Ben, _Chris_',
      '* Topics',
      '    * Budget for Q1',
      '        + travel',
      '        + hardware',
      '    * Hiring',
      '',
      '__Decision:__ we keep the weekly sync.',
      '',
      '* [ ] Ana sends the agenda',
      '* [x] Ben books the room',
      '',
      '***',
      '',
      'Price is 5\\*3 = 15 \\# not a heading; snake_case_name stays.',
      'Contact <ben@example.com> or <https://example.com/wiki/Planning_2027>.',
      '',
    ].join('\n'),
  },
  {
    id: 'plain',
    title: 'Groceries (typed on a phone)',
    markdown: [
      'Milk',
      'Eggs (12)',
      'Bread - the dark one',
      '',
      '2026. was a good year for tomatoes 🍅',
      'Remember: 50% off on Fridays!',
      '',
      '',
      'Ask about <the> order #42',
    ].join('\n'),
  },
];
