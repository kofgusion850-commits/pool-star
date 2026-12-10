import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { coinLedger, matchEvents, rewardClaims, users } from "@/db/schema";
import { getCurrentUser } from "@/lib/server/auth";
import { logSecurity, readJson, requireJson, rateLimit } from "@/lib/server/security";
import { utcDateKey } from "@/lib/server/catalog";

export const dynamic = "force-dynamic";

const MISSIONS = [
  { key: "play3", title: "Play 3 matches", kind: "daily", target: 3, metric: "games", reward: 150 },
  { key: "win2", title: "Win 2 matches", kind: "daily", target: 2, metric: "wins", reward: 250 },
  { key: "first_win", title: "Win your first match", kind: "achievement", target: 1, metric: "wins_all", reward: 100 },
  { key: "first_ranked", title: "Play a ranked match", kind: "achievement", target: 1, metric: "ranked_all", reward: 300 },
] as const;

function dayStart(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Results of a user's completed matches (server-written events only). */
async function resultCounts(userId: string) {
  const since = dayStart();
  const rows = await db
    .select({ payload: matchEvents.payload, createdAt: matchEvents.createdAt, kind: matchEvents.kind })
    .from(matchEvents)
    .where(and(eq(matchEvents.userId, userId), eq(matchEvents.kind, "result")));
  let gamesToday = 0;
  let winsToday = 0;
  let winsAll = 0;
  for (const r of rows) {
    const p = r.payload as { won?: boolean };
    if (p.won) winsAll++;
    if (r.createdAt >= since) {
      gamesToday++;
      if (p.won) winsToday++;
    }
  }
  const ranked = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(matchEvents)
    .where(and(eq(matchEvents.userId, userId), eq(matchEvents.kind, "result"), sql`${matchEvents.payload}->>'ranked' = 'true'`));
  return { gamesToday, winsToday, winsAll, rankedAll: ranked[0]?.n ?? 0 };
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in first" }, { status: 401 });
  const counts = await resultCounts(user.id);
  const today = utcDateKey();
  const claimed = await db.select({ k: rewardClaims.rewardKey }).from(rewardClaims).where(eq(rewardClaims.userId, user.id));
  const claimedSet = new Set(claimed.map((c) => c.k));
  const missions = MISSIONS.map((m) => {
    const progress =
      m.metric === "games" ? counts.gamesToday
        : m.metric === "wins" ? counts.winsToday
          : m.metric === "wins_all" ? counts.winsAll
            : counts.rankedAll;
    const key = m.kind === "daily" ? `mission:${m.key}:${today}` : `ach:${m.key}`;
    return { key: m.key, rewardKey: key, title: m.title, kind: m.kind, target: m.target, progress: Math.min(progress, m.target), reward: m.reward, claimed: claimedSet.has(key), complete: progress >= m.target };
  });
  return Response.json({
    today,
    dailyClaimed: user.lastDailyClaim === today,
    loginStreak: user.loginStreak,
    dailyReward: dailyRewardFor(user.loginStreak + (user.lastDailyClaim === yesterdayKey() ? 1 : 1)),
    missions,
  });
}

function yesterdayKey() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return utcDateKey(d);
}

function dailyRewardFor(streak: number) {
  return 100 + Math.min(streak, 7) * 50;
}

/**
 * Claims are idempotent: every reward has a unique key per user
 * (rewardClaims unique index) and the coin credit happens in the same transaction.
 */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!requireJson(req)) return Response.json({ error: "Invalid request type" }, { status: 415 });
  if (!rateLimit(`rewards:${user.id}`, 20, 60_000)) return Response.json({ error: "Slow down" }, { status: 429 });
  const body = await readJson<{ action?: unknown; key?: unknown }>(req);
  if (!body) return Response.json({ error: "Bad request" }, { status: 400 });

  if (body.action === "daily") {
    const today = utcDateKey();
    try {
      const result = await db.transaction(async (tx) => {
        const yest = yesterdayKey();
        const [u] = await tx.select().from(users).where(eq(users.id, user.id)).for("update").limit(1);
        if (u.lastDailyClaim === today) throw new Error("ALREADY");
        const streak = u.lastDailyClaim === yest ? u.loginStreak + 1 : 1;
        const reward = dailyRewardFor(streak);
        await tx.insert(rewardClaims).values({ userId: user.id, rewardKey: `daily:${today}` });
        await tx
          .update(users)
          .set({ coins: sql`${users.coins} + ${reward}`, lastDailyClaim: today, loginStreak: streak })
          .where(eq(users.id, user.id));
        await tx.insert(coinLedger).values({ userId: user.id, delta: reward, reason: "daily_login", refId: today });
        return { reward, streak };
      });
      return Response.json({ ok: true, ...result });
    } catch (e) {
      if (e instanceof Error && e.message === "ALREADY") {
        return Response.json({ error: "Daily reward already claimed today" }, { status: 409 });
      }
      return Response.json({ error: "Could not claim reward" }, { status: 409 });
    }
  }

  if (body.action === "mission" && typeof body.key === "string") {
    const m = MISSIONS.find((x) => x.key === body.key);
    if (!m) return Response.json({ error: "Unknown mission" }, { status: 400 });
    const counts = await resultCounts(user.id);
    const progress =
      m.metric === "games" ? counts.gamesToday
        : m.metric === "wins" ? counts.winsToday
          : m.metric === "wins_all" ? counts.winsAll
            : counts.rankedAll;
    if (progress < m.target) return Response.json({ error: "Mission not complete yet" }, { status: 400 });
    const rewardKey = m.kind === "daily" ? `mission:${m.key}:${utcDateKey()}` : `ach:${m.key}`;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(rewardClaims).values({ userId: user.id, rewardKey });
        await tx.update(users).set({ coins: sql`${users.coins} + ${m.reward}` }).where(eq(users.id, user.id));
        await tx.insert(coinLedger).values({ userId: user.id, delta: m.reward, reason: "mission", refId: rewardKey });
      });
    } catch {
      await logSecurity("duplicate_reward_attempt", { userId: user.id, detail: { rewardKey } });
      return Response.json({ error: "Reward already claimed" }, { status: 409 });
    }
    return Response.json({ ok: true, reward: m.reward });
  }

  return Response.json({ error: "Unknown action" }, { status: 400 });
}

// keep the import used for typed range queries in future expansions
void gte;
