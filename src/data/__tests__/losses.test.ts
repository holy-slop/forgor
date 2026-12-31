import { lossesText, sharesText } from '../losses';

it.each([
  [[], ''],
  [['archived:1', 'start:2'], '1 archived card with any comments and assigned people, and the start dates'],
  [['archived:1', 'archived:2', 'attachment:1:1', 'attachment:3:1', 'person:3:0:alex', 'share:0:alex'],
    '2 archived cards with any comments and assigned people, 2 attachments, and the assigned people'],
])('what would be deleted (%j)', (keys, text) => {
  expect(lossesText(keys)).toBe(text);
});

it.each([
  [['archived:1'], ''],
  [['share:0:alex'], '1 person'],
  [['share:0:alex', 'share:0:sam', 'archived:1'], '2 people'],
  [['share:0:alex', 'share:6:sam@example.com', 'share:1:design', 'share:7:c1', 'share:7:c2'], '2 people, 1 group and 2 teams'],
])('who would lose it too (%j)', (keys, text) => {
  expect(sharesText(keys)).toBe(text);
});
