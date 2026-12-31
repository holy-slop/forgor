/**
 * Each platform's bundle must not reach the other's UI toolkit or native code: this walks the imports from `App.tsx`,
 * resolving platform files as Metro does, and lists what each platform would load. Type-only imports
 * are erased from the bundle, so they don't count.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const ROOT = resolve(__dirname, '../..');
const EXTENSIONS = {
  android: ['.android.tsx', '.android.ts', '.tsx', '.ts'],
  ios: ['.tsx', '.ts'],
};
type Platform = keyof typeof EXTENSIONS;

/** The literal module paths `source` loads at run time: imports, re-exports, `require()` and `import()`. */
function importsOf(source: string, fileName = 'module.tsx'): string[] {
  const found: string[] = [];
  const add = (node: ts.Node | undefined) => {
    if (node && ts.isStringLiteralLike(node)) found.push(node.text);
  };
  const allTypes = (elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) =>
    elements.length > 0 && elements.every(e => e.isTypeOnly);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly = clause !== undefined && (clause.phaseModifier === ts.SyntaxKind.TypeKeyword
        || (!clause.name && bindings !== undefined && ts.isNamedImports(bindings) && allTypes(bindings.elements)));
      if (!typeOnly) add(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      const typeOnly = node.isTypeOnly || (clause !== undefined && ts.isNamedExports(clause) && allTypes(clause.elements));
      if (!typeOnly) add(node.moduleSpecifier);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest));
  return found;
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** The file a relative import loads on `platform`; throws rather than losing track of a branch. */
function resolveRelative(from: string, specifier: string, platform: Platform): string {
  const base = join(dirname(from), specifier);
  const candidates = [
    ...EXTENSIONS[platform].map(extension => base + extension),
    base,
    ...EXTENSIONS[platform].map(extension => join(base, 'index' + extension)),
  ];
  const file = candidates.find(isFile);
  if (!file) throw new Error(`${relative(ROOT, from)}: can't resolve '${specifier}' for ${platform}`);
  return file;
}

/** Every import `platform` makes, starting at `App.tsx` and following the relative ones. */
function reached(platform: Platform): { from: string; module: string }[] {
  const imports: { from: string; module: string }[] = [];
  const seen = new Set<string>();
  const queue = [join(ROOT, 'App.tsx')];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file) || !/\.[jt]sx?$/.test(file)) continue;
    seen.add(file);
    for (const module of importsOf(readFileSync(file, 'utf8'), file)) {
      imports.push({ from: relative(ROOT, file), module });
      if (module.startsWith('.')) queue.push(resolveRelative(file, module, platform));
    }
  }
  return imports;
}

test('the walk sees every way of loading a module, and no type-only one', () => {
  expect(importsOf(`
    import a from 'default';
    import { b, type C } from 'named';
    import 'effect';
    export { d } from 're-export';
    export * from 're-export-all';
    const e = require('required');
    const f = () => import('dynamic');
    import type { G } from 'type-import';
    import { type H } from 'type-specifiers';
    export type { I } from 'type-re-export';
    export { type J } from 'type-export-specifiers';
    type K = typeof import('type-query');
  `)).toEqual(['default', 'named', 'effect', 're-export', 're-export-all', 'required', 'dynamic']);
});

test('an import that cannot be resolved fails the walk', () => {
  expect(() => resolveRelative(join(ROOT, 'App.tsx'), './src/nowhere', 'ios')).toThrow('can\'t resolve');
});

// Each also expects its own toolkit, so a walk that stops short cannot pass with an empty list.
test('Android reaches Compose and never SwiftUI, the Swift add-on or the development client', () => {
  const modules = reached('android').map(i => i.module);
  expect(modules).toContain('@expo/ui/jetpack-compose');
  expect(modules.filter(m => /^@expo\/ui\/swift-ui|native-drag|^expo-dev-/.test(m))).toEqual([]);
});

test('iOS reaches SwiftUI and never Compose or the Kotlin module', () => {
  const modules = reached('ios').map(i => i.module);
  expect(modules).toContain('@expo/ui/swift-ui');
  expect(modules.filter(m => m.endsWith('modules/native-drag'))).not.toEqual([]);
  expect(modules.filter(m => /jetpack-compose|forgor-compose|material-symbols/.test(m))).toEqual([]);
});

test('the model and the data layer import neither UI nor platform code', () => {
  const files = ['src/model', 'src/data'].flatMap(dir => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/.test(name) && !name.includes('__tests__')).map(name => join(ROOT, dir, name)));
  const imports = files.flatMap(file => importsOf(readFileSync(file, 'utf8'), file)
    .map(module => ({ from: relative(ROOT, file), module: module.startsWith('.') ? relative(ROOT, join(dirname(file), module)) : module })));
  expect(imports.length).toBeGreaterThan(100);
  expect(imports.filter(({ module }) => /^(react|react-native|@expo|expo|modules)($|[/-])|^src\/(?!model|data)/.test(module))).toEqual([]);
});
