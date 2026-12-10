import { OAuth2Client } from "google-auth-library";
import { randomBytes } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, destroySession, getCurrentUser } from "@/lib/server/auth";
import { clientIp, logSecurity, readJson, requireJson, rateLimit, sanitizeText } from "@/lib/server/security";
import { ensureCatalog, grantFreeItems } from "@/lib/server/catalog";

export const dynamic = "force-dynamic";

/**
 * Verifies a Google Identity Services ID token on the server (signature, issuer,
 * audience and expiry) and signs the player in. A guest session is upgraded in
 * place so guest progress is kept.
 */
export async function POST(req: Request) {
  const ip = clientIp(req);
  if (!requireJson(req)) return Response.json({ error: "Invalid request type" }, { status: 415 });
  if (!rateLimit(`google:${ip}`, 10, 60_000)) {
    return Response.json({ error: "Too many attempts" }, { status: 429 });
  }
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    return Response.json(
      { error: "Google sign-in is not configured. Set GOOGLE_CLIENT_ID on the server.", configured: false },
      { status: 503 },
    );
  }
  const body = await readJson<{ credential?: unknown }>(req);
  if (!body || typeof body.credential !== "string" || body.credential.length > 4096) {
    return Response.json({ error: "Missing credential" }, { status: 400 });
  }

  let payload;
  try {
    const client = new OAuth2Client(clientId);
    const ticket = await client.verifyIdToken({ idToken: body.credential, audience: clientId });
    payload = ticket.getPayload();
  } catch {
    await logSecurity("google_token_invalid", { ip });
    return Response.json({ error: "Google token could not be verified" }, { status: 401 });
  }
  if (!payload?.sub || !(payload.iss === "accounts.google.com" || payload.iss === "https://accounts.google.com")) {
    return Response.json({ error: "Google token rejected" }, { status: 401 });
  }

  await ensureCatalog();
  const sub = payload.sub;
  const email = payload.email ?? null;
  const picture = payload.picture ? String(payload.picture).slice(0, 500) : null;

  const [byGoogle] = await db.select().from(users).where(eq(users.googleSub, sub)).limit(1);
  let userId: string;
  if (byGoogle) {
    userId = byGoogle.id;
    await db.update(users).set({ email, pictureUrl: picture }).where(eq(users.id, userId));
  } else {
    const current = await getCurrentUser();
    if (current && current.isGuest && !current.googleSub) {
      // upgrade the guest account in place, keeping coins, items and rank progress
      await db
        .update(users)
        .set({ googleSub: sub, email, pictureUrl: picture, isGuest: false })
        .where(and(eq(users.id, current.id), ne(users.isGuest, false)));
      userId = current.id;
      await logSecurity("guest_upgraded", { userId, ip });
    } else {
      const base = sanitizeText(payload.given_name ?? payload.name ?? "Player", 16).replace(/[^A-Za-z0-9_ .-]/g, "") || "Player";
      let username = `${base}`.slice(0, 16);
      for (let i = 0; i < 6; i++) {
        const clash = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1);
        if (clash.length === 0) break;
        username = `${base.slice(0, 11)}_${randomBytes(2).toString("hex")}`;
      }
      const [created] = await db
        .insert(users)
        .values({
          username,
          avatarSeed: randomBytes(6).toString("hex"),
          googleSub: sub,
          email,
          pictureUrl: picture,
          isGuest: false,
        })
        .returning();
      userId = created.id;
      await grantFreeItems(userId);
      await logSecurity("google_account_created", { userId, ip });
    }
  }
  await destroySession().catch(() => undefined);
  await createSession(userId);
  return Response.json({ ok: true, userId });
}
