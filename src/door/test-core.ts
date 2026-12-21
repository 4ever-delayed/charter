import { readFileSync } from 'node:fs';

/** `false` where charter-core runs, else why not (a test's `skip`): Rattle builds for x86-64 Linux with AVX2 only. */
export function coreRunsHere(): false | string {
  if (process.platform !== 'linux' || process.arch !== 'x64') return 'charter-core runs on x86-64 Linux only';
  return / avx2 /.test(readFileSync('/proc/cpuinfo', 'utf8')) ? false : 'charter-core needs AVX2';
}
