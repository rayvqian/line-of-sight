import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from '../src/adapters/claudeCode.js';
import { codexAdapter } from '../src/adapters/codex.js';
import { modelFromStreamLine, statusFromStreamLine, textFromStreamLine } from '../src/responders/claudeCli.js';
import { claudeCodeDialect, codexDialect, genericDialect } from '../src/shared/dialects/index.js';
import type { RenderBlock, StoredEvent } from '../src/shared/types.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
  }
  return out;
}

describe('defensive transcript parsing (HARD RULE: never throw on drifted JSON)', () => {
  it('claudeCodeAdapter handles null/primitive array elements and malformed payloads', () => {
    const adapter = claudeCodeAdapter('/tmp/none');
    const ctx = { filePath: '/tmp/none/proj/sess.jsonl', byteOffset: 0 };
    const lines = [
      'not json',
      'null',
      '[]',
      '42',
      JSON.stringify({ type: 'assistant', uuid: 'u1', message: { content: [null, 42, 'str', {}] } }),
      JSON.stringify({
        type: 'user', uuid: 'u2',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [null, 7, { type: 'text', text: 'ok' }] }] },
      }),
      JSON.stringify({
        type: 'user', uuid: 'u3',
        toolUseResult: { agentId: 'a1', status: 'completed' },
        message: { content: [null, { type: 'tool_result', tool_use_id: 't2', content: 'done' }] },
      }),
      JSON.stringify({ type: 'assistant', uuid: 'u4', message: { content: [{ type: 'image', source: null }] } }),
      JSON.stringify({ type: 'attachment', uuid: 'u5', attachment: null }),
      JSON.stringify({ type: 'attachment', uuid: 'u6', attachment: { type: 'queued_command', origin: null, prompt: 'hi' } }),
    ];
    for (const line of lines) {
      expect(() => adapter.parseLine(line, ctx), line).not.toThrow();
    }
  });

  it('codexAdapter handles null/primitive array elements and malformed payloads', () => {
    const adapter = codexAdapter('/tmp/none/sessions');
    const ctx = { filePath: '/tmp/none/sessions/2026/08/27/rollout-2026-08-27T00-00-00-11111111-1111-1111-1111-111111111111.jsonl', byteOffset: 0 };
    const lines = [
      'not json',
      'null',
      '[]',
      JSON.stringify({ type: 'session_meta', payload: null }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [null, 1, { text: 'hi' }] } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', content: [null, 'bad'] } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Reasoning', summary_text: [null], raw_content: [null] } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Extension', kind: 'web.search', query: 'q', results: [null, 1, { title: 't', url: 'u' }] } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', changes: null } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', changes: 'not-an-object' } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: [null, 42] } } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'McpToolCall', result: { content: [null] } } } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'agent_message', content: [null, 'x', { type: 'input_text', text: 'ok' }] } }),
    ];
    for (const line of lines) {
      expect(() => adapter.parseLine(line, ctx), line).not.toThrow();
    }
  });

  it('claudeCodeAdapter subagent meta.json that is null, a primitive, or an array costs only the link', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sight-defensive-'));
    try {
      const subDir = path.join(root, '-proj', 'parent-uuid', 'subagents');
      fs.mkdirSync(subDir, { recursive: true });
      const file = path.join(subDir, 'agent-x.jsonl');
      const adapter = claudeCodeAdapter(root);
      for (const meta of ['null', '42', '"str"', 'true', '[]']) {
        fs.writeFileSync(path.join(subDir, 'agent-x.meta.json'), meta);
        expect(adapter.sessionMeta(file, []), meta).toMatchObject({
          id: 'agent-x', parentId: 'parent-uuid', toolUseId: null, title: '',
        });
      }
      // well-formed meta still links and titles the child
      fs.writeFileSync(path.join(subDir, 'agent-x.meta.json'),
        JSON.stringify({ agentType: 'Explore', description: 'find it', toolUseId: 'toolu_1' }));
      expect(adapter.sessionMeta(file, [])).toMatchObject({
        parentId: 'parent-uuid', toolUseId: 'toolu_1', title: 'Explore · find it',
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('claudeCli responder stream parsers handle null/primitive lines and null content elements', () => {
    const lines = [
      'null', '42', '"str"', 'true', '[]',
      JSON.stringify({ type: 'stream_event', event: null }),
      JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: null } }),
      JSON.stringify({ type: 'assistant', message: null }),
      JSON.stringify({ type: 'assistant', message: { content: [null, 42, 'str', { type: 'tool_use', name: 'Grep', input: null }] } }),
    ];
    for (const line of lines) {
      expect(() => textFromStreamLine(line), line).not.toThrow();
      expect(() => modelFromStreamLine(line), line).not.toThrow();
      expect(() => statusFromStreamLine(line), line).not.toThrow();
    }
    expect(textFromStreamLine('null')).toBe('');
    expect(modelFromStreamLine('null')).toBe('');
    expect(statusFromStreamLine('null')).toBe('');
    // a null element before the tool_use does not hide it
    expect(statusFromStreamLine(lines.at(-1)!)).toBe('searching');
  });

  it('dialects never throw on null elements or drifted tool inputs', () => {
    const blocks: RenderBlock[] = [
      { type: 'tool_use', id: '1', toolName: 'MultiEdit', summary: '', input: { edits: [null, 42, { old_string: 'a', new_string: 'b' }] } },
      { type: 'tool_use', id: '2', toolName: 'Edit', summary: '', input: null },
      { type: 'tool_use', id: '3', toolName: 'Write', summary: '', input: null },
      { type: 'tool_use', id: '4', toolName: 'apply_patch', summary: '', input: { 'a.ts': null, 'b.ts': 42 } },
      { type: 'tool_use', id: '5', toolName: 'AskUserQuestion', summary: '', input: { questions: [null, { question: 'q', options: [null] }] } },
      { type: 'tool_use', id: '6', toolName: 'request_user_input', summary: '', input: { questions: [null, { question: 'q', options: [null] }] } },
      { type: 'tool_use', id: '7', toolName: 'ExitPlanMode', summary: '', input: null },
    ];
    const metaEvents: StoredEvent[] = [
      { seq: 1, id: 'm1', kind: 'meta', role: null, ts: 0, body: null },
      { seq: 2, id: 'm2', kind: 'meta', role: null, ts: 0, body: { label: 'queue-operation', raw: null } },
    ];
    for (const dialect of [claudeCodeDialect, codexDialect, genericDialect]) {
      for (const b of blocks) {
        expect(() => dialect.editDiff(b)).not.toThrow();
        expect(() => dialect.askQuestions(b)).not.toThrow();
        expect(() => dialect.planDraft(b)).not.toThrow();
        expect(() => dialect.planMarkdown(b.type === 'tool_use' ? b.input : null, null)).not.toThrow();
      }
      expect(() => dialect.chosenAnswer('null', { question: 'q', header: '', multiSelect: false, options: [], id: 'x' })).not.toThrow();
      expect(() => dialect.queuedInputs(metaEvents)).not.toThrow();
    }
  });
});

