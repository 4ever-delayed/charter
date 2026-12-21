import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORE_CHECK_MS, CORE_PROGRAM, CORE_SHADOW_FILE, CoreClient, requireRules } from './client.js';
import { modeOf, type CoreMode, type CoreRule } from './rules.js';
// The one shape of each file deploy/ops/charter-core-check.sh reads, shared with the door's writer.
import type { CoreDiffer, CoreState } from '../door/core-shadow.js';

/** In charge: how it stands, in the service's data folder. The same format as the door's (`CoreState` in src/door/core-shadow.ts). */
export const CORE_STATE_FILE = 'core-state.json';
/** In shadow: the last difference seen, in the service's data folder. The same format as the door's (`CoreDiffer`). */
export const CORE_DIFFERS_FILE = 'core-differs.json';

/** The largest number a line may carry. */
const TOP = (1n << 64n) - 1n;

/**
 * charter-core for a service other than the door (the grant fund, the allowance biller), which starts its own program. Each
 * rule has its setting: off, nothing is asked and the service decides alone; `shadow`, it is asked beside the service's own
 * rule, which decides, and an answer other than the service's is written to `core-differs.json`; `on`, the service acts only
 * on its yes to the service's own allowing answer, and what was held back for want of one is written to `core-state.json`.
 * Both files are read by deploy/ops/charter-core-check.sh, pointed at the service's data folder.
 */
export class ServiceCore {
  private readonly client: CoreClient;
  private readonly modes = new Map<number, CoreMode>();
  private readonly charge: boolean;
  private readonly state: CoreState = { at: 0, blocked: 0 };
  private checks: NodeJS.Timeout | undefined;
  /** It answered a known question wrongly, and not rightly since: nothing it says is a yes. */
  private unfit = false;
  private differCount = 0;

  /** Undefined when every one of `rules` is off; then no program runs, and an old state file is removed. */
  static create(o: ServiceCoreOptions): ServiceCore | undefined {
    const modes = o.rules.map((r) => modeOf(r, o.env));
    if (!modes.includes('on')) rmSync(join(o.dataDir, CORE_STATE_FILE), { force: true });
    return modes.every((m) => m === 'off') ? undefined : new ServiceCore(o);
  }

  private constructor(private readonly o: ServiceCoreOptions) {
    for (const r of o.rules) this.modes.set(r.kind, modeOf(r, o.env));
    this.charge = [...this.modes.values()].includes('on');
    this.client = new CoreClient({
      program: o.program ?? CORE_PROGRAM,
      args: o.args,
      dataDir: o.dataDir,
      file: CORE_SHADOW_FILE,
      log: (m) => this.say(`${o.service}: ${m}`),
      answerMs: o.answerMs,
      restartMs: o.restartMs,
      waitMs: o.waitMs,
      inCharge: this.charge,
    });
    if (this.charge) {
      this.writeState();
      const check = () => void this.check().catch((e: unknown) => this.client.broke(e));
      this.checks = setInterval(check, o.checkMs ?? CORE_CHECK_MS);
      this.checks.unref();
      check();
    }
  }

  mode(rule: CoreRule): CoreMode {
    return this.modes.get(rule.kind) ?? 'off';
  }

  get running(): boolean {
    return this.client.running;
  }

  get counts(): CoreClient['counts'] {
    return this.client.counts;
  }

  supports(rule: CoreRule): Promise<boolean> {
    return this.client.supports(rule);
  }

  /** At start: a setting that is `shadow` or `on` whose rule the program does not have stops the service (requireRules). */
  async require(env: NodeJS.ProcessEnv): Promise<void> {
    try {
      await requireRules(this, env, this.o.rules);
    } catch (e) {
      this.stop();
      throw e;
    }
  }

