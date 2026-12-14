import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from '../src/adapters/claudeCode.js';
import { codexAdapter } from '../src/adapters/codex.js';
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
      { seq: 1, sessionId: 's', id: 'm1', kind: 'meta', role: null, ts: 0, body: null },
      { seq: 2, sessionId: 's', id: 'm2', kind: 'meta', role: null, ts: 0, body: { label: 'queue-operation', raw: null } },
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

describe('no type escapes or lint suppressions in production code', () => {
  it('src/ and web/src/ contain no `any` type nodes or @ts-ignore / eslint-disable suppressions', () => {
    const violations: string[] = [];
    for (const dir of ['src', 'web/src']) {
      for (const file of walkTs(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file);
        const text = fs.readFileSync(file, 'utf8');
        for (const m of text.matchAll(/@ts-(?:ignore|expect-error|nocheck)|eslint-disable/g)) {
          const line = text.slice(0, m.index).split('\n').length;
          violations.push(`${rel}:${line} forbidden suppression "${m[0]}"`);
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
