import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const LISTENER_METHODS = new Set(['on', 'once', 'addListener']);

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(full));
    else if (e.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function isErrorListenerCall(node: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  if (!LISTENER_METHODS.has(node.expression.name.text)) return false;
  const first = node.arguments[0];
  return first !== undefined && ts.isStringLiteral(first) && first.text === 'error';
}

function hasChainedErrorListener(call: ts.CallExpression): boolean {
  let cur: ts.Node = call;
  while (cur.parent) {
    if (ts.isPropertyAccessExpression(cur.parent) && cur.parent.expression === cur && ts.isCallExpression(cur.parent.parent)) {
      if (isErrorListenerCall(cur.parent.parent)) return true;
      cur = cur.parent.parent;
      continue;
    }
    break;
  }
  return false;
}

function assignedIdent(call: ts.CallExpression): string | null {
  let cur: ts.Node = call;
  while (cur.parent && (ts.isParenthesizedExpression(cur.parent) || ts.isBinaryExpression(cur.parent))) {
    if (ts.isBinaryExpression(cur.parent) && cur.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return ts.isIdentifier(cur.parent.left) ? cur.parent.left.text : null;
    }
    cur = cur.parent;
  }
  if (cur.parent && ts.isVariableDeclaration(cur.parent) && ts.isIdentifier(cur.parent.name)) {
    return cur.parent.name.text;
  }
  return null;
}

function enclosingScope(node: ts.Node): ts.Node {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isFunctionLike(cur) || ts.isSourceFile(cur)) return cur;
    cur = cur.parent;
  }
  return node.getSourceFile();
}

function scopeHasErrorListener(scope: ts.Node, ident: string): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(n) && isErrorListenerCall(n) && ts.isPropertyAccessExpression(n.expression)) {
      const target = n.expression.expression;
      if (ts.isIdentifier(target) && target.text === ident) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(scope);
  return found;
}

function findUnguardedSpawns(filename: string, source: string): string[] {
  const sf = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const isSpawn = (ts.isIdentifier(node.expression) && node.expression.text === 'spawn')
        || (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'spawn');
      if (isSpawn) {
        const guarded = hasChainedErrorListener(node)
          || (() => {
            const name = assignedIdent(node);
            return name !== null && scopeHasErrorListener(enclosingScope(node), name);
          })();
        if (!guarded) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(
            `${filename}:${line + 1} spawn() call has no synchronous 'error' listener — attach .on('error', ...) so ENOENT/EACCES cannot crash the process`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

describe('fail-open spawn() invariant', () => {
  it('every child_process.spawn() call in src/ attaches a synchronous error listener', () => {
    const violations: string[] = [];
    for (const file of walkTs(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file);
      const text = fs.readFileSync(file, 'utf8');
      if (!/child_process/.test(text)) continue;
      violations.push(...findUnguardedSpawns(rel, text));
    }
    expect(violations).toEqual([]);
  });

  it('catches unguarded detached spawns (regression for commit 2074ff7 / #80)', () => {
    const preFix = `
      import { spawn } from 'node:child_process';
      function spawnDaemon() {
        const child = spawn(process.execPath, ['daemon.js'], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      function openBrowser() {
        spawn('xdg-open', ['http://127.0.0.1:2020'], { detached: true, stdio: 'ignore' }).unref();
      }
    `;
    const violations = findUnguardedSpawns('src/cli/index.ts', preFix);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain("no synchronous 'error' listener");
    expect(violations[1]).toContain("no synchronous 'error' listener");
  });
});
