import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, destroySession, getCurrentUser } from "@/lib/server/auth";
import { clientIp, logSecurity, rateLimit } from "@/lib/server/security";
import { ensureCatalog, grantFreeItems } from "@/lib/server/catalog";

export const dynamic = "force-dynamic";

/** Creates a guest account (limited progress, upgradeable to Google later). */
export async function POST(req: Request) {
  const ip = clientIp(req);
  if (!rateLimit(`guest:${ip}`, 30, 60_000)) {
    return Response.json({ error: "Too many requests. Try again shortly." }, { status: 429 });
  }
  const existing = await getCurrentUser();
  if (existing) {
    return Response.json({ ok: true, userId: existing.id, guest: existing.isGuest });
  }
  await ensureCatalog();
  const suffix = randomBytes(3).toString("hex");
  const [user] = await db
    .insert(users)
    .values({
      username: `Guest_${suffix}`,
      avatarSeed: randomBytes(6).toString("hex"),
      isGuest: true,
    })
    .returning();
  await grantFreeItems(user.id);
  await createSession(user.id);
  await logSecurity("guest_created", { userId: user.id, ip });
  return Response.json({ ok: true, userId: user.id, guest: true });
}
