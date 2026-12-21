import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { answerText, type TickAnswer, type TickQuestion } from './tick-voucher.js';

/** The proved program, beside src/ and dist/ alike. */
export const CORE_PROGRAM = fileURLToPath(new URL('../../core/bin/charter-core', import.meta.url));
/** What it was asked and what it said, in the door's data folder. */
export const CORE_SHADOW_FILE = 'core-shadow.jsonl';
/** An answer later than this counts as none. */
export const CORE_ANSWER_MS = 250;
/** A program that stopped is started again at most this often. */
export const CORE_RESTART_MS = 30_000;
/** Questions waiting for an answer, or lines waiting for the disk: past this, more are dropped. */
const MAX_WAITING = 256;
const HOUR_MS = 3_600_000;
const ANSWER = /^1 (\d{1,20}) (sign \d{1,20}|no (?:amount|charged|too_big))$/;

/** CHARTER_CORE: unset or `off` (nothing runs), or `shadow`. */
export function coreMode(v: string | undefined): 'off' | 'shadow' {
  const t = v?.trim();
  if (!t || t === 'off') return 'off';
  if (t === 'shadow') return 'shadow';
  throw new Error('CHARTER_CORE must be off or shadow');
}

export interface CoreCounts {
  asked: number;
  same: number;
  /** The program answered otherwise than the door did. */
  different: number;
  /** The door signed a voucher other than the one its own rule gave. */
  otherVoucher: number;
  /** No answer: the program was down, late, or wrote something unreadable. */
  unanswered: number;
  /** Lines that did not reach the file: the disk failed or was too slow. */
  lost: number;
}

interface Waiting {
  id: bigint;
  host: string;
  q: TickQuestion;
  ours: string;
  at: bigint;
  timer: NodeJS.Timeout;
}

/**
 * Asks `charter-core` every question the door has just answered by itself, and records both answers. Nothing here is
 * awaited by a payment, throws into one, or changes one.
 */
export class CoreShadow {
  readonly counts: CoreCounts = { asked: 0, same: 0, different: 0, otherVoucher: 0, unanswered: 0, lost: 0 };
  private child: ChildProcess | undefined;
  private startedAt = -Infinity;
  private nextId = 1n;
  private waiting: Waiting[] = [];
  private partial = '';
  private lines = 0;
  private disk: Promise<void> = Promise.resolve();
  private diskFailed = false;
  private readonly hourly: NodeJS.Timeout;

  constructor(
    private readonly o: {
      file: string;
      program?: string;
      args?: string[];
      answerMs?: number;
      restartMs?: number;
      now?: () => number;
      log?: (m: string) => void;
    },
  ) {
    this.start();
    this.hourly = setInterval(() => this.summary(), HOUR_MS);
    this.hourly.unref();
  }

  /** The door answered `q` with `ours` for this host: ask the program too. Returns at once, and never throws. */
  ask(host: string, q: TickQuestion, ours: TickAnswer): void {
    try {
      this.counts.asked++;
      const said = answerText(ours);
      if (!this.child && this.now() - this.startedAt >= (this.o.restartMs ?? CORE_RESTART_MS)) this.start();
      if (!this.child?.stdin || this.waiting.length >= MAX_WAITING) return this.missed(host, q, said, this.child ? 'busy' : 'down');
      const id = this.nextId++;
      // When the door itself was busy, the answer may already be in the pipe: read that before calling it late.
      const timer = setTimeout(() => setImmediate(() => {
        if (this.waiting.some((w) => w.id === id)) this.stopped('late');
      }), this.o.answerMs ?? CORE_ANSWER_MS);
      timer.unref();
      this.waiting.push({ id, host, q, ours: said, at: process.hrtime.bigint(), timer });
      this.child.stdin.write(`1 ${id} ${q.price} ${q.amount} ${q.start} ${q.charged} ${q.unanswered}\n`);
    } catch (e) {
      this.broke(e);
    }
  }

  /** The door signed `voucher` after its rule gave `ours`: they must be one number. Never throws. */
  signed(host: string, ours: TickAnswer, voucher: bigint): void {
    try {
      if ('sign' in ours && ours.sign === voucher) return;
      this.counts.otherVoucher++;
      this.say(`charter-door: signed voucher ${voucher} for host ${host}, but its rule said ${answerText(ours)}`);
      this.record({ kind: 'other_voucher', host, door: answerText(ours), signed: String(voucher) });
    } catch (e) {
      this.broke(e);
    }
  }

  /** Every question asked so far is answered or given up, and written down. For tests. */
  async settled(): Promise<void> {
    while (this.waiting.length > 0) await new Promise((r) => setTimeout(r, 2));
    await this.disk;
  }

