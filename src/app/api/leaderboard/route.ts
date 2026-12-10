import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { rankProfiles, users } from "@/db/schema";
import { currentSeason, rankInfo } from "@/game/engine/ranking";
import { MODES } from "@/lib/server/matches";

export const dynamic = "force-dynamic";

/** Season leaderboard per mode (top 50), read-only. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const requested = url.searchParams.get("mode") ?? "pool8";
  const mode = (MODES as string[]).includes(requested) ? requested : "pool8";
  const season = currentSeason();
  const rows = await db
    .select({
      name: users.username,
      avatar: users.avatarSeed,
      picture: users.pictureUrl,
      points: rankProfiles.points,
      wins: rankProfiles.wins,
      losses: rankProfiles.losses,
      bestStreak: rankProfiles.bestStreak,
      highestBreak: rankProfiles.highestBreak,
    })
    .from(rankProfiles)
    .innerJoin(users, eq(users.id, rankProfiles.userId))
    .where(and(eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)))
    .orderBy(desc(rankProfiles.points), desc(rankProfiles.wins))
    .limit(50);
  return Response.json({
    mode,
    season,
    entries: rows.map((r, i) => ({ position: i + 1, ...r, rank: rankInfo(r.points) })),
  });
}
