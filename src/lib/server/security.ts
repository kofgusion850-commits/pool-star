import { db } from "@/db";
import { securityLog } from "@/db/schema";

/* ---------- in-memory fixed-window rate limiter (per process) ---------- */
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 20000) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    return true;
  }
  if (b.count >= max) return false;
  b.count += 1;
  return true;
}

/* ---------- request helpers ---------- */
export function clientIp(req: Request): string {
  const xf = req.headers.get("x-forwarded-for");
  if (xf) return xf.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") ?? "unknown").slice(0, 64);
}

/** Blocks cross-site form posts: all mutating endpoints require JSON content. */
export function requireJson(req: Request): boolean {
  const ct = req.headers.get("content-type") ?? "";
  return ct.includes("application/json");
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  try {
    const text = await req.text();
    if (text.length > 16_384) return null;
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

/* ---------- text sanitising & moderation ---------- */
const PROFANITY = [
  "fuck",
  "shit",
  "bitch",
  "asshole",
  "cunt",
  "nigger",
  "faggot",
  "retard",
];

/** Strips control characters and markup, collapses whitespace, caps length. */
export function sanitizeText(input: unknown, maxLen = 140): string {
  if (typeof input !== "string") return "";
  const noControl = input.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ");
  const noTags = noControl.replace(/<[^>]*>?/g, "");
  const collapsed = noTags.replace(/\s+/g, " ").trim();
  return collapsed.slice(0, maxLen);
}

export function filterProfanity(text: string): { text: string; flagged: boolean } {
  let flagged = false;
  let out = text;
  for (const word of PROFANITY) {
    const re = new RegExp(`\\b${word.split("").join("[\\s\\W_]*")}\\b`, "gi");
    if (re.test(out)) {
      flagged = true;
      out = out.replace(re, (m) => "*".repeat(m.length));
    }
  }
  return { text: out, flagged };
}

export function isValidUsername(name: string): boolean {
  return /^[A-Za-z0-9_ .-]{3,24}$/.test(name);
}

/* ---------- audit log ---------- */
export async function logSecurity(
  event: string,
  opts: { userId?: string | null; ip?: string | null; detail?: Record<string, unknown> } = {},
) {
  try {
    await db.insert(securityLog).values({
      event: event.slice(0, 64),
      userId: opts.userId ?? null,
      ip: opts.ip ?? null,
      detail: opts.detail ?? {},
    });
  } catch {
    // logging must never break the request path
  }
}
