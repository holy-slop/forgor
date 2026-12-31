import { AddKeyboard } from '../../../../modules/forgor-compose/__mocks__';
import type { AddEvent } from '../../../../modules/forgor-compose';
import { AddLines } from '../addLines';

/** The app's side of the add field, against a field that runs ahead of it. */

function setup() {
  const added: string[] = [];
  const seen = { text: '', focused: false };
  const lines = new AddLines(() => ({
    text: text => { seen.text = text; }, add: line => { added.push(line); seen.text = ''; }, focus: focused => { seen.focused = focused; },
  }));
  const typed: { value: AddEvent[] | null } = { value: null };
  const field = new AddKeyboard();
  const props = { placeholder: '', heard: 0, typed, onAdd: (event: AddEvent) => { lines.hear(event); props.heard = lines.returned; } };
  field.props = props;
  return {
    added, seen, field, lines,
    collect: () => { lines.collect(typed.value); props.heard = lines.returned; },
    use: () => field.use(...lines.use()),
  };
}

test('each Return adds a line, in order', () => {
  const { field, added, seen } = setup();
  field.type('sub a\nsub b\nsu');
  expect([added, seen.text, field.text]).toEqual([['sub a', 'sub b'], 'su', 'su']);
});

test('lines read before Done count once, when their events come after all', () => {
  const { field, added, collect, seen } = setup();
  field.type('one\n');
  field.isStalled = true;
  field.type('two\nthree\nfo');
  collect();
  // Without Return it is only told: Done adds it by itself.
  expect(added).toEqual(['one', 'two', 'three']);
  collect();
  field.deliver();
  expect(added).toEqual(['one', 'two', 'three']);
  expect(seen.text).toBe('fo');
  field.type('ur\n');
  collect();
  expect(added.at(-1)).toBe('four');
});

test('the focus is heard, though the lines after it were read before', () => {
  const { field, seen, collect } = setup();
  field.isStalled = true;
  field.focus(true);
  field.type('one\n');
  collect();
  field.deliver();
  expect(seen.focused).toBe(true);
});

test('only an empty field reports an empty line', () => {
  const { field, added } = setup();
  field.type('\n');
  expect(added).toEqual(['']);
});

describe('a suggestion', () => {
  test('takes what was typed, and letters typed since stay', () => {
    const { field, added, seen, use } = setup();
    field.type('wor');
    field.isLate = true;
    void use();
    field.type('ne');
    expect(seen.text).toBe('ne');
    field.carryOut();
    expect(field.text).toBe('ne');
    field.type('w\n');
    expect([added, seen.text]).toEqual([['new'], '']);
  });

  test('chosen when a letter was still on its way', () => {
    const { field, seen, use } = setup();
    field.type('wo');
    field.isStalled = true;
    field.type('x');
    void use();
    field.deliver();
    expect([seen.text, field.text]).toEqual(['x', 'x']);
  });

  test('chosen at the same moment as Return is not an empty line, and spares the next', () => {
    const { field, added, use } = setup();
    field.type('wor');
    field.isStalled = true;
    field.type('\nwor');
    void use();
    field.deliver();
    expect([added, field.text]).toEqual([[], 'wor']);
    field.type('\n');
    expect(added).toEqual(['wor']);
  });

  test('two in a row', () => {
    const { field, added, use } = setup();
    field.isLate = true;
    field.type('a');
    void use();
    field.type('b');
    void use();
    field.type('c\n');
    field.carryOut();
    expect([added, field.text]).toEqual([['c'], '']);
  });
});
