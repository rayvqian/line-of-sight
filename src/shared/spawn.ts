import {
  type ChildProcess, type ChildProcessByStdio, type ChildProcessWithoutNullStreams, spawn,
  type SpawnOptions, type SpawnOptionsWithoutStdio, type SpawnOptionsWithStdioTuple,
  type StdioNull, type StdioPipe,
} from 'node:child_process';
import type { Readable } from 'node:stream';

type OnError = (err: NodeJS.ErrnoException) => void;

/** The only way to start a child process (test/spawn-guard.test.ts keeps it
 *  so). A child that cannot start — command not on PATH, say — reports it as
 *  an async 'error' event, and an unheard one throws in this process: the
 *  wrapper dies and orphans the agent on the terminal, or the daemon goes
 *  down (fail-open). So the listener is not optional, and it is attached
 *  before the caller gets the child back. */
export function spawnGuarded(cmd: string, args: readonly string[], opts: SpawnOptionsWithoutStdio,
  onError: OnError): ChildProcessWithoutNullStreams;
export function spawnGuarded(cmd: string, args: readonly string[],
  opts: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>,
  onError: OnError): ChildProcessByStdio<null, Readable, Readable>;
export function spawnGuarded(cmd: string, args: readonly string[], opts: SpawnOptions,
  onError: OnError): ChildProcess;
export function spawnGuarded(cmd: string, args: readonly string[], opts: SpawnOptions,
  onError: OnError): ChildProcess {
  const child = spawn(cmd, args, opts);
  child.on('error', onError);
  return child;
}