/** `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` inside real comments —
 *  strings, template literals, and JSX text that merely mention one are not
 *  suppressions. Every comment is leading or trailing trivia of some token
 *  (EOF included), so scanning each token's trivia finds them all. */
function suppressions(fileName: string, text: string): { line: number; match: string }[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const comments = new Map<number, number>();
  const jsxText: [number, number][] = [];
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push([node.pos, node.end]);
    for (const c of [...ts.getLeadingCommentRanges(text, node.pos) ?? [],
      ...ts.getTrailingCommentRanges(text, node.end) ?? []]) comments.set(c.pos, c.end);
    for (const child of node.getChildren(sf)) visit(child);
  };
  visit(sf);
  const out: { line: number; match: string }[] = [];
  for (const [pos, end] of [...comments].sort((a, b) => a[0] - b[0])) {
    // a `//` in JSX text is literal text the trivia scan mistook for a comment
    if (jsxText.some(([s, e]) => pos >= s && pos < e)) continue;
    for (const m of text.slice(pos, end).matchAll(/@ts-(?:ignore|expect-error|nocheck)/g)) {
      out.push({ line: sf.getLineAndCharacterOfPosition(pos + m.index).line + 1, match: m[0] });
    }
  }
  return out;
}

describe('no type escapes in production code', () => {
  it('flags @ts-* suppressions only inside real comments', () => {
    const src = [
      "const a = '// @ts-ignore in a string';",
      'const b = "/* @ts-nocheck */";',
      'const c = `${a} // @ts-expect-error in a template ${b}`;',
      'const d = <p>see // @ts-ignore docs</p>;',
      'const h = <p> // @ts-nocheck in JSX text</p>;',
      '// @ts-ignore',
      'const e: number = 1;',
      'const f = 1; /* @ts-nocheck */',
      'const g = <p>{/* @ts-expect-error */}</p>;',
      '// trailing @ts-ignore at EOF',
    ].join('\n');
    expect(suppressions('x.tsx', src)).toEqual([
      { line: 6, match: '@ts-ignore' },
      { line: 8, match: '@ts-nocheck' },
      { line: 9, match: '@ts-expect-error' },
      { line: 10, match: '@ts-ignore' },
    ]);
  });

  it('src/ and web/src/ contain no `any` type nodes or @ts-* suppressions', () => {
    const violations: string[] = [];
    for (const dir of ['src', 'web/src']) {
      for (const file of walkTs(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file);
        const text = fs.readFileSync(file, 'utf8');
        for (const { line, match } of suppressions(file, text)) {
          violations.push(`${rel}:${line} forbidden suppression "${match}"`);
        }
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node) => {
          if (node.kind === ts.SyntaxKind.AnyKeyword) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            violations.push(`${rel}:${line + 1} forbidden \`any\` type — use \`unknown\` and narrow`);
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
    }
    expect(violations).toEqual([]);
  });
});
