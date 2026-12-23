import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import ts from 'typescript';

/**
 * A narrow same-file guard, not the whole List row rule: a Button with a sibling action in the
 * same JSX stack must carry an explicit borderless or plain style (or another explicit
 * non-automatic one), its own or the stack's. SwiftUI fires every
 * automatic-style Button in a List row on a tap anywhere in the row. Rows built from several
 * components, or across files, are outside its reach: audit those rendered rows and check each
 * tap on the iPhone, as docs/expo-ui.md "SwiftUI List rows" says.
 */

const SRC = join(__dirname, '..');
const ROW_STACKS = /^(HStack|VStack|ZStack|Group)$/;
const BOUNDARIES = /^(List|List\.ForEach|Form|Section|ScrollView|Menu|SwipeActions|SwipeActions\.Actions|Toolbar|Toolbar\.Content|ToolbarItem|Alert|Alert\.Actions|ConfirmationDialog\.Actions|ContextMenu|BottomSheet|Button)$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
    return path.endsWith('.tsx') ? [path] : [];
  });
}

type Jsx = ts.JsxElement | ts.JsxSelfClosingElement;
const isJsx = (n: ts.Node): n is Jsx => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n);
const tag = (n: Jsx) => (ts.isJsxElement(n) ? n.openingElement.tagName : n.tagName).getText();
function ownStyle(n: Jsx): string | undefined {
  const attributes = ts.isJsxElement(n) ? n.openingElement.attributes : n.attributes;
  const modifiers = attributes.properties.find((p) => p.name?.getText() === 'modifiers')?.getText() ?? '';
  const literal = /buttonStyle\('(\w+)'\)/.exec(modifiers)?.[1];
  return literal ?? (/buttonStyle\(/.test(modifiers) ? 'computed' : undefined);
}
function effectiveStyle(button: Jsx): string | undefined {
  for (let n: ts.Node | undefined = button; n; n = n.parent) {
    const style = isJsx(n) ? ownStyle(n) : undefined;
    if (style) return style;
  }
}

/** Buttons that share a row stack with another Button but have no explicit style. */
function unsafeButtons(): string[] {
  const found = new Set<string>();
  for (const file of files(SRC)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const where = (n: ts.Node) => `${relative(SRC, file)}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    const visit = (node: ts.Node) => {
      if (isJsx(node) && ROW_STACKS.test(tag(node))) {
        const buttons: Jsx[] = [];
        const collect = (n: ts.Node) => {
          if (isJsx(n) && tag(n) === 'Button') return void buttons.push(n);
          if (isJsx(n) && BOUNDARIES.test(tag(n))) return;
          ts.forEachChild(n, collect);
        };
        ts.forEachChild(node, collect);
        if (buttons.length > 1) {
          for (const b of buttons) {
            const style = effectiveStyle(b);
            if (!style || style === 'automatic') found.add(`${where(b)} (row at ${where(node)})`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...found].sort();
}

test('same-file guard: a Button with a sibling action in its JSX stack has an explicit non-automatic style', () => {
  expect(unsafeButtons()).toEqual([]);
});
