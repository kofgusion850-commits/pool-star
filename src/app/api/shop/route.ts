import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { coinLedger, purchases, shopItems, users, userItems } from "@/db/schema";
import { getCurrentUser } from "@/lib/server/auth";
import { clientIp, logSecurity, readJson, requireJson, rateLimit } from "@/lib/server/security";
import { dailyFeatured, ensureCatalog, utcDateKey, SHOP_CATEGORIES } from "@/lib/server/catalog";

export const dynamic = "force-dynamic";

/** Catalogue with owned / equipped status and the daily rotation. */
export async function GET() {
  await ensureCatalog();
  const items = await db.select().from(shopItems).where(eq(shopItems.active, true));
  const user = await getCurrentUser();
  const owned = user
    ? await db.select().from(userItems).where(eq(userItems.userId, user.id))
    : [];
  const ownedMap = new Map(owned.map((o) => [o.itemCode, o]));
  const today = utcDateKey();
  return Response.json({
    categories: SHOP_CATEGORIES,
    today,
    featured: dailyFeatured(today),
    coins: user?.coins ?? null,
    items: items.map((i) => ({
      code: i.code,
      category: i.category,
      name: i.name,
      description: i.description,
      rarity: i.rarity,
      priceCoins: i.priceCoins,
      limited: i.limited,
      stats: i.stats,
      owned: ownedMap.has(i.code),
      equipped: ownedMap.get(i.code)?.equipped ?? false,
    })),
  });
}

type Action =
  | { action: "buy"; code?: unknown; idempotencyKey?: unknown }
  | { action: "equip"; code?: unknown; equipped?: unknown };

/**
 * Purchases and equips are server-authoritative: prices come from the database,
 * balances are checked inside a transaction, and an idempotency key prevents
 * duplicate charges from retried requests.
 */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in to use the shop" }, { status: 401 });
  if (!requireJson(req)) return Response.json({ error: "Invalid request type" }, { status: 415 });
  const ip = clientIp(req);
  if (!rateLimit(`shop:${user.id}`, 15, 60_000)) {
    return Response.json({ error: "Too many shop requests" }, { status: 429 });
  }
  const body = await readJson<Action>(req);
  if (!body || typeof body.code !== "string" || body.code.length > 64) {
    return Response.json({ error: "Invalid item" }, { status: 400 });
  }
  const [item] = await db.select().from(shopItems).where(eq(shopItems.code, body.code)).limit(1);
  if (!item || !item.active) return Response.json({ error: "Item not available" }, { status: 404 });

  if (body.action === "buy") {
    const key = typeof body.idempotencyKey === "string" ? body.idempotencyKey.slice(0, 64) : "";
    if (key.length < 8) return Response.json({ error: "Missing idempotency key" }, { status: 400 });
    if (item.priceCoins <= 0) return Response.json({ error: "This item is free and granted automatically" }, { status: 400 });
    try {
      const result = await db.transaction(async (tx) => {
        const prior = await tx
          .select()
          .from(purchases)
          .where(and(eq(purchases.userId, user.id), eq(purchases.idempotencyKey, key)))
          .limit(1);
        if (prior.length) return { replay: true as const };
        const already = await tx
          .select()
          .from(userItems)
          .where(and(eq(userItems.userId, user.id), eq(userItems.itemCode, item.code)))
          .limit(1);
        if (already.length) return { owned: true as const };
        // atomic debit: only succeeds when balance covers the server-side price
        const debited = await tx
          .update(users)
          .set({ coins: sql`${users.coins} - ${item.priceCoins}` })
          .where(and(eq(users.id, user.id), gte(users.coins, item.priceCoins)))
          .returning({ coins: users.coins });
        if (!debited.length) throw new Error("INSUFFICIENT");
        await tx.insert(userItems).values({ userId: user.id, itemCode: item.code, equipped: false });
        await tx.insert(purchases).values({
          userId: user.id,
          itemCode: item.code,
          priceCharged: item.priceCoins,
          idempotencyKey: key,
        });
        await tx.insert(coinLedger).values({ userId: user.id, delta: -item.priceCoins, reason: "shop_purchase", refId: item.code });
        return { ok: true as const, coins: debited[0].coins };
      });
      if ("owned" in result) return Response.json({ error: "You already own this item" }, { status: 409 });
      return Response.json({ ok: true, replay: "replay" in result, coins: "coins" in result ? result.coins : undefined });
    } catch (e) {
      if (e instanceof Error && e.message === "INSUFFICIENT") {
        return Response.json({ error: "Not enough coins" }, { status: 402 });
      }
      await logSecurity("shop_error", { userId: user.id, ip, detail: { code: item.code } });
      return Response.json({ error: "Purchase failed" }, { status: 500 });
    }
  }

  if (body.action === "equip") {
    const equip = body.equipped !== false;
    const [own] = await db
      .select()
      .from(userItems)
      .where(and(eq(userItems.userId, user.id), eq(userItems.itemCode, item.code)))
      .limit(1);
    if (!own) return Response.json({ error: "You do not own this item" }, { status: 403 });
    await db.transaction(async (tx) => {
      // one equipped item per category
      const sameCat = await tx
        .select({ code: shopItems.code })
        .from(shopItems)
        .where(eq(shopItems.category, item.category));
      for (const s of sameCat) {
        await tx
          .update(userItems)
          .set({ equipped: false })
          .where(and(eq(userItems.userId, user.id), eq(userItems.itemCode, s.code)));
      }
      await tx
        .update(userItems)
        .set({ equipped: equip })
        .where(and(eq(userItems.userId, user.id), eq(userItems.itemCode, item.code)));
      const [u] = await tx.select({ a: users.appearance }).from(users).where(eq(users.id, user.id)).limit(1);
      const appearance = { ...(u?.a ?? {}) } as Record<string, string>;
      if (equip) appearance[item.category] = item.code;
      else delete appearance[item.category];
      await tx.update(users).set({ appearance }).where(eq(users.id, user.id));
    });
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Unknown action" }, { status: 400 });
}
