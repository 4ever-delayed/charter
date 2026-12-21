import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** One tick a host may be paid for. */
export interface TickId {
  lease: string;
  index: number;
}

/** A voucher about to be signed for a tick. Every number is in micro-USDC. */
export interface TickVoucher {
  /** The tick price the door agreed to. */
  price: bigint;
  /** What the channel record says is charged: `voucher` less what the host asks. */
  charged: bigint;
  /** The highest voucher booked as spent without an answer, or 0. */
  unanswered: bigint;
  voucher: bigint;
}

type Range = [from: string, to: string];
interface Channel {
  /** The most any voucher here was signed on top of: at or below it, a range keeps its owner. */
  charged: string;
  /** Per lease, its last tick and the parts of the channel's total signed for that tick. */
  leases: Record<string, { index: number; ranges: Range[] }>;
}

const size = (rs: Range[]): bigint => rs.reduce((sum, [a, b]) => sum + BigInt(b) - BigInt(a), 0n);

/** `rs` without (from, to]. */
function without(rs: Range[], from: bigint, to: bigint): Range[] {
  return rs.flatMap(([x, y]) => {
    const [a, b] = [BigInt(x), BigInt(y)];
    const low: Range[] = a < from ? [[x, String(b < from ? b : from)]] : [];
    const high: Range[] = b > to ? [[String(a > to ? a : to), y]] : [];
    return [...low, ...high];
  });
}

/**
 * Which tick each part of each of a host's channels was signed for, on disk. `tickVoucher` holds one attempt at a tick
 * to one price; this holds all of them together, across door restarts and whatever the channel record is moved to
 * in between: no tick ever owns more than its price over all the host's channels, and everything signed is owned by one
 * tick. So a host is never signed for more than one price for each tick it was asked for.
 *
 * A part signed for a tick and not charged moves to the next tick signed for it: only one of them can be charged.
 */
export class TickRanges {
  constructor(private readonly file: string) {}

  /** Whether `take` would allow it. Changes nothing. */
  may(channelId: string, tick: TickId, v: TickVoucher): boolean {
    return this.with(channelId, tick, v, false);
  }

  /** Writes down that `v` is signed for `tick`, or returns false: the tick has had its price. Throws when the disk fails: sign nothing then. */
  take(channelId: string, tick: TickId, v: TickVoucher): boolean {
    return this.with(channelId, tick, v, true);
  }

  private with(channelId: string, tick: TickId, v: TickVoucher, write: boolean): boolean {
    const all = this.read();
    const ch = Object.hasOwn(all, channelId) ? all[channelId]! : { charged: '0', leases: {} };
    const last = Object.hasOwn(ch.leases, tick.lease) ? ch.leases[tick.lease] : undefined;
    let elsewhere = 0n;
    for (const other of Object.values(all)) {
      const l = Object.hasOwn(other.leases, tick.lease) ? other.leases[tick.lease]! : undefined;
      // The door pays a lease's ticks in order, so an earlier one is over.
      if (l && tick.index < l.index) return false;
      if (l && l !== last && l.index === tick.index) elsewhere += size(l.ranges);
    }
    let floor = BigInt(ch.charged);
    for (const n of [v.charged, v.unanswered]) if (n > floor) floor = n;
    const mine = last && last.index === tick.index ? last.ranges : [];
    const next = v.voucher > floor ? [...without(mine, floor, v.voucher), [String(floor), String(v.voucher)] as Range] : mine;
    if (elsewhere + size(next) > v.price) return false;
    if (!write) return true;
    if (v.voucher > floor) for (const l of Object.values(ch.leases)) l.ranges = without(l.ranges, floor, v.voucher);
    ch.leases[tick.lease] = { index: tick.index, ranges: next };
    if (v.charged > BigInt(ch.charged)) ch.charged = String(v.charged);
    all[channelId] = ch;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(all), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    return true;
  }

  private read(): Record<string, Channel> {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
    return JSON.parse(raw) as Record<string, Channel>;
  }
}
