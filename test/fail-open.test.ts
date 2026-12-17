import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  esModuleInterop: true,
};

interface Site {
  file: string;
  line: number;
  kind: 'spawn' | 'fork';
}

interface Audit {
  violations: string[];
  sites: Site[];
}

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(full));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function isBlockLike(node: ts.Node): boolean {
  return ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node)
    || ts.isCaseClause(node) || ts.isDefaultClause(node);
}

function unwrap(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (ts.isParenthesizedExpression(cur) || ts.isNonNullExpression(cur)
    || ts.isAsExpression(cur) || ts.isTypeAssertionExpression(cur) || ts.isSatisfiesExpression(cur)) {
    cur = cur.expression;
  }
  return cur;
}

function isErrorListenerCall(node: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  const name = node.expression.name.text;
  if (name !== 'on' && name !== 'once') return false;
  const first = node.arguments[0];
  return first !== undefined && ts.isStringLiteral(first) && first.text === 'error';
}

function hasChainedErrorListener(call: ts.CallExpression): boolean {
  let cur: ts.Node = call;
  while (true) {
    let parent: ts.Node | undefined = cur.parent;
    while (parent && (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)
      || ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent) || ts.isSatisfiesExpression(parent))) {
      cur = parent;
      parent = cur.parent;
    }
    if (parent && ts.isPropertyAccessExpression(parent) && parent.expression === cur
      && ts.isCallExpression(parent.parent)) {
      if (isErrorListenerCall(parent.parent)) return true;
      cur = parent.parent;
      continue;
    }
    return false;
  }
}

function enclosingFunction(node: ts.Node): ts.Node {
  let cur: ts.Node | undefined = node;
  while (cur) {
    if (ts.isFunctionLike(cur) || ts.isSourceFile(cur)) return cur;
    cur = cur.parent;
  }
  return node.getSourceFile();
}

/** Innermost block first, up through `fn` (a function's body block, or the source file). */
function blockChain(node: ts.Node, fn: ts.Node): ts.Node[] {
  const blocks: ts.Node[] = [];
  let cur: ts.Node | undefined = node;
  while (cur) {
    if (isBlockLike(cur)) blocks.push(cur);
    if (cur === fn) break;
    if (cur !== node && ts.isFunctionLike(cur)) break;
    cur = cur.parent;
  }
  return blocks;
}

function isSameOrOuterBlock(spawnNode: ts.Node, listenerNode: ts.Node, fn: ts.Node): boolean {
  const listenerBlock = blockChain(listenerNode, fn)[0];
  return listenerBlock !== undefined && blockChain(spawnNode, fn).includes(listenerBlock);
}

function statementIn(node: ts.Node, block: ts.Node): ts.Statement | undefined {
  let cur: ts.Node = node;
  while (cur.parent && cur.parent !== block) cur = cur.parent;
  return cur.parent === block && ts.isStatement(cur) ? cur : undefined;
}

function isSuspend(node: ts.Node): boolean {
  return ts.isAwaitExpression(node) || ts.isYieldExpression(node)
    || (ts.isForOfStatement(node) && node.awaitModifier !== undefined);
}

function hasSuspendBetween(container: ts.Node, start: number, end: number): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (node !== container && ts.isFunctionLike(node)) return;
    if (node !== container && isSuspend(node)) {
      const pos = node.getStart(node.getSourceFile(), false);
      if (pos >= start && pos < end) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(container);
  return found;
}

function assignedSymbol(checker: ts.TypeChecker, call: ts.CallExpression): ts.Symbol | undefined {
  let cur: ts.Node = call;
  while (cur.parent) {
    const p = cur.parent;
    if (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p) || ts.isAsExpression(p)
      || ts.isTypeAssertionExpression(p) || ts.isSatisfiesExpression(p)) {
      cur = p;
      continue;
    }
    if (ts.isBinaryExpression(p) && p.right === cur && (
      p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      || p.operatorToken.kind === ts.SyntaxKind.BarBarToken
      || p.operatorToken.kind === ts.SyntaxKind.CommaToken
    )) {
      cur = p;
      continue;
    }
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && p.right === cur && ts.isIdentifier(p.left)) {
      return checker.getSymbolAtLocation(p.left);
    }
    if (ts.isVariableDeclaration(p) && p.initializer === cur && ts.isIdentifier(p.name)) {
      return checker.getSymbolAtLocation(p.name);
    }
    return undefined;
  }
  return undefined;
}

