import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { matches, rankProfiles } from "@/db/schema";
import { getCurrentUser } from "@/lib/server/auth";
import { clientIp, filterProfanity, logSecurity, readJson, requireJson, rateLimit, sanitizeText } from "@/lib/server/security";
import { loadMatch, logEvent, MatchRow, namesFor, projectMatch, saveMatch, seatOf } from "@/lib/server/matches";
import { applyShot, applyTimeout, defaultPlacement, MatchState, Seat, ShotRequest, validateShotInput } from "@/game/engine/rules";
import { chooseAIShot } from "@/game/engine/ai";
import { currentSeason, rankInfo } from "@/game/engine/ranking";

export const dynamic = "force-dynamic";

const FORFEIT_GRACE_MS = 60_000;
const BOTH_GONE_MS = 5 * 60_000;
const QUICK_MESSAGES: Record<string, string> = {
  hello: "Hello!",
  good_game: "Good game!",
  good_luck: "Good luck!",
  nice_shot: "Nice shot!",
  great_shot: "Great shot!",
  sorry: "Sorry!",
  thank_you: "Thank you!",
  your_turn: "Your turn!",
  well_played: "Well played!",
};

function isUuid(s: string) {
  return /^[0-9a-f-]{36}$/i.test(s);
}

function finishPatchFor(st: MatchState) {
  if (st.winnerSeat === null) return {};
  return { status: "finished", winnerSeat: st.winnerSeat, endReason: st.winnerSeat === -1 ? "draw" : (st.disconnectNotice ?? "completed") };
}

async function heartbeat(row: MatchRow, seat: Seat, now: number) {
  const st = row.state as unknown as MatchState;
  if (now - (st.lastSeen?.[seat] ?? 0) < 2000) return;
  await db.execute(sql`
    update matches
    set state = jsonb_set(state, ${`{lastSeen,${seat}}`}::text[], to_jsonb(${now}::bigint))
    where id = ${row.id} and status = 'active'
  `);
}

async function respond(id: string, viewerId: string, extra: Record<string, unknown> = {}) {
  const row = await loadMatch(id);
  if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
  const names = await namesFor(row);
  return Response.json({ ...projectMatch(row, viewerId, names, Date.now()), ...extra });
}

