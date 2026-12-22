import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Answers questions about rattle/base (rattle/check/src/main.rt). x86-64 Linux with AVX2 only. */
export const CHECK_PROGRAM = fileURLToPath(new URL('../../rattle/bin/base-check', import.meta.url));

/** One byte, a length as 4 bytes with the lowest first, and that many bytes: a question, and an answer too. */
function frame(first: number, bytes: Uint8Array): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt8(first, 0);
  head.writeUInt32LE(bytes.length, 1);
  return Buffer.concat([head, bytes]);
}

/**
 * Asks one base-check, started with `args`, every question in turn, and gives its answers in that order. `op` is one ASCII
 * character. The bytes of a refusal are its name. Fails when the program ends with a status other than 0, or with another
 * number of answers, or has not ended after `limitMs`, when it is stopped.
 */
export async function ask(questions: Array<{ op: string; bytes: Uint8Array }>, args: string[] = [], limitMs = 60_000): Promise<Array<{ ok: boolean; bytes: Buffer }>> {
  const child = spawn(CHECK_PROGRAM, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  // A program that ended early takes no more input. Its status says why.
  child.stdin.on('error', () => {});
  child.stdin.end(Buffer.concat(questions.map((q) => frame(q.op.charCodeAt(0), q.bytes))));
  let late = false;
  const timer = setTimeout(() => { late = child.kill('SIGKILL'); }, limitMs);
  const ended = await new Promise<string>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status, signal) => resolve(signal ?? `status ${status}`));
  }).finally(() => clearTimeout(timer));
  if (late) throw new Error(`base-check did not end within ${limitMs} ms`);
  if (ended !== 'status 0') throw new Error(`base-check ended with ${ended}`);

  const out = Buffer.concat(chunks);
  const answers: Array<{ ok: boolean; bytes: Buffer }> = [];
  let at = 0;
  while (at < out.length) {
    const end = at + 5 + out.readUInt32LE(at + 1);
    answers.push({ ok: out[at] === 0, bytes: out.subarray(at + 5, end) });
    at = end;
  }
  if (at !== out.length || answers.length !== questions.length) throw new Error(`base-check gave ${answers.length} answers to ${questions.length} questions`);
  return answers;
}
