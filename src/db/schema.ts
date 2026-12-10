import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: varchar("username", { length: 24 }).notNull(),
    avatarSeed: varchar("avatar_seed", { length: 64 }).notNull(),
    googleSub: varchar("google_sub", { length: 255 }),
    email: varchar("email", { length: 320 }),
    pictureUrl: text("picture_url"),
    isGuest: boolean("is_guest").notNull().default(true),
    coins: integer("coins").notNull().default(500),
    gems: integer("gems").notNull().default(0),
    loginStreak: integer("login_streak").notNull().default(0),
    lastDailyClaim: varchar("last_daily_claim", { length: 10 }),
    appearance: jsonb("appearance").$type<Record<string, string>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("users_username_uq").on(t.username),
    uniqueIndex("users_google_sub_uq").on(t.googleSub),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    tokenHash: varchar("token_hash", { length: 64 }).primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const rankProfiles = pgTable(
  "rank_profiles",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    mode: varchar("mode", { length: 16 }).notNull(), // pool8 | pool9 | snooker
    season: varchar("season", { length: 16 }).notNull(),
    points: integer("points").notNull().default(0),
    highestPoints: integer("highest_points").notNull().default(0),
    wins: integer("wins").notNull().default(0),
    losses: integer("losses").notNull().default(0),
    currentStreak: integer("current_streak").notNull().default(0),
    bestStreak: integer("best_streak").notNull().default(0),
    highestBreak: integer("highest_break").notNull().default(0),
    totalEarnings: integer("total_earnings").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.mode, t.season] })],
);

export const seasonHistory = pgTable(
  "season_history",
  {
    id: serial("id").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    season: varchar("season", { length: 16 }).notNull(),
    mode: varchar("mode", { length: 16 }).notNull(),
    points: integer("points").notNull(),
    wins: integer("wins").notNull(),
    losses: integer("losses").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("season_history_uq").on(t.userId, t.mode, t.season)],
);

export const matches = pgTable(
  "matches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mode: varchar("mode", { length: 16 }).notNull(),
    kind: varchar("kind", { length: 16 }).notNull(), // casual | ranked | private
    status: varchar("status", { length: 16 }).notNull(), // waiting | active | finished
    roomCode: varchar("room_code", { length: 8 }),
    hostId: uuid("host_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    guestId: uuid("guest_id").references(() => users.id, { onDelete: "set null" }),
    isAi: boolean("is_ai").notNull().default(false),
    aiLevel: integer("ai_level").notNull().default(0),
    state: jsonb("state").notNull(),
    version: integer("version").notNull().default(0),
    winnerSeat: integer("winner_seat"),
    endReason: varchar("end_reason", { length: 64 }),
    rewardsApplied: boolean("rewards_applied").notNull().default(false),
    season: varchar("season", { length: 16 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("matches_queue_idx").on(t.status, t.kind, t.mode),
    uniqueIndex("matches_room_code_uq").on(t.roomCode),
  ],
);

export const matchEvents = pgTable(
  "match_events",
  {
    id: serial("id").primaryKey(),
    matchId: uuid("match_id").notNull().references(() => matches.id, { onDelete: "cascade" }),
    userId: uuid("user_id"),
    seat: integer("seat"),
    kind: varchar("kind", { length: 32 }).notNull(),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("match_events_match_idx").on(t.matchId)],
);

export const shopItems = pgTable("shop_items", {
  code: varchar("code", { length: 64 }).primaryKey(),
  category: varchar("category", { length: 32 }).notNull(),
  name: varchar("name", { length: 80 }).notNull(),
  description: text("description").notNull(),
  rarity: varchar("rarity", { length: 16 }).notNull(),
  priceCoins: integer("price_coins").notNull(),
  limited: boolean("limited").notNull().default(false),
  active: boolean("active").notNull().default(true),
  stats: jsonb("stats").$type<Record<string, string | number>>().notNull().default({}),
});

export const userItems = pgTable(
  "user_items",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    itemCode: varchar("item_code", { length: 64 }).notNull().references(() => shopItems.code),
    equipped: boolean("equipped").notNull().default(false),
    acquiredAt: timestamp("acquired_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemCode] })],
);

export const purchases = pgTable(
  "purchases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    itemCode: varchar("item_code", { length: 64 }).notNull(),
    priceCharged: integer("price_charged").notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("purchases_idem_uq").on(t.userId, t.idempotencyKey)],
);

export const coinLedger = pgTable("coin_ledger", {
  id: serial("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  delta: integer("delta").notNull(),
  reason: varchar("reason", { length: 64 }).notNull(),
  refId: varchar("ref_id", { length: 128 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rewardClaims = pgTable(
  "reward_claims",
  {
    id: serial("id").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    rewardKey: varchar("reward_key", { length: 128 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("reward_claims_uq").on(t.userId, t.rewardKey)],
);

export const securityLog = pgTable("security_log", {
  id: serial("id").primaryKey(),
  userId: uuid("user_id"),
  ip: varchar("ip", { length: 64 }),
  event: varchar("event", { length: 64 }).notNull(),
  detail: jsonb("detail").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