/** Viewer state sync. Also drives heartbeats and the server-controlled shot clock. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  if (!rateLimit(`match-get:${me.id}`, 150, 60_000)) return Response.json({ error: "Slow down" }, { status: 429 });
  let row = await loadMatch(id);
  if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
  const seat = seatOf(row, me.id);
  if (seat === null) return Response.json({ error: "Not a participant" }, { status: 403 });
  const now = Date.now();

  if (row.status === "active") {
    await heartbeat(row, seat, now);
    const st = row.state as unknown as MatchState;
    // both players gone for a long time: recovery policy, no ranked result
    if (!row.isAi && now - (st.lastSeen?.[0] ?? now) > BOTH_GONE_MS && now - (st.lastSeen?.[1] ?? now) > BOTH_GONE_MS) {
      const next = { ...st, winnerSeat: -1 as const, frameOver: true, message: "Match abandoned by both players" };
      await saveMatch(row, next, { status: "finished", winnerSeat: -1, endReason: "both_disconnected" });
      return respond(id, me.id);
    }
    const timed = applyTimeout(st, now);
    if (timed) {
      const ok = await saveMatch(row, timed, finishPatchFor(timed));
      if (!ok) row = (await loadMatch(id)) ?? row;
      return respond(id, me.id);
    }
  }
  void req;
  return respond(id, me.id);
}

type Body = Record<string, unknown> & { action?: unknown };

/** Actions: shot | ai | chat | forfeit | resign | cancel | aifallback */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return Response.json({ error: "Sign in first" }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  if (!requireJson(req)) return Response.json({ error: "Invalid request type" }, { status: 415 });
  const ip = clientIp(req);
  const body = await readJson<Body>(req);
  if (!body || typeof body.action !== "string") return Response.json({ error: "Bad request" }, { status: 400 });
  const action = body.action;

  if (action === "shot" && !rateLimit(`shot:${me.id}`, 10, 10_000)) {
    return Response.json({ error: "Shots too fast" }, { status: 429 });
  }
  if (action === "chat" && !rateLimit(`chat:${me.id}`, 4, 10_000)) {
    return Response.json({ error: "You are sending messages too quickly" }, { status: 429 });
  }
  if (!rateLimit(`match-post:${me.id}`, 60, 60_000)) return Response.json({ error: "Slow down" }, { status: 429 });

  // ---- shot: fully server-validated and re-simulated ----
  if (action === "shot") {
    const shot: ShotRequest = {
      angle: Number(body.angle),
      power: Number(body.power),
      side: Number(body.side),
      top: Number(body.top),
      placeX: body.placeX === undefined ? undefined : Number(body.placeX),
      placeZ: body.placeZ === undefined ? undefined : Number(body.placeZ),
    };
    const bad = validateShotInput(shot);
    if (bad) {
      await logSecurity("invalid_shot", { userId: me.id, ip, detail: { reason: bad } });
      return Response.json({ error: bad }, { status: 400 });
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await loadMatch(id);
      if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
      const seat = seatOf(row, me.id);
      if (seat === null) return Response.json({ error: "Not a participant" }, { status: 403 });
      if (row.status !== "active") return Response.json({ error: "Match is not active" }, { status: 400 });
      const st = row.state as unknown as MatchState;
      const now = Date.now();
      const timed = applyTimeout(st, now);
      if (timed) {
        if (await saveMatch(row, timed, finishPatchFor(timed))) continue;
        continue;
      }
      if (st.turn !== seat) return Response.json({ error: "Not your turn" }, { status: 409 });
      const r = applyShot(st, seat, shot, now);
      if (!r.ok) return Response.json({ error: r.error }, { status: 400 });
      const ok = await saveMatch(row, r.state, finishPatchFor(r.state));
      if (!ok) continue;
      await logEvent(id, me.id, seat, "shot", {
        shot: { angle: shot.angle, power: shot.power, side: shot.side, top: shot.top },
        foul: r.foul,
        reason: r.reason,
        t: now,
      });
      return respond(id, me.id);
    }
    return Response.json({ error: "Match was updated concurrently. Please retry." }, { status: 409 });
  }

  // ---- AI turn (server computes the AI shot with the same engine) ----
  if (action === "ai") {
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await loadMatch(id);
      if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
      if (!row.isAi || row.status !== "active") return Response.json({ error: "No AI in this match" }, { status: 400 });
      if (seatOf(row, me.id) !== 0) return Response.json({ error: "Not a participant" }, { status: 403 });
      const st = row.state as unknown as MatchState;
      const now = Date.now();
      const timed = applyTimeout(st, now);
      if (timed) {
        await saveMatch(row, timed, finishPatchFor(timed));
        continue;
      }
      if (st.turn !== 1) return Response.json({ error: "It is not the AI's turn" }, { status: 409 });
      const decision = chooseAIShot(st, 1, row.aiLevel);
      let r = applyShot(st, 1, decision.shot, now);
      if (!r.ok) {
        // fallback: a gentle legal shot at the default placement
        const place = defaultPlacement(st);
        const fallback: ShotRequest = { angle: 0, power: 0.2, side: 0, top: 0, placeX: place?.x, placeZ: place?.z };
        r = applyShot(st, 1, fallback, now);
        if (!r.ok) return Response.json({ error: "AI could not find a legal shot" }, { status: 500 });
      }
      const ok = await saveMatch(row, r.state, finishPatchFor(r.state));
      if (!ok) continue;
      await logEvent(id, null, 1, "ai_shot", { foul: r.foul, reason: r.reason, level: row.aiLevel, t: now });
      return respond(id, me.id, { ai: { thinkMs: decision.thinkMs, shot: decision.shot } });
    }
    return Response.json({ error: "Concurrent update, retry" }, { status: 409 });
  }

  // ---- chat: quick messages or sanitised, moderated text ----
  if (action === "chat") {
    let text = "";
    let kind: "quick" | "text" = "text";
    if (typeof body.quick === "string") {
      const q = QUICK_MESSAGES[body.quick];
      if (!q) return Response.json({ error: "Unknown quick message" }, { status: 400 });
      text = q;
      kind = "quick";
    } else {
      const clean = sanitizeText(body.text, 140);
      if (!clean) return Response.json({ error: "Empty message" }, { status: 400 });
      text = filterProfanity(clean).text;
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await loadMatch(id);
      if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
      const seat = seatOf(row, me.id);
      if (seat === null) return Response.json({ error: "Not a participant" }, { status: 403 });
      const st = row.state as unknown as MatchState;
      const chat = [...(st.chat ?? []), { seat, text, kind, t: Date.now() }].slice(-40);
      if (await saveMatch(row, { ...st, chat }, {})) return respond(id, me.id);
    }
    return Response.json({ error: "Concurrent update, retry" }, { status: 409 });
  }

  // ---- forfeit: opponent gone longer than the grace period ----
  if (action === "forfeit") {
    const row = await loadMatch(id);
    if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
    const seat = seatOf(row, me.id);
    if (seat === null || row.status !== "active" || row.isAi) return Response.json({ error: "Forfeit not available" }, { status: 400 });
    const st = row.state as unknown as MatchState;
    const oppSeat: Seat = seat === 0 ? 1 : 0;
    const gone = Date.now() - (st.lastSeen?.[oppSeat] ?? 0);
    if (gone < FORFEIT_GRACE_MS) {
      return Response.json({ error: "Opponent is still within the reconnection grace period", remainingMs: FORFEIT_GRACE_MS - gone }, { status: 400 });
    }
    const next: MatchState = {
      ...st,
      winnerSeat: seat,
      frameOver: true,
      disconnectNotice: "forfeit_disconnect",
      message: "Opponent disconnected - victory by forfeit",
    };
    const ok = await saveMatch(row, next, { status: "finished", winnerSeat: seat, endReason: "forfeit_disconnect" });
    if (!ok) return Response.json({ error: "Concurrent update, retry" }, { status: 409 });
    await logSecurity("forfeit_awarded", { userId: me.id, ip, detail: { matchId: id, opponentSeat: oppSeat } });
    return respond(id, me.id);
  }

  if (action === "resign") {
    const row = await loadMatch(id);
    if (!row) return Response.json({ error: "Match not found" }, { status: 404 });
    const seat = seatOf(row, me.id);
    if (seat === null || row.status !== "active") return Response.json({ error: "Not available" }, { status: 400 });
    const st = row.state as unknown as MatchState;
    const winner: Seat = seat === 0 ? 1 : 0;
    const next: MatchState = { ...st, winnerSeat: winner, frameOver: true, message: "Opponent resigned" };
    await saveMatch(row, next, { status: "finished", winnerSeat: winner, endReason: "resigned" });
    return respond(id, me.id);
  }

  if (action === "cancel") {
    const row = await loadMatch(id);
    if (!row || row.hostId !== me.id || row.status !== "waiting") return Response.json({ error: "Cannot cancel" }, { status: 400 });
    await db.update(matches).set({ status: "cancelled" }).where(and(eq(matches.id, id), eq(matches.status, "waiting")));
    return Response.json({ ok: true });
  }

  // host converts a waiting public match into an AI match after the configured wait
  if (action === "aifallback") {
    const row = await loadMatch(id);
    if (!row || row.hostId !== me.id || row.status !== "waiting" || row.kind === "private") {
      return Response.json({ error: "AI fallback unavailable" }, { status: 400 });
    }
    const waitedMs = Date.now() - new Date(row.createdAt).getTime();
    const needMs = Number(process.env.AI_FALLBACK_SECONDS ?? 12) * 1000;
    if (waitedMs < needMs) {
      return Response.json({ error: "Still searching for a human opponent", remainingMs: needMs - waitedMs }, { status: 400 });
    }
    const [prof] = await db
      .select({ points: rankProfiles.points })
      .from(rankProfiles)
      .where(and(eq(rankProfiles.userId, me.id), eq(rankProfiles.mode, row.mode), eq(rankProfiles.season, currentSeason())))
      .limit(1);
    // AI difficulty matches the host's rank tier
    const level = rankInfo(prof?.points ?? 0).tierIndex;
    const [updated] = await db
      .update(matches)
      .set({ isAi: true, aiLevel: level, status: "active", version: sql`${matches.version} + 1`, updatedAt: new Date() })
      .where(and(eq(matches.id, id), eq(matches.status, "waiting")))
      .returning({ id: matches.id });
    if (!updated) return Response.json({ error: "Match changed, retry" }, { status: 409 });
    return respond(id, me.id, { aiFallback: true });
  }

  return Response.json({ error: "Unknown action" }, { status: 400 });
}
