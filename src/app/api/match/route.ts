import { randomInt } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne, or, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { matches, rankProfiles } from "@/db/schema";
import { getCurrentUser } from "@/lib/server/auth";
import { clientIp, logSecurity, readJson, requireJson, rateLimit } from "@/lib/server/security";
import { allowedMode, freshState, loadMatch } from "@/lib/server/matches";
import { currentSeason } from "@/game/engine/ranking";
import { GameMode } from "@/game/engine/rules";

export const dynamic = "force-dynamic";

const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const WAIT_EXPIRY_MS = 10 * 60 * 1000;

function roomCode(): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += ROOM_ALPHABET[randomInt(ROOM_ALPHABET.length)];
  return s;
}

/** The player's current waiting/active match, used to resume after reconnecting. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return Response.json({ match: null }, { status: 200 });
  const rows = await db
    .select({ id: matches.id, status: matches.status })
    .from(matches)
    .where(and(or(eq(matches.hostId, me.id), eq(matches.guestId, me.id)), inArray(matches.status, ["waiting", "active"])))
    .orderBy(desc(matches.createdAt))
    .limit(1);
  return Response.json({ match: rows[0] ?? null });
}

async function playerRatingPoints(userId: string, mode: GameMode): Promise<number> {
  const [p] = await db
    .select({ points: rankProfiles.points })
    .from(rankProfiles)
    .where(and(eq(rankProfiles.userId, userId), eq(rankProfiles.mode, mode), eq(rankProfiles.season, currentSeason())))
    .limit(1);
  return p?.points ?? 0;
}

type Action =
  | { action: "queue"; mode?: unknown; kind?: unknown }
  | { action: "private"; mode?: unknown }
  | { action: "join"; code?: unknown }
  | { action: "rematch"; matchId?: unknown };

export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return Response.json({ error: "Sign in to play online" }, { status: 401 });
  if (!requireJson(req)) return Response.json({ error: "Invalid request type" }, { status: 415 });
  if (!rateLimit(`match-create:${me.id}`, 12, 60_000)) {
    return Response.json({ error: "Too many matchmaking requests" }, { status: 429 });
  }
  const body = await readJson<Action>(req);
  if (!body) return Response.json({ error: "Bad request" }, { status: 400 });
  const now = Date.now();

  // housekeeping: expire stale waiting rooms
  await db
    .update(matches)
    .set({ status: "cancelled" })
    .where(and(eq(matches.status, "waiting"), lt(matches.createdAt, new Date(now - WAIT_EXPIRY_MS))));

  // a player may only be in one open match at a time
  const open = await db
    .select({ id: matches.id, status: matches.status })
    .from(matches)
    .where(and(or(eq(matches.hostId, me.id), eq(matches.guestId, me.id)), inArray(matches.status, ["waiting", "active"])))
    .limit(1);
  if (open.length && body.action !== "join") {
    return Response.json({ matchId: open[0].id, status: open[0].status, existing: true });
  }

  if (body.action === "queue") {
    if (!allowedMode(body.mode)) return Response.json({ error: "Unknown game mode" }, { status: 400 });
    const mode = body.mode;
    const kind = body.kind === "ranked" ? "ranked" : body.kind === "casual" ? "casual" : null;
    if (!kind) return Response.json({ error: "Choose casual or ranked" }, { status: 400 });
    const season = currentSeason();
    const myPoints = kind === "ranked" ? await playerRatingPoints(me.id, mode) : 0;

    const joined = await db.transaction(async (tx) => {
      const candidates = await tx
        .select()
        .from(matches)
        .where(
          and(
            eq(matches.status, "waiting"),
            eq(matches.kind, kind),
            eq(matches.mode, mode),
            eq(matches.isAi, false),
            isNull(matches.roomCode),
            ne(matches.hostId, me.id),
          ),
        )
        .orderBy(asc(matches.createdAt))
        .limit(12)
        .for("update", { skipLocked: true });
      if (candidates.length === 0) return null;
      // ranked: prefer the opponent with the closest rating; casual: first come
      let pick = candidates[0];
      if (kind === "ranked" && candidates.length > 1) {
        const pts = await tx
          .select({ userId: rankProfiles.userId, points: rankProfiles.points })
          .from(rankProfiles)
          .where(and(inArray(rankProfiles.userId, candidates.map((c) => c.hostId)), eq(rankProfiles.mode, mode), eq(rankProfiles.season, season)));
        const map = new Map(pts.map((p) => [p.userId, p.points]));
        pick = candidates
          .slice()
          .sort((a, b) => Math.abs((map.get(a.hostId) ?? 0) - myPoints) - Math.abs((map.get(b.hostId) ?? 0) - myPoints))[0];
      }
      const state = freshState(mode, now);
      const [row] = await tx
        .update(matches)
        .set({
          guestId: me.id,
          status: "active",
          state: state as unknown as Record<string, unknown>,
          version: sql`${matches.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(matches.id, pick.id), eq(matches.status, "waiting")))
        .returning({ id: matches.id });
      return row ?? null;
    });
    if (joined) return Response.json({ matchId: joined.id, status: "active", joined: true });

    const [created] = await db
      .insert(matches)
      .values({
        mode,
        kind,
        status: "waiting",
        hostId: me.id,
        state: freshState(mode, now) as unknown as Record<string, unknown>,
        season,
      })
      .returning({ id: matches.id });
    return Response.json({ matchId: created.id, status: "waiting", joined: false });
  }

  if (body.action === "private") {
    if (!allowedMode(body.mode)) return Response.json({ error: "Unknown game mode" }, { status: 400 });
    const mode = body.mode;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const [created] = await db
          .insert(matches)
          .values({
            mode,
            kind: "private",
            status: "waiting",
            roomCode: roomCode(),
            hostId: me.id,
            state: freshState(mode, now) as unknown as Record<string, unknown>,
            season: currentSeason(),
          })
          .returning({ id: matches.id, roomCode: matches.roomCode });
        return Response.json({ matchId: created.id, code: created.roomCode, status: "waiting" });
      } catch {
        // code collision: retry
      }
    }
    return Response.json({ error: "Could not create room" }, { status: 500 });
  }

  if (body.action === "join") {
    const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]{6}$/.test(code)) return Response.json({ error: "Enter a 6-character room code" }, { status: 400 });
    const [room] = await db.select().from(matches).where(eq(matches.roomCode, code)).limit(1);
    if (!room || room.status !== "waiting") return Response.json({ error: "Room not found or already started" }, { status: 404 });
    if (room.hostId === me.id) return Response.json({ matchId: room.id, status: "waiting" });
    const [joined] = await db
      .update(matches)
      .set({ guestId: me.id, status: "active", version: sql`${matches.version} + 1`, updatedAt: new Date() })
      .where(and(eq(matches.id, room.id), eq(matches.status, "waiting")))
      .returning({ id: matches.id });
    if (!joined) return Response.json({ error: "Room was just filled" }, { status: 409 });
    return Response.json({ matchId: joined.id, status: "active", joined: true, mode: room.mode });
  }

  if (body.action === "rematch") {
    const prev = typeof body.matchId === "string" ? await loadMatch(body.matchId) : null;
    if (!prev || prev.status !== "finished" || (prev.hostId !== me.id && prev.guestId !== me.id)) {
      return Response.json({ error: "Rematch unavailable" }, { status: 400 });
    }
    const mode = prev.mode as GameMode;
    const [created] = await db
      .insert(matches)
      .values({
        mode,
        kind: "private",
        status: "waiting",
        roomCode: roomCode(),
        hostId: me.id,
        state: freshState(mode, now) as unknown as Record<string, unknown>,
        season: currentSeason(),
      })
      .returning({ id: matches.id, roomCode: matches.roomCode });
    await logSecurity("rematch_room", { userId: me.id, ip: clientIp(req), detail: { from: prev.id } });
    return Response.json({ matchId: created.id, code: created.roomCode, status: "waiting" });
  }

  return Response.json({ error: "Unknown action" }, { status: 400 });
}
