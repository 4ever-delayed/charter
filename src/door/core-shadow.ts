import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { answerText, type TickAnswer, type TickQuestion } from './tick-voucher.js';

/** The proved program, beside src/ and dist/ alike. */
export const CORE_PROGRAM = fileURLToPath(new URL('../../core/bin/charter-core', import.meta.url));
/** What it was asked and what it said, in the door's data folder. */
export const CORE_SHADOW_FILE = 'core-shadow.jsonl';
/** An answer later than this counts as none. */
export const CORE_ANSWER_MS = 250;
/** In charge: how it stands (`CoreState`), read by deploy/ops/charter-core-check.sh. No such file while it is not in charge. */
export const CORE_STATE_FILE = 'core-state.json';
/** In charge: the longest one payment waits for an answer, over any number of restarts. */
export const CORE_WAIT_MS = 3000;
/** In charge: how often it is asked two questions whose answers are known, so that a stop is seen with no payment waiting. */
export const CORE_CHECK_MS = 10_000;
/** In charge: the first wait before a program that stopped is started again. It doubles, up to CORE_CHECK_MS, until one answers. */
const FIRST_RESTART_MS = 50;
/** A program that stopped is started again at most this often, in shadow. */
export const CORE_RESTART_MS = 30_000;
/** Questions waiting for an answer, or lines waiting for the disk: past this, more are dropped. */
const MAX_WAITING = 256;
const HOUR_MS = 3_600_000;
const ANSWER = /^1 (\d{1,20}) (sign \d{1,20}|no (?:amount|charged|too_big))$/;

/** CHARTER_CORE: unset or `off` (nothing runs), `shadow` (asked, and only logged), or `on` (in charge: no voucher without its yes). */
export function coreMode(v: string | undefined): 'off' | 'shadow' | 'on' {
  const t = v?.trim();
  if (!t || t === 'off') return 'off';
  if (t === 'shadow' || t === 'on') return t;
  throw new Error('CHARTER_CORE must be off, shadow or on');
}

/** In charge, as `CORE_STATE_FILE` says it. Times are epoch ms. */
export interface CoreState {
  /** When this was written: at least every CORE_CHECK_MS while the door runs. */
  at: number;
  /** When it last answered both known questions rightly. */
  answeredAt?: number;
  /** Payments not signed since the door started because one could not be checked: no answer, not the door's, or a record the door could not read. */
  blocked: number;
  blockedAt?: number;
  /** The last one, in words. */
  why?: string;
}

/** The theft of 2026-12-15, which must be refused, and the voucher before it. */
const KNOWN: Array<{ q: TickQuestion; says: string }> = [
  { q: { price: 5000n, amount: 5000n, start: 50_000n, charged: 50_000n, unanswered: 0n }, says: 'sign 55000' },
  { q: { price: 5000n, amount: 5000n, start: 50_000n, charged: 55_000n, unanswered: 0n }, says: 'no charged' },
];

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
  /** Told the answer, or undefined when there is none. */
  told?: (said: string | undefined) => void;
  /** A known question: not counted and not written down. */
  known?: true;
}

