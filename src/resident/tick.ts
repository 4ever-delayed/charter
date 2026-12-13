import { tell } from '../social/publish.js';
import type { LogRow } from '../social/state.js';
import { HEARTBEAT_MAX_AGE_MS } from '../social/telegram.js';
import { MoltbookError, type MbComment } from './moltbook.js';
import { commentUrl, halt, handleComment, MAX_AGE_MS, REMOVED_HALT, VERIFY_HALT, type ResidentDeps } from './replies.js';
import type { ResidentState } from './store.js';

export const TICK_MS = 5 * 60_000, MAX_PER_TICK = 2, SEND_GAP_MS = 60_000;

/** A reply younger than this is not yet checked for removal. */
const REMOVED_CHECK_AGE_MS = 4 * 60_000;
/** Unchecked replies looked at per tick; each check reads a whole comment list. */
const REMOVED_CHECKS_PER_TICK = 5;

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const isNotFound = (e: unknown): boolean => e instanceof MoltbookError && e.status === 404;

/** Thrown inside the tick to end it with no further Moltbook call. */
class EndTick extends Error {}

/**
 * The five-minute loop body: halts and resumes, the removed-reply check, then the comments on our posts, oldest
 * first, each handed to `handleComment`. Live, at most MAX_PER_TICK replies a tick and SEND_GAP_MS between sends
 * (counted from the last send, even one from an earlier tick); a dry run drafts the whole backlog. A Moltbook error
 * ends the tick with one log row; any other throw is rethrown.
 */
export async function residentTick(deps: ResidentDeps, sleep: (ms: number) => Promise<void> = realSleep): Promise<void> {
  const { cfg, kill, store, mb } = deps;
  const key = cfg.moltbookKey;
  const scrub = (text: string): string => (key ? text.split(key).join('[redacted]') : text);
  const log = (kind: LogRow['kind'], text: string): void => {
    try {
      kill.update((s) => void s.log.push({ at: deps.now(), kind, text: scrub(text) }));
    } catch {
      // best effort
    }
  };

  // 1. A challenge left unsolved by a restart counts as failed.
  const pending = store.get().pendingVerify;
  if (pending) {
    let streak = 0;
    store.update((s) => {
      streak = s.verifyFailStreak += 1;
      delete s.pendingVerify;
    });
    log('error', `comment ${pending.commentId}: challenge lost in a restart (${streak} of ${VERIFY_HALT} in a row)`);
    await tell(deps.tg, scrub(`challenge lost in a restart for comment ${pending.commentId}: ${streak} of ${VERIFY_HALT} in a row.`));
    if (streak >= VERIFY_HALT) {
      await halt(deps, `${streak} failed challenges in a row`);
      return;
    }
  }

  // 1b. A halt nobody was told about (a state file set aside): pause and tell now.
  const before = store.get();
  if (before.haltedAt !== undefined && !before.haltAnnounced) {
    await halt(deps, before.haltReason ?? 'halted');
    return;
  }

  // 2. The operator resumed: the halt and both streaks go.
  if (before.haltedAt !== undefined && !kill.get().paused) {
    store.update((s) => {
      delete s.haltedAt;
      delete s.haltReason;
      s.haltAnnounced = false;
      s.verifyFailStreak = 0;
      s.removedStreak = 0;
    });
  }

  // 3. Nothing is read while paused, halted, without a live kill switch, or before Moltbook allows it.
  if (stopped(deps) || deps.now() < (store.get().nextAllowedAt ?? 0)) return;

  // 4. Going live: what a dry run drafted is answered for real.
  if (!cfg.dryRun && store.get().dryHandled.length) store.update((s) => void (s.dryHandled = []));

  try {
    // 5. Replies Moltbook removed.
    if (!cfg.dryRun && (await removedCheck(deps, log))) return;

    // 6. The posts to read.
    const today = utcDay(deps.now());
    const fullRead = store.get().lastFullReadDay !== today;
    const postIds = (await mb.home()).activity.map((a) => a.postId);
    if (fullRead) postIds.push(...(await mb.ownPosts(cfg.agentName)), ...cfg.postIds);

    // 7. The comments on each post, oldest first.
    let replies = 0;
    for (const postId of [...new Set(postIds)]) {
      let all: MbComment[];
      try {
        all = await mb.comments(postId);
      } catch (e) {
        // A post that is gone is skipped, so it never stops the posts after it.
        if (!isNotFound(e)) throw e;
        log('error', `post ${postId} skipped: Moltbook ${(e as MoltbookError).message}`);
        continue;
      }
      const self = cfg.agentName.trim().toLowerCase();
      const isOwn = (c: MbComment): boolean => c.authorName.trim().toLowerCase() === self;
      const ours = new Set([...store.get().sent.filter((r) => r.postId === postId).map((r) => r.replyId), ...all.filter(isOwn).map((c) => c.id)]);
      const read = all.filter((c) => !c.parentId || ours.has(c.parentId)).sort((a, b) => a.createdAt - b.createdAt);
      const waiting = (c: MbComment, s: ResidentState): boolean =>
        !isOwn(c) &&
        !c.isDeleted &&
        !c.isSpam &&
        deps.now() - c.createdAt <= MAX_AGE_MS &&
        !s.handled.includes(c.id) &&
        !(cfg.dryRun && s.dryHandled.includes(c.id));

      for (const c of read) {
        if (!waiting(c, store.get())) continue;
        if (!cfg.dryRun) await sendGap(deps, sleep);
        if (stopped(deps)) return;
        const result = await handleComment(deps, c);
        if (result === 'retry' || result === 'halted') return;
        if (result === 'replied') replies++;
        if (!cfg.dryRun && replies >= MAX_PER_TICK) return;
      }

      if (!cfg.dryRun) {
        const s = store.get();
        if (!read.some((c) => waiting(c, s))) await mb.markRead(postId);
      }
    }

    // Every post was read to the end: the full read is done for today.
    if (fullRead) store.update((s) => void (s.lastFullReadDay = today));
  } catch (e) {
    if (e instanceof EndTick) return;
    if (!(e instanceof MoltbookError)) throw e;
    log('error', `resident tick ended: Moltbook ${e.message}`);
  }
}

