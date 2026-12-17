import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnGuarded } from '../src/shared/spawn.js';

// Fail-open (AGENTS.md): a child that cannot start says so in an async 'error'
// event, and an unheard one throws in the process. spawnGuarded() cannot be
// called without a listener, so the promise holds for as long as it is the
// only way in — a grep over src/, like no-network.test.ts.
const SRC = path.join(__dirname, '..', 'src');
const NAMED_IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"](?:node:)?child_process['"]/g;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

/** False only when every mention of child_process is a named import of
 *  something other than spawn and fork. A namespace import, require(),
 *  import() or re-export is a mention this cannot read, so it counts. */
function canSpawn(source: string): boolean {
  const imports = [...source.matchAll(NAMED_IMPORT)];
  const names = imports.flatMap((m) => (m[1] ?? '').split(',')
    .map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]));
  return names.some((n) => n === 'spawn' || n === 'fork')
    || source.split('child_process').length - 1 !== imports.length;
}

describe('fail-open spawn (AGENTS.md)', () => {
  it('nothing in src/ reaches spawn or fork except spawnGuarded()', () => {
    const spawners = walk(SRC)
      .filter((f) => f.endsWith('.ts') && canSpawn(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(SRC, f));
    expect(spawners).toEqual(['shared/spawn.ts']);
  });

  it('reads the ways around a plain named import as able to spawn', () => {
    for (const source of [
      "import { spawn } from 'node:child_process';",
      "import { execFile, spawn as launch } from 'child_process';",
      "import { fork } from 'node:child_process';",
      "import * as cp from 'node:child_process';",
      "import cp from 'node:child_process';",
      "const { spawn } = await import('node:child_process');",
      "export { spawn } from 'node:child_process';",
    ]) expect(canSpawn(source), source).toBe(true);
    for (const source of [
      "import { type ChildProcess, execFile } from 'node:child_process';",
      "import type { ChildProcess } from 'node:child_process';",
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
    ]) expect(canSpawn(source), source).toBe(false);
  });

  it('hands a failed spawn to the listener', async () => {
    const err = await new Promise<NodeJS.ErrnoException>((resolve) => {
      spawnGuarded('sight-no-such-command', [], {}, resolve);
    });
    expect(err.code).toBe('ENOENT');
  });
});