  /**
   * The service's own rule answered `ours` (`allows` when it lets money move). Off: `allows`. Shadow: asks, does not wait,
   * and returns `allows`. On: true only when `allows` and the program says the same; a refusal of the service's own is
   * false and asked of nobody. With no yes the state file is told `why`. Never throws.
   */
  async ruled(rule: CoreRule, who: string, fields: readonly bigint[], ours: string, allows: boolean, why: string): Promise<boolean> {
    const mode = this.mode(rule);
    if (mode === 'off') return allows;
    // A number no line can carry is the service's own `no too_big`: there is nothing to ask.
    const askable = fields.every((n) => n >= 0n && n <= TOP);
    if (mode === 'shadow') {
      if (askable) {
        this.client.ask(rule, who, fields, ours, (said) => {
          if (said !== undefined && said !== ours) this.differ(`${who}: kind ${rule.kind} (${rule.name}) says ${said} where ${this.o.service} says ${ours}`);
        });
      }
      return allows;
    }
    if (!allows) return false;
    if (askable && (await this.client.decide(rule, who, fields, ours)) && !this.unfit) return true;
    this.held(why);
    return false;
  }

  /** In charge: something was held back for want of a yes. The state file says so. */
  private held(why: string): void {
    if (!this.charge) return;
    this.state.blocked++;
    this.state.blockedAt = Date.now();
    this.state.why = why;
    this.state.what = this.o.held;
    this.writeState();
  }

  /** A difference seen in shadow: said, and written to CORE_DIFFERS_FILE for the ops check. Never throws. */
  private differ(why: string): void {
    try {
      this.differCount++;
      this.say(`${this.o.service}: charter-core in shadow DIFFERS: ${why}`);
      const file = join(this.o.dataDir, CORE_DIFFERS_FILE);
      const differ: CoreDiffer = { at: Date.now(), count: this.differCount, why };
      writeFileSync(`${file}.tmp`, JSON.stringify(differ), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      this.client.broke(e);
    }
  }

  /** In charge: asks each rule in charge its known question, and writes down how it stands. */
  private async check(): Promise<void> {
    const rules = this.o.rules.filter((r) => this.mode(r) === 'on');
    const said = await Promise.all(rules.map((r) => new Promise<string | undefined>((told) => (this.client.running ? this.client.put(r.kind, r.check.fields, (s) => told(s)) : told(undefined)))));
    if (said.every((s, i) => s === rules[i]!.check.answer)) {
      this.state.answeredAt = Date.now();
      this.unfit = false;
    } else if (!said.includes(undefined)) {
      this.unfit = true;
      this.say(`${this.o.service}: charter-core answered a known question wrongly: ${said.join(', ')}`);
    }
    if (!this.client.ended) this.writeState();
  }

  private writeState(): void {
    if (!this.charge) return;
    try {
      const file = join(this.o.dataDir, CORE_STATE_FILE);
      this.state.at = Date.now();
      writeFileSync(`${file}.tmp`, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      this.client.broke(e);
    }
  }

  /** Every question asked so far is answered or given up, and written down. For tests. */
  async settled(): Promise<void> {
    await this.client.settled();
  }

  /** Ends the program; it is not started again. */
  stop(): void {
    clearInterval(this.checks);
    this.client.stop();
  }

  private say(m: string): void {
    try {
      (this.o.log ?? ((x: string) => console.error(x)))(m);
    } catch {
      // Not even a log line: the service goes on.
    }
  }
}

export interface ServiceCoreOptions {
  /** The service's name, in log lines and differences: `charter-fund`, `charter-allow`. */
  service: string;
  /** Its data folder: core-shadow.jsonl, core-state.json and core-differs.json go here. */
  dataDir: string;
  /** The rules it asks; each one's setting is read from `env`. */
  rules: readonly CoreRule[];
  env: NodeJS.ProcessEnv;
  /** The state file's headline for what was held back, as the ops check says it. */
  held: string;
  program?: string | undefined;
  args?: string[] | undefined;
  answerMs?: number | undefined;
  restartMs?: number | undefined;
  waitMs?: number | undefined;
  checkMs?: number | undefined;
  log?: ((m: string) => void) | undefined;
}