/** Paused, halted, or the kill switch's heartbeat is stale (or unreadable): nothing more this tick. */
function stopped(deps: ResidentDeps): boolean {
  try {
    const k = deps.kill.get();
    if (k.paused || deps.store.get().haltedAt !== undefined) return true;
    const age = k.heartbeatAt === undefined ? Number.POSITIVE_INFINITY : deps.now() - k.heartbeatAt;
    // A heartbeat from more than the limit in the future is as untrustworthy as a stale one.
    return !(Math.abs(age) <= HEARTBEAT_MAX_AGE_MS);
  } catch {
    return true;
  }
}

/** Waits until SEND_GAP_MS after the last send; a wait longer than that (a last send in the future) ends the tick. */
async function sendGap(deps: ResidentDeps, sleep: (ms: number) => Promise<void>): Promise<void> {
  const last = deps.store.get().lastSendAt;
  if (last === undefined) return;
  const wait = last + SEND_GAP_MS - deps.now();
  if (wait <= 0) return;
  if (wait > SEND_GAP_MS) throw new EndTick();
  await sleep(wait);
}

/**
 * Checks up to REMOVED_CHECKS_PER_TICK unchecked replies older than REMOVED_CHECK_AGE_MS, oldest first. Returns true
 * when REMOVED_HALT removed in a row halted the resident.
 */
async function removedCheck(deps: ResidentDeps, log: (kind: LogRow['kind'], text: string) => void): Promise<boolean> {
  const { store } = deps;
  const due = store
    .get()
    .sent.filter((r) => !r.checked && deps.now() - r.at > REMOVED_CHECK_AGE_MS)
    .sort((a, b) => a.at - b.at)
    .slice(0, REMOVED_CHECKS_PER_TICK);
  for (const row of due) {
    let alive: boolean;
    try {
      alive = await deps.mb.commentAlive(row.postId, row.replyId);
    } catch (e) {
      // The reply's post is gone, and the reply with it. Left unchecked, this row would end every tick.
      if (!isNotFound(e)) throw e;
      alive = false;
    }
    let streak = 0;
    store.update((s) => {
      for (const r of s.sent) if (r.replyId === row.replyId) r.checked = true;
      s.removedStreak = alive ? 0 : s.removedStreak + 1;
      streak = s.removedStreak;
    });
    if (alive) continue;
    const url = commentUrl(row.postId, row.replyId);
    log('error', `reply ${row.replyId} removed by Moltbook (${streak} in a row)`);
    await tell(deps.tg, `reply removed by Moltbook: ${url}`);
    if (streak >= REMOVED_HALT) {
      await halt(deps, `${streak} removed replies in a row`);
      return true;
    }
  }
  return false;
}
