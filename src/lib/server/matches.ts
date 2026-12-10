import { db } from "@/db";
import { coinLedger, matchEvents, matches, rankProfiles, seasonHistory, users } from "@/db/schema";
import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { MatchState, Seat, newMatchState, GameMode } from "@/game/engine/rules";
import { MAX_POINTS, ratingDelta, currentSeason } from "@/game/engine/ranking";
import { AI_NAMES } from "@/game/engine/ai";
import { rankInfo } from "@/game/engine/ranking";

export type MatchRow = typeof matches.$inferSelect;

export const MODES: GameMode[] = ["pool8", "pool9", "snooker"];

export async function loadMatch(id: string): Promise<MatchRow | null> {
  const rows = await db.select().from(matches).where(eq(matches.id, id)).limit(1);
  return rows[0] ?? null;
}

export function seatOf(row: MatchRow, userId: string): Seat | null {
  if (row.hostId === userId) return 0;
  if (row.guestId === userId) return 1;
  return null;
}

/**
 * Versioned write: only succeeds if nobody else changed the match since it was
 * read (optimistic concurrency). Returns false on conflict.
 */
export async function saveMatch(
  row: MatchRow,
  state: MatchState,
  patch: { status?: string; winnerSeat?: number | null; endReason?: string | null; guestId?: string | null } = {},
): Promise<boolean> {
  const finishing = patch.status === "finished";
  const res = await db
    .update(matches)
    .set({
      state: state as unknown as Record<string, unknown>,
      version: row.version + 1,
      updatedAt: new Date(),
      status: patch.status ?? row.status,
      winnerSeat: patch.winnerSeat !== undefined ? patch.winnerSeat : row.winnerSeat,
      endReason: patch.endReason !== undefined ? patch.endReason : row.endReason,
      guestId: patch.guestId !== undefined ? patch.guestId : row.guestId,
      finishedAt: finishing ? new Date() : row.finishedAt,
    })
    .where(and(eq(matches.id, row.id), eq(matches.version, row.version)))
    .returning({ id: matches.id });
  if (res.length === 0) return false;
  if (finishing) await finalizeMatch(row.id);
  return true;
}

/** Logs a match event for anti-cheat auditing. */
export async function logEvent(matchId: string, userId: string | null, seat: number | null, kind: string, payload: Record<string, unknown>) {
  await db.insert(matchEvents).values({ matchId, userId, seat, kind, payload });
}

export async function namesFor(row: MatchRow) {
  const ids = [row.hostId, row.guestId].filter(Boolean) as string[];
  const found = ids.length
    ? await db.select().from(users).where(inArray(users.id, ids))
    : [];
  const byId = new Map(found.map((u) => [u.id, u]));
  const host = byId.get(row.hostId);
  const guest = row.guestId ? byId.get(row.guestId) : undefined;
  const aiLevel = row.aiLevel;
  return {
    host: host ? { id: host.id, name: host.username, avatar: host.avatarSeed, picture: host.pictureUrl } : null,
    guest: row.isAi
      ? { id: "ai", name: AI_NAMES[aiLevel] ?? "AI", avatar: "ai", picture: null }
      : guest
        ? { id: guest.id, name: guest.username, avatar: guest.avatarSeed, picture: guest.pictureUrl }
        : null,
  };
}

/** Starts a fresh match state for the given mode. */
export function freshState(mode: GameMode, now: number): MatchState {
  return newMatchState(mode, now);
}

/**
 * Applies win/loss results exactly once (guarded by rewards_applied) for
 * completed matches: coins, rank points (ranked, human vs human only), stats,
 * streaks and highest breaks, plus season history snapshots.
 */
