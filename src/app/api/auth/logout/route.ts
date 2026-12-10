import { destroySession } from "@/lib/server/auth";
import { clientIp, logSecurity } from "@/lib/server/security";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  await destroySession();
  await logSecurity("logout", { ip: clientIp(req) });
  return Response.json({ ok: true });
}