function childProcessApi(checker: ts.TypeChecker, expr: ts.Expression): 'spawn' | 'fork' | null {
  const target = ts.isPropertyAccessExpression(expr) ? expr.name
    : ts.isIdentifier(expr) ? expr
    : undefined;
  if (!target) return null;
  const sym = checker.getSymbolAtLocation(target);
  if (!sym) return null;
  const resolved = (sym.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(sym) : sym;
  const name = resolved.getName();
  if (name !== 'spawn' && name !== 'fork') return null;
  const fromCp = (resolved.declarations ?? []).some((d) =>
    d.getSourceFile().fileName.replaceAll('\\', '/').endsWith('/child_process.d.ts'));
  return fromCp ? name : null;
}

function listenerCalls(checker: ts.TypeChecker, sf: ts.SourceFile, binding: ts.Symbol): ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isErrorListenerCall(node) && ts.isPropertyAccessExpression(node.expression)) {
      const target = unwrap(node.expression.expression);
      if (ts.isIdentifier(target) && checker.getSymbolAtLocation(target) === binding) found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** `new Promise(executor)` runs executor before returning, so a listener inside it
 *  is still synchronous when nothing awaits between the spawn and the `new`. */
function promiseExecutor(checker: ts.TypeChecker, fn: ts.Node): ts.NewExpression | undefined {
  if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn)) return undefined;
  const parent = fn.parent;
  if (!ts.isNewExpression(parent) || parent.arguments?.[0] !== fn) return undefined;
  if (!ts.isIdentifier(parent.expression) || parent.expression.text !== 'Promise') return undefined;
  const sym = checker.getSymbolAtLocation(parent.expression);
  const local = (sym?.declarations ?? []).some((d) => !d.getSourceFile().isDeclarationFile);
  return local ? undefined : parent;
}

function orderedInBlock(spawnCall: ts.CallExpression, later: ts.Node, fn: ts.Node): boolean {
  if (!isSameOrOuterBlock(spawnCall, later, fn)) return false;
  const block = blockChain(later, fn)[0];
  if (!block) return false;
  const spawnStmt = statementIn(spawnCall, block);
  const laterStmt = statementIn(later, block);
  if (!spawnStmt || !laterStmt) return false;
  if (laterStmt.getStart(later.getSourceFile()) < spawnStmt.getStart(spawnCall.getSourceFile())) return false;
  if (laterStmt === spawnStmt && later.getStart(later.getSourceFile()) < spawnCall.getEnd()) return false;
  return true;
}

function isGuarded(checker: ts.TypeChecker, spawnCall: ts.CallExpression): boolean {
  if (hasChainedErrorListener(spawnCall)) return true;
  const binding = assignedSymbol(checker, spawnCall);
  if (!binding) return false;
  const spawnFn = enclosingFunction(spawnCall);
  for (const listener of listenerCalls(checker, spawnCall.getSourceFile(), binding)) {
    if (listener.getStart(listener.getSourceFile()) <= spawnCall.getEnd()) continue;
    const listenerFn = enclosingFunction(listener);
    if (listenerFn === spawnFn) {
      if (!orderedInBlock(spawnCall, listener, spawnFn)) continue;
      if (!hasSuspendBetween(spawnFn, spawnCall.getEnd(), listener.getStart(listener.getSourceFile()))) return true;
      continue;
    }
    const created = promiseExecutor(checker, listenerFn);
    if (!created || enclosingFunction(created) !== spawnFn) continue;
    if (!orderedInBlock(spawnCall, created, spawnFn)) continue;
    if (hasSuspendBetween(spawnFn, spawnCall.getEnd(), created.getStart(created.getSourceFile()))) continue;
    if (!hasSuspendBetween(listenerFn, listenerFn.getStart(listenerFn.getSourceFile()), listener.getStart(listener.getSourceFile()))) {
      return true;
    }
  }
  return false;
}

