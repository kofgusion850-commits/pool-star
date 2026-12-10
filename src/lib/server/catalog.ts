import { db } from "@/db";
import { shopItems, userItems, users } from "@/db/schema";
import { sql } from "drizzle-orm";

export type ShopCategory =
  | "cue"
  | "cloth"
  | "pocket"
  | "shirt"
  | "trousers"
  | "shoes"
  | "hair"
  | "frame"
  | "emote"
  | "sticker";

export const SHOP_CATEGORIES: ShopCategory[] = [
  "cue",
  "cloth",
  "pocket",
  "shirt",
  "trousers",
  "shoes",
  "hair",
  "frame",
  "emote",
  "sticker",
];

export interface CatalogItem {
  code: string;
  category: ShopCategory;
  name: string;
  description: string;
  rarity: "common" | "uncommon" | "rare" | "epic" | "legendary" | "limited";
  priceCoins: number;
  limited?: boolean;
  stats?: Record<string, string | number>;
}

/** Original catalogue. Cue stats are cosmetic only: physics is identical for every cue. */
export const CATALOG: CatalogItem[] = [
  { code: "cue_maple_basic", category: "cue", name: "Maple Basic", description: "Standard maple shaft with a clean finish.", rarity: "common", priceCoins: 0, stats: { physics: "standard" } },
  { code: "cue_ebony_pro", category: "cue", name: "Ebony Pro", description: "Dark ebony shaft with ivory rings.", rarity: "uncommon", priceCoins: 800, stats: { physics: "standard" } },
  { code: "cue_carbon_pro", category: "cue", name: "Carbon Pro", description: "Matte carbon-look shaft with red wrap.", rarity: "uncommon", priceCoins: 1200, stats: { physics: "standard" } },
  { code: "cue_rosewood_premium", category: "cue", name: "Rosewood Premium", description: "Rosewood with brass joint and inlaid dots.", rarity: "rare", priceCoins: 3000, stats: { physics: "standard" } },
  { code: "cue_snooker_classic", category: "cue", name: "Snooker Classic", description: "Slim snooker cue with a long tip profile.", rarity: "rare", priceCoins: 2500, stats: { physics: "standard", mode: "snooker" } },
  { code: "cue_gold_legend", category: "cue", name: "Gold Legend", description: "Gilded legendary finish with engraved grip.", rarity: "legendary", priceCoins: 9000, stats: { physics: "standard" } },
  { code: "cue_aurora_limited", category: "cue", name: "Aurora (Limited)", description: "Limited edition shimmering cue. Available for a limited time.", rarity: "limited", priceCoins: 6000, limited: true, stats: { physics: "standard" } },
  { code: "cloth_emerald", category: "cloth", name: "Emerald Classic", description: "Traditional tournament green baize.", rarity: "common", priceCoins: 0 },
  { code: "cloth_royal_blue", category: "cloth", name: "Royal Blue", description: "Deep blue cloth with a satin sheen.", rarity: "uncommon", priceCoins: 1500 },
  { code: "cloth_burgundy", category: "cloth", name: "Burgundy Club", description: "Wine-red cloth for a private-club look.", rarity: "rare", priceCoins: 2200 },
  { code: "cloth_midnight", category: "cloth", name: "Midnight Velvet", description: "Near-black velvet cloth.", rarity: "epic", priceCoins: 4500 },
  { code: "pocket_classic", category: "pocket", name: "Classic Leather", description: "Standard leather pocket liners.", rarity: "common", priceCoins: 0 },
  { code: "pocket_chrome", category: "pocket", name: "Chrome Rim", description: "Polished chrome pocket rims.", rarity: "uncommon", priceCoins: 1000 },
  { code: "pocket_walnut", category: "pocket", name: "Walnut Inlay", description: "Walnut frames with brass caps.", rarity: "rare", priceCoins: 2400 },
  { code: "shirt_white_classic", category: "shirt", name: "White Club Shirt", description: "Breathable cotton shirt.", rarity: "common", priceCoins: 0 },
  { code: "shirt_polo_red", category: "shirt", name: "Red Polo", description: "Classic polo with ribbed collar.", rarity: "common", priceCoins: 500 },
  { code: "shirt_waistcoat_navy", category: "shirt", name: "Navy Waistcoat", description: "Tailored waistcoat with brass buttons.", rarity: "uncommon", priceCoins: 900 },
  { code: "shirt_jacket_charcoal", category: "shirt", name: "Charcoal Blazer", description: "Tailored blazer with lapel stitching.", rarity: "rare", priceCoins: 2200 },
  { code: "trousers_black_classic", category: "trousers", name: "Black Trousers", description: "Straight-cut competition trousers.", rarity: "common", priceCoins: 0 },
  { code: "trousers_grey_slim", category: "trousers", name: "Grey Slim Chinos", description: "Slim-fit chinos.", rarity: "uncommon", priceCoins: 700 },
  { code: "shoes_sneaker_white", category: "shoes", name: "White Sneakers", description: "Everyday leather-look sneakers.", rarity: "common", priceCoins: 600 },
  { code: "shoes_oxford_brown", category: "shoes", name: "Brown Oxfords", description: "Polished brown Oxford shoes.", rarity: "rare", priceCoins: 1500 },
  { code: "hair_short_classic", category: "hair", name: "Short Classic", description: "Neat short cut.", rarity: "common", priceCoins: 0 },
  { code: "hair_wavy_medium", category: "hair", name: "Medium Wave", description: "Medium-length wavy style.", rarity: "uncommon", priceCoins: 800 },
  { code: "hair_curly_fade", category: "hair", name: "Curly Fade", description: "Curly top with a clean fade.", rarity: "uncommon", priceCoins: 800 },
  { code: "hair_long_sleek", category: "hair", name: "Long Sleek", description: "Long sleek style.", rarity: "rare", priceCoins: 1200 },
  { code: "frame_bronze", category: "frame", name: "Bronze Frame", description: "Profile frame.", rarity: "common", priceCoins: 300 },
  { code: "frame_silver", category: "frame", name: "Silver Frame", description: "Profile frame.", rarity: "uncommon", priceCoins: 800 },
  { code: "frame_gold", category: "frame", name: "Gold Frame", description: "Profile frame.", rarity: "rare", priceCoins: 2000 },
  { code: "emote_wave", category: "emote", name: "Friendly Wave", description: "Opponent-visible emote.", rarity: "common", priceCoins: 400 },
  { code: "emote_celebrate", category: "emote", name: "Victory Cheer", description: "Celebration emote.", rarity: "uncommon", priceCoins: 1200 },
  { code: "sticker_chalk_star", category: "sticker", name: "Chalk Star", description: "Chat sticker.", rarity: "common", priceCoins: 200 },
];