/**
 * Asks `charter-core` every question the door has just answered by itself, and records both answers. In shadow (`ask`,
 * `signed`) nothing here is awaited by a payment, throws into one, or changes one. In charge (`decide`) a voucher is
 * signed only on its yes to the door's own number: down, late, unreadable or different all mean no.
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
  readonly inCharge: boolean;
  private readonly state: CoreState = { at: 0, blocked: 0 };
  private restartIn = FIRST_RESTART_MS;
  private restarting: NodeJS.Timeout | undefined;
  private checks: NodeJS.Timeout | undefined;
  private over = false;
  /** It answered a known question wrongly, and not rightly since: nothing it says is a yes. */
  private unfit = false;

  constructor(
    private readonly o: {
      file: string;
      program?: string;
      args?: string[];
      answerMs?: number;
      restartMs?: number;
      inCharge?: boolean;
      stateFile?: string;
      waitMs?: number;
      checkMs?: number;
      now?: () => number;
      log?: (m: string) => void;
    },
  ) {
    this.inCharge = o.inCharge === true;
    this.start();
    this.hourly = setInterval(() => this.summary(), HOUR_MS);
    this.hourly.unref();
    if (this.inCharge) {
      this.writeState();
      const check = () => void this.check().catch((e: unknown) => this.broke(e));
      this.checks = setInterval(check, o.checkMs ?? CORE_CHECK_MS);
      this.checks.unref();
      check();
    }
  }

  /**
   * In charge: whether the voucher the door's own rule gave (`ours`) may be signed. Waits up to `waitMs` for an answer,
   * asking again as the program comes back; its first answer is final. Never throws.
   */
  async decide(host: string, q: TickQuestion, ours: TickAnswer): Promise<boolean> {
    try {
      const until = Date.now() + (this.o.waitMs ?? CORE_WAIT_MS);
      let said: string | undefined;
      for (;;) {
        if (this.child) said = await new Promise<string | undefined>((told) => this.ask(host, q, ours, told));
        if (said !== undefined || Date.now() >= until || this.over) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      const want = answerText(ours);
      if (said === want && !this.unfit) return 'sign' in ours;
      const why = said === undefined ? `no answer for host ${host}` : this.unfit ? 'charter-core answers a known question wrongly' : `the door said ${want} for host ${host}, charter-core said ${said}`;
      this.say(`charter-door: charter-core in charge: a voucher was not signed: ${why}`);
      this.record({ kind: 'blocked', host, ...numbers(q), door: want, ...(said === undefined ? {} : { core: said }) });
      this.held(why);
    } catch (e) {
      this.broke(e);
    }
    return false;
  }

  /** In charge: a voucher was not signed for want of a check, here or in the door's own records. The state file says so. */
  held(why: string): void {
    if (!this.inCharge) return;
    this.state.blocked++;
    this.state.blockedAt = Date.now();
    this.state.why = why;
    this.writeState();
  }

  /** Asks the known questions, and writes down how it stands. */
  private async check(): Promise<void> {
    const said = await Promise.all(KNOWN.map(({ q }) => new Promise<string | undefined>((told) => (this.child ? this.put('', q, '', told, true) : told(undefined)))));
    if (said.every((s, i) => s === KNOWN[i]!.says)) {
      this.state.answeredAt = Date.now();
      this.unfit = false;
    } else if (!said.includes(undefined)) {
      this.unfit = true;
      this.say(`charter-door: charter-core answered a known question wrongly: ${said.join(', ')}`);
    }
    if (!this.over) this.writeState();
  }

  private writeState(): void {
    if (!this.inCharge || !this.o.stateFile) return;
    try {
      this.state.at = Date.now();
      writeFileSync(`${this.o.stateFile}.tmp`, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(`${this.o.stateFile}.tmp`, this.o.stateFile);
    } catch (e) {
      this.broke(e);
    }
  }

  /** The door answered `q` with `ours` for this host: ask the program too. Returns at once, and never throws. */
  ask(host: string, q: TickQuestion, ours: TickAnswer, told?: (said: string | undefined) => void): void {
    try {
      this.counts.asked++;
      if (!this.inCharge && !this.child && this.now() - this.startedAt >= (this.o.restartMs ?? CORE_RESTART_MS)) this.start();
      this.put(host, q, answerText(ours), told);
    } catch (e) {
      this.broke(e);
      told?.(undefined);
    }
  }

  private put(host: string, q: TickQuestion, ours: string, told?: Waiting['told'], known?: true): void {
    if (!this.child?.stdin || this.waiting.length >= MAX_WAITING) {
      if (!known) this.missed(host, q, ours, this.child ? 'busy' : 'down');
      return told?.(undefined);
    }
    const id = this.nextId++;
    // When the door itself was busy, the answer may already be in the pipe: read that before calling it late.
    const timer = setTimeout(() => setImmediate(() => {
      if (this.waiting.some((w) => w.id === id)) this.stopped('late');
    }), this.o.answerMs ?? CORE_ANSWER_MS);
    // A payment that waits for the answer keeps the process up until it has one.
    if (!told || known) timer.unref();
    this.waiting.push({ id, host, q, ours, at: process.hrtime.bigint(), timer, ...(told ? { told } : {}), ...(known ? { known } : {}) });
    this.child.stdin.write(`1 ${id} ${q.price} ${q.amount} ${q.start} ${q.charged} ${q.unanswered}\n`);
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
    clearInterval(this.checks);
    clearTimeout(this.restarting);
    this.over = true;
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
      this.say(`charter-door: charter-core: ${e instanceof Error ? e.message : String(e)}`);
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
      this.record({ kind: 'start', sha256, ...(this.inCharge ? { inCharge: true } : {}) });
    } catch (e) {
      this.child = undefined;
      this.broke(e);
      this.startSoon();
    }
  }

  /** In charge: starts it again by itself, soon, then less and less soon while it keeps stopping. */
  private startSoon(): void {
    if (!this.inCharge || this.over) return;
    clearTimeout(this.restarting);
    this.restarting = setTimeout(() => {
      if (!this.child && !this.over) this.start();
    }, this.restartIn);
    this.restarting.unref();
    this.restartIn = Math.min(this.restartIn * 2, CORE_CHECK_MS);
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
      if (!w.known) this.missed(w.host, w.q, w.ours, why);
      w.told?.(undefined);
    }
    if (child) {
      child.kill('SIGKILL');
      if (why !== 'stopped') this.say(`charter-door: charter-core stopped (${why}); ${this.inCharge ? 'nothing is signed until it answers again' : 'payments are not affected'}`);
      this.startSoon();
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
      this.restartIn = FIRST_RESTART_MS;
      if (w.known) {
        w.told?.(core);
        continue;
      }
      const same = core === w.ours;
      this.counts[same ? 'same' : 'different']++;
      if (!same) this.say(`charter-door: charter-core DIFFERS for host ${w.host}: the door said ${w.ours}, it said ${core}`);
      this.record({ kind: 'answer', host: w.host, ...numbers(w.q), door: w.ours, core, same, us: Number((process.hrtime.bigint() - w.at) / 1000n) });
      w.told?.(core);
    }
    if (this.partial.length > 200) this.stopped('unreadable');
  }

  private missed(host: string, q: TickQuestion, door: string, why: string): void {
    this.counts.unanswered++;
    this.record({ kind: 'no_answer', host, ...numbers(q), door, why });
  }

  private summary(): void {
    const c = this.counts;
    this.say(`charter-door: charter-core ${this.inCharge ? 'in charge' : 'shadow'} since start: ${c.asked} asked, ${c.same} the same, ${c.different} different, ${c.otherVoucher} other vouchers, ${c.unanswered} unanswered, ${c.lost} lines not written${this.inCharge ? `, ${this.state.blocked} payments not signed` : ''}`);
    this.record({ kind: 'summary', ...c, ...(this.inCharge ? { blocked: this.state.blocked } : {}) });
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
