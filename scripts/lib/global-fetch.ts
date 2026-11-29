// Finds references to the platform's global `fetch` in TypeScript files
// (sandbox-rules.md "Server outbound requests"; task 12). The TypeScript
// type checker resolves each identifier named `fetch`, so only a reference
// that resolves to the global declaration counts: `fetch(url)`,
// `globalThis.fetch`, `self.fetch`, `const f = fetch`, `{ fetch }`. A
// method called `fetch` (`env.ASSETS.fetch`, `deps.fetch`) or a local
// binding named `fetch` does not.

import ts from "typescript";

export interface GlobalFetchUse {
  /** Absolute path. */
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
  /** The source line, trimmed. */
  readonly text: string;
}

/** A declaration in the global scope: a top-level statement of a script (non-module) file, or inside `declare global`. */
function inGlobalScope(declaration: ts.Declaration): boolean {
  let node: ts.Node = declaration;
  // `declare var fetch: ...` sits in a VariableDeclarationList inside a VariableStatement.
  while (ts.isVariableDeclaration(node) || ts.isVariableDeclarationList(node) || ts.isVariableStatement(node)) node = node.parent;
  if (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration)) {
    const container = ts.isFunctionDeclaration(declaration) ? declaration.parent : node;
    if (ts.isSourceFile(container)) return !ts.isExternalModule(container);
    if (ts.isModuleBlock(container)) {
      const module = container.parent;
      return (module.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
    }
  }
  return false;
}

function isGlobalFetch(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): boolean {
  if (symbol === undefined) return false;
  const target = (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
  return (target.declarations ?? []).some((declaration) => inGlobalScope(declaration));
}

/** Names of the global object. `globalThis` has no declaration; `self` and `window` are global variables where a lib declares them. */
const GLOBAL_OBJECT_NAMES = new Set(["globalThis", "self", "window"]);

/** Whether `expression` is the global object itself (not a local binding of the same name). */
function isGlobalObject(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  if (!ts.isIdentifier(expression) || !GLOBAL_OBJECT_NAMES.has(expression.text)) return false;
  const symbol = checker.getSymbolAtLocation(expression);
  if (symbol === undefined) return false;
  const declarations = symbol.declarations ?? [];
  return declarations.length === 0 || declarations.every((declaration) => inGlobalScope(declaration));
}

/** `globalThis.fetch`, `self.fetch`, `globalThis["fetch"]`: the identifier or string naming `fetch` on the global object. */
function isFetchOnGlobalObject(node: ts.Node, checker: ts.TypeChecker): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return isGlobalObject(parent.expression, checker);
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return isGlobalObject(parent.expression, checker);
  return false;
}

/** Every reference to the global `fetch` in `files` (which must be part of `program`). */
export function findGlobalFetchUses(program: ts.Program, files: readonly string[]): GlobalFetchUse[] {
  const checker = program.getTypeChecker();
  const uses: GlobalFetchUse[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (source === undefined) throw new Error(`${file} is not part of the program`);
    const visit = (node: ts.Node): void => {
      const named = (ts.isIdentifier(node) && node.text === "fetch") || (ts.isStringLiteralLike(node) && node.text === "fetch" && ts.isElementAccessExpression(node.parent));
      if (named) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        if (isGlobalFetch(symbol, checker) || isFetchOnGlobalObject(node, checker)) {
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          const lineText = source.text.split("\n")[line] ?? "";
          uses.push({ file, line: line + 1, column: character + 1, text: lineText.trim() });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return uses;
}

/** The program a tsconfig.json describes, optionally with extra in-memory files (for tests). */
export function programFor(tsconfigPath: string, extraFiles: ReadonlyMap<string, string> = new Map()): ts.Program {
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    },
  });
  if (parsed === undefined) throw new Error(`cannot read ${tsconfigPath}`);
  const host = ts.createCompilerHost(parsed.options);
  const getSourceFile = host.getSourceFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const readFile = host.readFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const text = extraFiles.get(fileName);
    return text === undefined ? getSourceFile(fileName, languageVersion, onError, shouldCreate) : ts.createSourceFile(fileName, text, languageVersion, true);
  };
  host.fileExists = (fileName) => extraFiles.has(fileName) || fileExists(fileName);
  host.readFile = (fileName) => extraFiles.get(fileName) ?? readFile(fileName);
  return ts.createProgram([...parsed.fileNames, ...extraFiles.keys()], parsed.options, host);
}
