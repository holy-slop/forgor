import { applyLink, currentLink, isToolbarCommand, runCommand } from '../commands';
import { headlessEditor } from './headless';

function editorWith(markdown: string) {
  const editor = headlessEditor(markdown);
  editor.commands.selectAll();
  return editor;
}

it.each([
  ['bold', '**hello**'],
  ['italic', '*hello*'],
  ['strike', '~~hello~~'],
  ['code', '`hello`'],
  ['bulletList', '- hello'],
  ['orderedList', '1. hello'],
  ['taskList', '- [ ] hello'],
  ['blockquote', '> hello'],
])('%s formats the selection', (command, markdown) => {
  const editor = editorWith('hello');
  // The chain starts with focus() (keeps the keyboard up in the WebView), which a headless editor
  // cannot do, so only the result is checked here, not the return value.
  runCommand(editor, command);
  expect(editor.getMarkdown()).toBe(markdown);
});

it('cycles headings: paragraph, H2, H3, paragraph', () => {
  const editor = editorWith('hello');
  const outputs = [1, 2, 3].map(() => {
    runCommand(editor, 'heading');
    return editor.getMarkdown();
  });
  expect(outputs).toEqual(['## hello', '### hello', 'hello']);
  const h1 = editorWith('# web heading');
  runCommand(h1, 'heading');
  expect(h1.getMarkdown()).toBe('web heading');
});

it('ignores unknown commands from the native side', () => {
  const editor = editorWith('hello');
  expect(isToolbarCommand('deleteEverything')).toBe(false);
  expect(runCommand(editor, 'deleteEverything')).toBe(false);
  expect(runCommand(editor, 42)).toBe(false);
  expect(editor.getMarkdown()).toBe('hello');
});

describe('links', () => {
  it('links the selection, edits and removes the link', () => {
    const editor = editorWith('docs');
    applyLink(editor, 'https://example.com/a', currentLink(editor));
    expect(editor.getMarkdown()).toBe('[docs](https://example.com/a)');
    expect(currentLink(editor)).toBe('https://example.com/a');
    applyLink(editor, 'https://example.com/b', currentLink(editor));
    expect(editor.getMarkdown()).toBe('[docs](https://example.com/b)');
    applyLink(editor, '', currentLink(editor));
    expect(editor.getMarkdown()).toBe('docs');
  });

  it('does nothing when the prompt was cancelled', () => {
    const editor = editorWith('docs');
    expect(applyLink(editor, null, '')).toBe(false);
    expect(editor.getMarkdown()).toBe('docs');
  });

  it('inserts the URL as linked text at an empty selection', () => {
    const editor = headlessEditor('see ');
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    applyLink(editor, 'https://example.com', currentLink(editor));
    expect(editor.getMarkdown()).toBe('see https://example.com');
  });
});
