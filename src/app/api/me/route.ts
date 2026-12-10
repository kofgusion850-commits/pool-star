import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { rankProfiles, shopItems, users, userItems } from "@/db/schema";
import { getCurrentUser } from "@/lib/server/auth";
import { clientIp, filterProfanity, isValidUsername, logSecurity, readJson, requireJson, rateLimit, sanitizeText } from "@/lib/server/security";
import { currentSeason, rankInfo } from "@/game/engine/ranking";
import { MODES } from "@/lib/server/matches";
import { SHOP_CATEGORIES, utcDateKey } from "@/lib/server/catalog";

export const dynamic = "force-dynamic";

function publicUser(u: typeof users.$inferSelect) {
  return {
    id: u.id,
    username: u.username,
    avatar: u.avatarSeed,
    picture: u.pictureUrl,
    isGuest: u.isGuest,
    linkedGoogle: !!u.googleSub,
    coins: u.coins,
    gems: u.gems,
    loginStreak: u.loginStreak,
    dailyClaimedToday: u.lastDailyClaim === utcDateKey(),
    appearance: u.appearance,
  };
}

/** Returns the logged-in player's profile, ranks, inventory and rewards status. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ user: null }, { status: 200 });
  const season = currentSeason();
  const profiles = await db
    .select()
    .from(rankProfiles)
    .where(and(eq(rankProfiles.userId, user.id), eq(rankProfiles.season, season)));
  const byMode = Object.fromEntries(
    MODES.map((m) => {
      const p = profiles.find((x) => x.mode === m);
      const points = p?.points ?? 0;
      return [
        m,
        {
          ...rankInfo(points),
          wins: p?.wins ?? 0,
          losses: p?.losses ?? 0,
          currentStreak: p?.currentStreak ?? 0,
          bestStreak: p?.bestStreak ?? 0,
          highestBreak: p?.highestBreak ?? 0,
          highestPoints: p?.highestPoints ?? 0,
          totalEarnings: p?.totalEarnings ?? 0,
        },
      ];
    }),
  );
  const inventory = await db
    .select({ code: userItems.itemCode, equipped: userItems.equipped, name: shopItems.name, category: shopItems.category, rarity: shopItems.rarity })
    .from(userItems)
    .innerJoin(shopItems, eq(shopItems.code, userItems.itemCode))
    .where(eq(userItems.userId, user.id));
  return Response.json({
    user: publicUser(user),
    season,
    ranks: byMode,
    inventory,
    categories: SHOP_CATEGORIES,
  });
}

/** Profile customisation: username and equipped appearance (owned items only). */
export async function PATCH(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!requireJson(req)) return Response.json({ error: "Invalid request type" }, { status: 415 });
  if (!rateLimit(`me:${user.id}`, 20, 60_000)) return Response.json({ error: "Slow down" }, { status: 429 });
  const body = await readJson<{ username?: unknown }>(req);
  if (!body) return Response.json({ error: "Bad request" }, { status: 400 });
  if (typeof body.username === "string") {
    const clean = sanitizeText(body.username, 24);
    const { text, flagged } = filterProfanity(clean);
    if (!isValidUsername(clean) || flagged) {
      return Response.json({ error: "Username must be 3-24 letters, numbers, spaces or _ . -" }, { status: 400 });
    }
    try {
      await db.update(users).set({ username: text }).where(eq(users.id, user.id));
    } catch {
      return Response.json({ error: "That username is taken" }, { status: 409 });
    }
  }
  const fresh = await getCurrentUser();
  return Response.json({ ok: true, user: fresh ? publicUser(fresh) : null, ip: clientIp(req) });
}

