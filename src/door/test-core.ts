import { readFileSync } from 'node:fs';

/** `false` where charter-core runs, else why not (a test's `skip`): Rattle builds for x86-64 Linux with AVX2 only. */
export function coreRunsHere(): false | string {
  if (process.platform !== 'linux' || process.arch !== 'x64') return 'charter-core runs on x86-64 Linux only';
  return / avx2 /.test(readFileSync('/proc/cpuinfo', 'utf8')) ? false : 'charter-core needs AVX2';
}

/** charter-core's rule in a few lines of JavaScript, for tests of what the door does with its answers. Not the program: that runs on Linux only. */
export const FAKE_CORE = `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { /*heard*/
  const [, id, price, amount, start, now, unanswered] = l.split(' ').map((x) => BigInt(x));
  const no = amount <= 0n || amount > price ? 'amount' : now > (start > unanswered ? start : unanswered) ? 'charged' : now + amount >= 1n << 64n ? 'too_big' : '';
  process.stdout.write('1 ' + id + (no ? ' no ' + no : ' sign ' + (now + amount)) + '\\n');
})`;

export const nodeProgram = (script: string): { program: string; args: string[] } => ({ program: process.execPath, args: ['-e', script] });