let seeded = false;

/** Inserts catalogue rows once per process (idempotent). */
export async function ensureCatalog() {
  if (seeded) return;
  for (const item of CATALOG) {
    await db
      .insert(shopItems)
      .values({
        code: item.code,
        category: item.category,
        name: item.name,
        description: item.description,
        rarity: item.rarity,
        priceCoins: item.priceCoins,
        limited: item.limited ?? false,
        stats: item.stats ?? {},
        active: true,
      })
      .onConflictDoUpdate({
        target: shopItems.code,
        set: {
          name: item.name,
          description: item.description,
          rarity: item.rarity,
          priceCoins: item.priceCoins,
          limited: item.limited ?? false,
          stats: item.stats ?? {},
        },
      });
  }
  seeded = true;
}

/** Grants all free (0 coin) items to a user. Idempotent. */
export async function grantFreeItems(userId: string) {
  const free = CATALOG.filter((i) => i.priceCoins === 0);
  for (const item of free) {
    await db
      .insert(userItems)
      .values({ userId, itemCode: item.code, equipped: false })
      .onConflictDoNothing();
  }
  const defaults: Record<string, string> = {
    cue: "cue_maple_basic",
    cloth: "cloth_emerald",
    pocket: "pocket_classic",
    shirt: "shirt_white_classic",
    trousers: "trousers_black_classic",
    hair: "hair_short_classic",
  };
  await db
    .update(users)
    .set({ appearance: defaults })
    .where(sql`${users.id} = ${userId} and ${users.appearance} = '{}'::jsonb`);
  for (const code of Object.values(defaults)) {
    await db
      .update(userItems)
      .set({ equipped: true })
      .where(sql`${userItems.userId} = ${userId} and ${userItems.itemCode} = ${code}`);
  }
}

/** Deterministic daily rotation: 4 featured paid items per UTC day. */
export function dailyFeatured(dateKey: string): string[] {
  const paid = CATALOG.filter((i) => i.priceCoins > 0 && !i.limited);
  let seed = 0;
  for (const ch of dateKey) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const picked: string[] = [];
  let guard = 0;
  while (picked.length < 4 && guard++ < 200) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const item = paid[seed % paid.length];
    if (!picked.includes(item.code)) picked.push(item.code);
  }
  return picked;
}

export function utcDateKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}