function auditProgram(program: ts.Program, files: string[]): Audit {
  const checker = program.getTypeChecker();
  const wanted = new Set(files.map((f) => path.resolve(f)));
  const violations: string[] = [];
  const sites: Site[] = [];
  for (const sf of program.getSourceFiles()) {
    if (!wanted.has(path.resolve(sf.fileName))) continue;
    const rel = path.relative(ROOT, sf.fileName);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const kind = childProcessApi(checker, node.expression);
        if (kind) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          sites.push({ file: rel, line: line + 1, kind });
          if (!isGuarded(checker, node)) {
            violations.push(
              `${rel}:${line + 1} child_process.${kind}() has no synchronous 'error' listener on the same binding in the same block before any await/yield — attach .on('error', ...) or .once('error', ...) before the next await or yield`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { violations, sites };
}

function programWith(files: Map<string, string | undefined>): ts.Program {
  const host = ts.createCompilerHost(OPTIONS, true);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (f) => files.has(path.resolve(f)) || fileExists(f);
  host.readFile = (f) => {
    if (files.has(path.resolve(f))) return files.get(path.resolve(f));
    return readFile(f);
  };
  host.getSourceFile = (f, lang, onError, create) => {
    const text = files.get(path.resolve(f));
    if (text !== undefined) return ts.createSourceFile(f, text, lang, true, ts.ScriptKind.TS);
    return getSourceFile(f, lang, onError, create);
  };
  return ts.createProgram([...files.keys()], OPTIONS, host);
}

function auditSrc(): Audit {
  const files = walkTs(path.join(ROOT, 'src'));
  const host = ts.createCompilerHost(OPTIONS, true);
  return auditProgram(ts.createProgram(files, OPTIONS, host), files);
}

function auditSnippet(source: string): Audit {
  const file = path.resolve(ROOT, 'test/fail-open-snippet.ts');
  return auditProgram(programWith(new Map([[file, source]])), [file]);
}

const MSG = "before any await/yield";

describe('fail-open spawn/fork invariant', () => {
  it('every child_process spawn/fork in src/ attaches an error listener synchronously, in block, before any await/yield', () => {
    const { violations, sites } = auditSrc();
    expect(violations).toEqual([]);
    const found = sites
      .slice()
      .sort((a, b) => a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1)
      .map((s) => `${s.file}:${s.line} ${s.kind}`);
    expect(found).toEqual([
      'src/cli/index.ts:67 spawn',
      'src/cli/index.ts:119 spawn',
      'src/responders/claudeCli.ts:230 spawn',
      'src/responders/claudeCli.ts:250 spawn',
      'src/responders/codexCli.ts:105 spawn',
    ]);
  });

  it('catches unguarded detached spawns (regression for commit 2074ff7 / #80)', () => {
    const { violations } = auditSnippet(`
      import { spawn } from 'node:child_process';
      function spawnDaemon() {
        const child = spawn(process.execPath, ['daemon.js'], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      function openBrowser() {
        spawn('xdg-open', ['http://127.0.0.1:2020'], { detached: true, stdio: 'ignore' }).unref();
      }
    `);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain(MSG);
    expect(violations[1]).toContain(MSG);
  });

  it('rejects an await or yield between spawn and the listener, and accepts the listener with no suspend in between', () => {
    const waiting = auditSnippet(`
      import { spawn } from 'node:child_process';
      async function f() {
        const child = spawn('agent');
        await Promise.resolve();
        child.on('error', () => {});
      }
      function* g() {
        const child = spawn('agent');
        yield 1;
        child.on('error', () => {});
      }
    `);
    expect(waiting.violations).toHaveLength(2);
    expect(waiting.violations.every((v) => v.includes(MSG))).toBe(true);
    const ready = auditSnippet(`
      import { spawn } from 'node:child_process';
      async function f() {
        await Promise.resolve();
        const child = spawn('agent');
        child.on('error', () => {});
      }
    `);
    expect(ready.violations).toEqual([]);
    expect(ready.sites).toHaveLength(1);
  });

  it('rejects a listener that runs before spawn or attaches to a shadowed binding', () => {
    const early = auditSnippet(`
      import { spawn } from 'node:child_process';
      function f() {
        let child: { on: (...args: unknown[]) => void };
        child = undefined as unknown as typeof child;
        child.on('error', () => {});
        child = spawn('agent');
      }
    `);
    expect(early.violations).toHaveLength(1);
    const shadowed = auditSnippet(`
      import { spawn } from 'node:child_process';
      function f() {
        const child = spawn('agent');
        {
          const child = { on: (_e: string, _h: () => void) => {} };
          child.on('error', () => {});
        }
      }
    `);
    expect(shadowed.violations).toHaveLength(1);
    expect(shadowed.sites).toHaveLength(1);
  });

  it('resolves an aliased child_process import, not only a callee named spawn', () => {
    const bare = auditSnippet(`
      import { spawn as launch } from 'node:child_process';
      function f() { launch('agent'); }
    `);
    expect(bare.sites).toHaveLength(1);
    expect(bare.violations).toHaveLength(1);
    const guarded = auditSnippet(`
      import { spawn as launch } from 'node:child_process';
      function f() {
        const child = launch('agent');
        child.once('error', () => {});
      }
    `);
    expect(guarded.violations).toEqual([]);
    expect(guarded.sites).toHaveLength(1);
    const local = auditSnippet(`
      function spawn(cmd: string) { return cmd; }
      spawn('agent');
    `);
    expect(local.sites).toEqual([]);
  });

  it('resolves namespace spawn and fork, and rejects a fork with no error listener', () => {
    const namespaced = auditSnippet(`
      import * as cp from 'node:child_process';
      function f() { cp.spawn('agent'); }
    `);
    expect(namespaced.sites).toEqual([expect.objectContaining({ kind: 'spawn' })]);
    expect(namespaced.violations).toHaveLength(1);
    const fork = auditSnippet(`
      import { fork } from 'node:child_process';
      function f() { fork('./worker.js'); }
    `);
    expect(fork.sites).toEqual([expect.objectContaining({ kind: 'fork' })]);
    expect(fork.violations).toHaveLength(1);
    const forkGuarded = auditSnippet(`
      import { fork } from 'child_process';
      function f() { fork('./worker.js').on('error', () => {}); }
    `);
    expect(forkGuarded.violations).toEqual([]);
    expect(forkGuarded.sites).toHaveLength(1);
  });
});