export async function finalizeMatch(matchId: string) {
  const found = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  const row = found[0];
  if (!row || row.status !== "finished" || row.rewardsApplied) return; // never double-reward
  const state = row.state as unknown as MatchState;
  const winner = row.winnerSeat;
  const hostId = row.hostId;
  const guestId = row.guestId;
  const season = row.season;
  const mode = row.mode as GameMode;
  const ranked = row.kind === "ranked" && !row.isAi;
  const humans: Array<{ seat: Seat; id: string }> = [{ seat: 0, id: hostId }];
  if (!row.isAi && guestId) humans.push({ seat: 1, id: guestId });

  await db.transaction(async (tx) => {
    // claim inside the transaction: a concurrent finalizer blocks here and then sees rewards_applied=true
    const claimed = await tx
      .update(matches)
      .set({ rewardsApplied: true })
      .where(and(eq(matches.id, matchId), eq(matches.rewardsApplied, false), eq(matches.status, "finished")))
      .returning({ id: matches.id });
    if (claimed.length === 0) return;
    for (const p of humans) {
      const won = winner === p.seat;
      const lost = winner !== null && winner !== undefined && winner !== -1 && !won;
      const opponentSeat: Seat = p.seat === 0 ? 1 : 0;
      const opponentId = row.isAi ? null : humans.find((h) => h.seat === opponentSeat)?.id ?? null;

      // rank rows
      await tx
        .insert(rankProfiles)
        .values({ userId: p.id, mode, season })
        .onConflictDoNothing();
      const [prof] = await tx
        .select()
        .from(rankProfiles)
        .where(and(eq(rankProfiles.userId, p.id), eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)))
        .for("update");

      let delta = 0;
      if (ranked && opponentId) {
        const oppProf = await tx
          .select({ points: rankProfiles.points })
          .from(rankProfiles)
          .where(and(eq(rankProfiles.userId, opponentId), eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)))
          .limit(1);
        const oppPoints = oppProf[0]?.points ?? 0;
        const since = new Date(Date.now() - 24 * 3600 * 1000);
        const farm = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(matches)
          .where(
            and(
              eq(matches.kind, "ranked"),
              eq(matches.status, "finished"),
              eq(matches.rewardsApplied, true),
              gte(matches.finishedAt, since),
              or(
                and(eq(matches.hostId, p.id), eq(matches.guestId, opponentId)),
                and(eq(matches.hostId, opponentId), eq(matches.guestId, p.id)),
              ),
              eq(matches.winnerSeat, p.seat),
            ),
          );
        const sameOppWins = farm[0]?.n ?? 0;
        if (won || lost) delta = ratingDelta(won, prof.points, oppPoints, sameOppWins);
      }

      const newPoints = Math.max(0, Math.min(MAX_POINTS, prof.points + delta));
      const bestBreak = Math.max(prof.highestBreak, state.highBreak?.[p.seat] ?? 0);
      const streak = won ? prof.currentStreak + 1 : lost ? 0 : prof.currentStreak;
      await tx
        .update(rankProfiles)
        .set({
          points: newPoints,
          highestPoints: Math.max(prof.highestPoints, newPoints),
          wins: prof.wins + (won ? 1 : 0),
          losses: prof.losses + (lost ? 1 : 0),
          currentStreak: streak,
          bestStreak: Math.max(prof.bestStreak, streak),
          highestBreak: bestBreak,
        })
        .where(and(eq(rankProfiles.userId, p.id), eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)));

      // coins: ranked > casual > AI, server-only amounts
      const coins = row.isAi
        ? won ? 40 : 10
        : ranked
          ? won ? 200 : 60
          : won ? 120 : 30;
      await tx
        .update(users)
        .set({ coins: sql`${users.coins} + ${coins}` })
        .where(eq(users.id, p.id));
      await tx.insert(coinLedger).values({ userId: p.id, delta: coins, reason: "match_reward", refId: matchId });
      await tx
        .update(rankProfiles)
        .set({ totalEarnings: sql`${rankProfiles.totalEarnings} + ${coins}` })
        .where(and(eq(rankProfiles.userId, p.id), eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)));

      await tx
        .insert(matchEvents)
        .values({ matchId, userId: p.id, seat: p.seat, kind: "result", payload: { won, lost, delta, coins, ranked, mode } });
    }
  });

  // season snapshots (updated on each finish, unique per user/mode/season)
  for (const p of humans) {
    const [prof] = await db
      .select()
      .from(rankProfiles)
      .where(and(eq(rankProfiles.userId, p.id), eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)))
      .limit(1);
    if (!prof) continue;
    await db
      .insert(seasonHistory)
      .values({ userId: p.id, season, mode, points: prof.points, wins: prof.wins, losses: prof.losses })
      .onConflictDoUpdate({
        target: [seasonHistory.userId, seasonHistory.mode, seasonHistory.season],
        set: { points: prof.points, wins: prof.wins, losses: prof.losses },
      });
  }
}

/** Public, viewer-specific projection of a match (no secrets). */
export function projectMatch(row: MatchRow, viewerId: string, names: Awaited<ReturnType<typeof namesFor>>, now: number) {
  const state = row.state as unknown as MatchState;
  const seat = seatOf(row, viewerId);
  const oppSeat: Seat = seat === 0 ? 1 : 0;
  const oppLastSeen = state.lastSeen?.[oppSeat] ?? now;
  const oppGone = row.isAi ? 0 : Math.max(0, now - oppLastSeen);
  const hostRank = rankInfo(0);
  void hostRank;
  return {
    id: row.id,
    mode: row.mode,
    kind: row.kind,
    status: row.status,
    roomCode: row.roomCode,
    isAi: row.isAi,
    aiLevel: row.aiLevel,
    version: row.version,
    seat,
    winnerSeat: row.winnerSeat,
    endReason: row.endReason,
    rewardsApplied: row.rewardsApplied,
    serverTime: now,
    players: { host: names.host, guest: names.guest },
    opponent: {
      connected: row.isAi ? true : oppGone < 15000,
      disconnectedMs: oppGone,
      canClaimForfeit: !row.isAi && row.status === "active" && oppGone > 60000,
      graceMs: 60000,
    },
    state,
  };
}

export function allowedMode(m: unknown): m is GameMode {
  return typeof m === "string" && (MODES as string[]).includes(m);
}

export { currentSeason, desc };