  /** Writes the totals and ends the program. Waits for the disk at most `ms`. */
  async stop(ms = 1000): Promise<void> {
    clearInterval(this.hourly);
    this.summary();
    this.startedAt = Infinity;
    this.child?.kill('SIGKILL');
    this.stopped('stopped');
    await Promise.race([this.disk, new Promise<void>((r) => setTimeout(r, ms).unref())]);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private say(m: string): void {
    (this.o.log ?? ((x: string) => console.error(x)))(m);
  }

  private broke(e: unknown): void {
    try {
      this.say(`charter-door: charter-core shadow: ${e instanceof Error ? e.message : String(e)}`);
    } catch {
      // Not even a log line: the payment goes on.
    }
  }

  private start(): void {
    this.startedAt = this.now();
    const program = this.o.program ?? CORE_PROGRAM;
    try {
      const sha256 = createHash('sha256').update(readFileSync(program)).digest('hex');
      // No environment and no folder of the door's: it needs neither.
      const child = spawn(program, this.o.args ?? [], { stdio: ['pipe', 'pipe', 'ignore'], env: {}, cwd: '/' });
      this.child = child;
      this.partial = '';
      const gone = (why: string) => () => {
        if (this.child === child) this.stopped(why);
      };
      child.on('error', gone('not_started'));
      child.on('exit', gone('exited'));
      child.stdin.on('error', gone('closed'));
      child.stdout.on('error', gone('closed'));
      child.stdout.setEncoding('latin1');
      child.stdout.on('data', (text: string) => {
        if (this.child === child) this.heard(text);
      });
      // The door may exit while it runs: it ends when its input closes.
      child.unref();
      (child.stdin as unknown as { unref?: () => void }).unref?.();
      (child.stdout as unknown as { unref?: () => void }).unref?.();
      this.record({ kind: 'start', sha256 });
    } catch (e) {
      this.child = undefined;
      this.broke(e);
    }
  }

  /** The program is gone, or no longer trusted to answer in order: what waits gets no answer. */
  private stopped(why: string): void {
    const child = this.child;
    this.child = undefined;
    this.partial = '';
    const waiting = this.waiting;
    this.waiting = [];
    for (const w of waiting) {
      clearTimeout(w.timer);
      this.missed(w.host, w.q, w.ours, why);
    }
    if (child) {
      child.kill('SIGKILL');
      if (why !== 'stopped') this.say(`charter-door: charter-core stopped (${why}); payments are not affected`);
    }
  }

  private heard(text: string): void {
    this.partial += text;
    for (let end = this.partial.indexOf('\n'); end >= 0 && this.child; end = this.partial.indexOf('\n')) {
      const line = this.partial.slice(0, end);
      this.partial = this.partial.slice(end + 1);
      const m = ANSWER.exec(line);
      const w = this.waiting[0];
      if (!m || !w || m[1] !== String(w.id)) return this.stopped('unreadable');
      this.waiting.shift();
      clearTimeout(w.timer);
      const core = m[2]!;
      const same = core === w.ours;
      this.counts[same ? 'same' : 'different']++;
      if (!same) this.say(`charter-door: charter-core DIFFERS for host ${w.host}: the door said ${w.ours}, it said ${core}`);
      this.record({ kind: 'answer', host: w.host, ...numbers(w.q), door: w.ours, core, same, us: Number((process.hrtime.bigint() - w.at) / 1000n) });
    }
    if (this.partial.length > 200) this.stopped('unreadable');
  }

  private missed(host: string, q: TickQuestion, door: string, why: string): void {
    this.counts.unanswered++;
    this.record({ kind: 'no_answer', host, ...numbers(q), door, why });
  }

  private summary(): void {
    const c = this.counts;
    this.say(`charter-door: charter-core shadow since start: ${c.asked} asked, ${c.same} the same, ${c.different} different, ${c.otherVoucher} other vouchers, ${c.unanswered} unanswered, ${c.lost} lines not written`);
    this.record({ kind: 'summary', ...c });
  }

  private record(o: Record<string, unknown>): void {
    if (this.lines >= MAX_WAITING) {
      this.counts.lost++;
      return;
    }
    this.lines++;
    const line = `${JSON.stringify({ at: new Date(this.now()).toISOString(), ...o })}\n`;
    this.disk = this.disk
      .then(() => appendFile(this.o.file, line, { mode: 0o600 }))
      .then(
        () => {
          this.diskFailed = false;
        },
        (e: unknown) => {
          this.counts.lost++;
          // Said once, not for every line, until it works again.
          if (!this.diskFailed) this.broke(e);
          this.diskFailed = true;
        },
      )
      .finally(() => {
        this.lines--;
      });
  }
}

const numbers = (q: TickQuestion): Record<string, string> => ({
  price: String(q.price), amount: String(q.amount), start: String(q.start), charged: String(q.charged), unanswered: String(q.unanswered),
});
