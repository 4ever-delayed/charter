import { readFileSync } from 'node:fs';

/** `false` where charter-core runs, else why not (a test's `skip`): Rattle builds for x86-64 Linux with AVX2 only. */
export function coreRunsHere(): false | string {
  if (process.platform !== 'linux' || process.arch !== 'x64') return 'charter-core runs on x86-64 Linux only';
  return / avx2 /.test(readFileSync('/proc/cpuinfo', 'utf8')) ? false : 'charter-core needs AVX2';
}

/**
 * charter-core's rules (kinds 1 and 2) in a few lines of JavaScript, by kind, for tests of what a service does with its answers. A kind
 * it does not have is answered `1 0 no unreadable`, as the program does. Not the program: that runs on Linux only.
 */
export const FAKE_CORE = `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { /*heard*/
  if (l.startsWith('2 ')) {
    const [, id, price, elsewhere, floor, voucher, late, n, ...ends] = l.split(' ').map((x) => BigInt(x));
    if (ends.length !== Number(n) * 2) return process.stdout.write('1 0 no unreadable\\n');
    let no = late !== 0n ? 'late' : n > 8n ? 'many' : '';
    let owned = voucher > floor ? voucher - floor : 0n;
    for (let i = 0; !no && i < ends.length; i += 2) {
      const [a, b] = [ends[i], ends[i + 1]];
      if (a >= b || (i > 0 && a < ends[i - 1])) no = 'order';
      const [low, high] = [a > floor ? a : floor, b < voucher ? b : voucher];
      owned += b - a - (high > low ? high - low : 0n);
    }
    if (!no) no = elsewhere + owned >= 1n << 64n ? 'too_big' : elsewhere + owned > price ? 'price' : '';
    return process.stdout.write('2 ' + id + (no ? ' no ' + no : ' take ' + owned) + '\\n');
  }
  if (!l.startsWith('1 ')) return process.stdout.write('1 0 no unreadable\\n');
  const [, id, price, amount, start, now, unanswered] = l.split(' ').map((x) => BigInt(x));
  const no = amount <= 0n || amount > price ? 'amount' : now > (start > unanswered ? start : unanswered) ? 'charged' : now + amount >= 1n << 64n ? 'too_big' : '';
  process.stdout.write('1 ' + id + (no ? ' no ' + no : ' sign ' + (now + amount)) + '\\n');
})`;

export const nodeProgram = (script: string): { program: string; args: string[] } => ({ program: process.execPath, args: ['-e', script] });
