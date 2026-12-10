"use client";

import Script from "next/script";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Game from "./Game";
import { api } from "./api";

type Screen = "menu" | "shop" | "profile" | "leaderboard" | "rewards";
type Prefs = { quality: "low" | "medium" | "high" | "ultra"; volume: number };

const TIERS = [
  ["Noob", "#9ca3af"], ["Beginner", "#84cc16"], ["Amateur", "#22c55e"], ["Intermediate", "#06b6d4"],
  ["Advanced", "#3b82f6"], ["Expert", "#6366f1"], ["Master", "#8b5cf6"], ["Grand Master", "#d946ef"],
  ["Epic", "#f43f5e"], ["Legendary", "#f59e0b"], ["Mythic", "#14b8a6"], ["Champion", "#facc15"],
] as const;

/* ---------- rank badge (original shield design) ---------- */
export function RankBadge({ tier, division, stars, size = 72, pulse = false }: { tier: number; division: number; stars: number; size?: number; pulse?: boolean }) {
  const [name, color] = TIERS[Math.max(0, Math.min(11, tier))];
  const id = `g${tier}`;
  return (
    <div className={`flex flex-col items-center ${pulse ? "animate-bounce" : ""}`} title={`${name} ${division}`}>
      <svg width={size} height={size * 1.15} viewBox="0 0 100 115">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="1" />
            <stop offset="100%" stopColor="#0f172a" stopOpacity="0.9" />
          </linearGradient>
        </defs>
        <path d="M50 4 L92 20 L86 72 Q80 98 50 111 Q20 98 14 72 L8 20 Z" fill={`url(#${id})`} stroke={color} strokeWidth="4" />
        <path d="M50 14 L82 26 L78 68 Q74 88 50 99 Q26 88 22 68 L18 26 Z" fill="none" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="2" />
        <text x="50" y="62" textAnchor="middle" fontSize="20" fontWeight="800" fill="#fff">{name.split(" ").map((w) => w[0]).join("")}</text>
        {Array.from({ length: 5 }).map((_, i) => (
          <circle key={i} cx={24 + i * 13} cy={82} r={4} fill={i < stars ? "#fde047" : "#334155"} />
        ))}
      </svg>
      <div className="text-xs font-semibold" style={{ color }}>{name} {["V", "IV", "III", "II", "I"][division - 1] ?? ""}</div>
    </div>
  );
}

function RankBar({ progress }: { progress: number }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
      <div className="h-full rounded-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
    </div>
  );
}

const Panel = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <div className={`rounded-2xl border border-white/10 bg-slate-900/70 p-5 shadow-xl backdrop-blur ${className}`}>{children}</div>
);

const Btn = ({ children, onClick, tone = "primary", disabled, className = "" }: { children: React.ReactNode; onClick?: () => void; tone?: "primary" | "ghost" | "danger" | "gold"; disabled?: boolean; className?: string }) => {
  const cls = tone === "primary" ? "bg-emerald-500 text-black hover:bg-emerald-400" : tone === "gold" ? "bg-amber-400 text-black hover:bg-amber-300" : tone === "danger" ? "bg-red-600 hover:bg-red-500" : "bg-white/10 hover:bg-white/20";
  return (
    <button disabled={disabled} onClick={onClick} className={`rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-40 ${cls} ${className}`}>
      {children}
    </button>
  );
};

const RARITY: Record<string, string> = {
  common: "text-slate-300 border-slate-500",
  uncommon: "text-emerald-300 border-emerald-500",
  rare: "text-sky-300 border-sky-500",
  epic: "text-fuchsia-300 border-fuchsia-500",
  legendary: "text-amber-300 border-amber-400",
  limited: "text-rose-300 border-rose-400",
};

export default function App() {
  const [me, setMe] = useState<any>(undefined);
  const [screen, setScreen] = useState<Screen>("menu");
  const [game, setGame] = useState<null | { mode: "pool8" | "pool9" | "snooker"; matchId?: string; practice?: boolean }>(null);
  const [search, setSearch] = useState<null | { matchId: string; kind: string; mode: string; code?: string; startedAt: number; status: string }>(null);
  const [prefs, setPrefs] = useState<Prefs>({ quality: "high", volume: 0.8 });
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const p = localStorage.getItem("arena-prefs");
      if (p) setPrefs(JSON.parse(p));
    } catch {
      /* ignore */
    }
  }, []);
  const savePrefs = (p: Prefs) => {
    setPrefs(p);
    localStorage.setItem("arena-prefs", JSON.stringify(p));
  };

  const loadMe = useCallback(async () => {
    try {
      const r = await api<any>("/api/me", undefined, "GET");
      setMe(r.user ? r : null);
    } catch {
      setMe(null);
    }
  }, []);
  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  // promotion / demotion notices
  useEffect(() => {
    if (!me?.ranks) return;
    const current = Object.fromEntries(Object.entries(me.ranks).map(([k, v]: [string, any]) => [k, v.points]));
    try {
      const prev = JSON.parse(localStorage.getItem("arena-ranks") ?? "null") as Record<string, number> | null;
      if (prev) {
        for (const k of Object.keys(current)) {
          const a = prev[k] ?? 0;
          const b = current[k];
          if (Math.floor(a / 500) < Math.floor(b / 500)) setToast(`PROMOTED! ${k} rank up`);
          if (Math.floor(a / 500) > Math.floor(b / 500)) setToast(`Demoted in ${k}. Keep going!`);
        }
      }
      localStorage.setItem("arena-ranks", JSON.stringify(current));
    } catch {
      /* ignore */
    }
  }, [me]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // search polling
  useEffect(() => {
    if (!search) return;
    let stopped = false;
    const id = search.matchId;
    const tick = async () => {
      try {
        const v = await api<any>(`/api/match/${id}`, undefined, "GET");
        if (stopped) return;
        if (v.status === "active") {
          setSearch(null);
          setGame({ mode: v.state.mode, matchId: id });
          return;
        }
        if (v.status !== "waiting") {
          setSearch(null);
          setError("Match ended before it started.");
          return;
        }
        setSearch((s) => (s ? { ...s, status: "waiting" } : s));
      } catch (e: any) {
        if (!stopped) setError(e.message);
      }
    };
    const timer = setInterval(tick, 1500);
    void tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [search?.matchId]);

  // automatic AI fallback when no human is found in time (server validates the wait)
  useEffect(() => {
    if (!search || search.kind === "private") return;
    const waitMs = 12000;
    const remaining = Math.max(0, search.startedAt + waitMs - Date.now());
    const t = setTimeout(async () => {
      try {
        const r = await api<any>(`/api/match/${search.matchId}`, { action: "aifallback" });
        setSearch(null);
        setGame({ mode: r.state.mode, matchId: search.matchId });
        setToast("No human opponent found. Playing against AI (clearly labelled).");
      } catch {
        /* still searching */
      }
    }, remaining + 200);
    return () => clearTimeout(t);
  }, [search]);

  const startQueue = async (mode: "pool8" | "pool9" | "snooker", kind: "casual" | "ranked") => {
    setError("");
    try {
      const r = await api<any>("/api/match", { action: "queue", mode, kind });
      if (r.joined || r.status === "active") {
        setGame({ mode, matchId: r.matchId });
      } else {
        setSearch({ matchId: r.matchId, kind, mode, startedAt: Date.now(), status: "waiting" });
      }
    } catch (e: any) {
      setError(e.message);
    }
  };

  const createPrivate = async (mode: "pool8" | "pool9" | "snooker") => {
    setError("");
    try {
      const r = await api<any>("/api/match", { action: "private", mode });
      setSearch({ matchId: r.matchId, kind: "private", mode, code: r.code, startedAt: Date.now(), status: "waiting" });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const joinPrivate = async () => {
    setError("");
    try {
      const r = await api<any>("/api/match", { action: "join", code: roomCode });
      if (r.status === "active") setGame({ mode: r.mode, matchId: r.matchId });
      else setSearch({ matchId: r.matchId, kind: "private", mode: "pool8", startedAt: Date.now(), status: "waiting" });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const cancelSearch = async () => {
    if (!search) return;
    try {
      await api(`/api/match/${search.matchId}`, { action: "cancel" });
    } catch {
      /* ignore */
    }
    setSearch(null);
  };

  const logout = async () => {
    await api("/api/auth/logout", {});
    setMe(null);
  };

  const guest = async () => {
    setError("");
    try {
      await api("/api/auth/guest", {});
      const r = await api<any>("/api/me", undefined, "GET");
      if (!r.user) {
        setError("Guest session could not be stored. Enable cookies for this site and open it over HTTPS or localhost, then try again.");
        return;
      }
      setMe(r);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const hasGoogle = !!process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

  if (me === undefined) {
    return <div className="grid h-screen place-items-center bg-slate-950 text-white">Loading...</div>;
  }

  if (game) {
    return (
      <Game
        mode={game.mode}
        matchId={game.matchId}
        practice={game.practice}
        quality={prefs.quality}
        volume={prefs.volume}
        me={{
          id: me?.user?.id ?? "guest",
          name: me?.user?.username ?? "Player",
          cue: me?.user?.appearance?.cue,
          cloth: me?.user?.appearance?.cloth,
          pocket: me?.user?.appearance?.pocket,
          avatar: me?.user?.avatar ?? "me",
        }}
        onExit={() => {
          setGame(null);
          void loadMe();
        }}
      />
    );
  }

  if (!me) {
    return (
      <main className="grid min-h-screen place-items-center bg-[radial-gradient(circle_at_top,#14532d,#020617_70%)] px-6 text-white">
        {hasGoogle && <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" />}
        <Panel className="w-full max-w-md text-center">
          <div className="text-xs uppercase tracking-[0.3em] text-emerald-300">Arena Billiards Club</div>
          <h1 className="mt-2 text-4xl font-extrabold">Pool &amp; Snooker</h1>
          <p className="mt-2 text-sm text-white/70">Walk the club in first person, play 8-ball, 9-ball or snooker, climb the ranks and collect cues.</p>
          <div className="mt-6 space-y-3">
            {hasGoogle ? <GoogleButton onSignedIn={loadMe} /> : (
              <div className="rounded-lg bg-white/5 p-3 text-left text-xs text-white/60">
                Google sign-in is not configured. Set <code>GOOGLE_CLIENT_ID</code> (server) and <code>NEXT_PUBLIC_GOOGLE_CLIENT_ID</code> (client) to enable it.
              </div>
            )}
            <Btn tone="ghost" onClick={guest} className="w-full">Play as guest</Btn>
            <div className="text-xs text-white/50">Guests can upgrade to a Google account later and keep their progress.</div>
          </div>
          {error && <div className="mt-4 text-sm text-red-300">{error}</div>}
        </Panel>
      </main>
    );
  }

  const ranks = me.ranks ?? {};
  const modeNames: Record<string, string> = { pool8: "8-Ball", pool9: "9-Ball", snooker: "Snooker" };
  const navs: Array<[Screen, string]> = [["menu", "Play"], ["shop", "Shop"], ["profile", "Profile"], ["leaderboard", "Leaderboard"], ["rewards", "Rewards"]];

  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top,#0f3d25,#020617_65%)] text-white">
      {hasGoogle && <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" />}
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-slate-950/80 px-6 py-3 backdrop-blur">
        <div className="flex items-center gap-6">
          <div className="text-lg font-extrabold tracking-wide text-emerald-300">ARENA</div>
          <nav className="flex gap-1">
            {navs.map(([k, label]) => (
              <button key={k} onClick={() => setScreen(k)} className={`rounded-lg px-3 py-1.5 text-sm ${screen === k ? "bg-white/15 font-semibold" : "text-white/70 hover:bg-white/10"}`}>{label}</button>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="rounded-full bg-amber-400/20 px-3 py-1 font-semibold text-amber-300">{me.user.coins} coins</span>
          <span className="text-white/80">{me.user.username}{me.user.isGuest ? " (guest)" : ""}</span>
          <Btn tone="ghost" onClick={() => setShowSettings(true)}>Settings</Btn>
          <Btn tone="ghost" onClick={logout}>Log out</Btn>
        </div>
      </header>

      {toast && <div className="fixed left-1/2 top-20 z-50 -translate-x-1/2 rounded-xl bg-amber-400 px-6 py-3 font-bold text-black shadow-2xl">{toast}</div>}
      {error && <div className="mx-auto mt-4 max-w-5xl rounded-lg bg-red-700/80 px-4 py-2 text-sm">{error} <button className="ml-3 underline" onClick={() => setError("")}>dismiss</button></div>}

      <div className="mx-auto max-w-6xl px-6 py-8">
        {screen === "menu" && (
          <div className="space-y-8">
            <div className="grid gap-6 md:grid-cols-3">
              {(["pool8", "pool9", "snooker"] as const).map((m) => {
                const r = ranks[m];
                return (
                  <Panel key={m} className="flex flex-col gap-4">
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="text-xl font-bold">{modeNames[m]}</div>
                        <div className="text-xs text-white/60">{m === "snooker" ? "Official 22-ball frame, 12ft table" : m === "pool8" ? "Solids vs stripes, legal 8-ball" : "Lowest ball first, win on the 9"}</div>
                      </div>
                      {r && <RankBadge tier={r.tierIndex} division={r.division} stars={r.stars} size={56} />}
                    </div>
                    {r && (
                      <div className="space-y-1 text-xs text-white/70">
                        <div>{r.points} RP · {r.wins}W / {r.losses}L · streak {r.currentStreak}</div>
                        <RankBar progress={r.progress} />
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <Btn onClick={() => startQueue(m, "casual")}>Casual</Btn>
                      <Btn tone="gold" onClick={() => startQueue(m, "ranked")}>Ranked</Btn>
                      <Btn tone="ghost" onClick={() => createPrivate(m)}>Private room</Btn>
                      <Btn tone="ghost" onClick={() => setGame({ mode: m, practice: true })}>Practice</Btn>
                    </div>
                  </Panel>
                );
              })}
            </div>
            <div className="grid gap-6 md:grid-cols-2">
              <Panel>
                <div className="font-bold">Join a friend's room</div>
                <div className="mt-3 flex gap-2">
                  <input value={roomCode} onChange={(e) => setRoomCode(e.target.value.toUpperCase().slice(0, 6))} placeholder="ROOM CODE" className="flex-1 rounded-lg bg-black/40 px-3 py-2 font-mono tracking-widest outline-none" />
                  <Btn onClick={joinPrivate} disabled={roomCode.length !== 6}>Join</Btn>
                </div>
                <div className="mt-3 text-xs text-white/50">Invite a friend by sending them the code. Ranked matches are always public queue matches.</div>
              </Panel>
              <Panel>
                <div className="font-bold">Practice &amp; rules</div>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-white/70">
                  <li>Public queues search for a human first and fall back to a labelled AI after 12 seconds.</li>
                  <li>AI difficulty follows your rank tier (Noob AI to Champion AI).</li>
                  <li>AI matches never award rank points.</li>
                  <li>Shot clock: 30s pool, 45s snooker. The server controls the timer.</li>
                </ul>
              </Panel>
            </div>
          </div>
        )}

        {screen === "shop" && <ShopScreen me={me} onChanged={loadMe} setToast={setToast} />}
        {screen === "profile" && <ProfileScreen me={me} onChanged={loadMe} onLogout={logout} hasGoogle={hasGoogle} setToast={setToast} />}
        {screen === "leaderboard" && <LeaderboardScreen />}
        {screen === "rewards" && <RewardsScreen onChanged={loadMe} setToast={setToast} />}
      </div>

      {search && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/70 backdrop-blur">
          <Panel className="w-[min(420px,90vw)] text-center">
            <div className="text-lg font-bold">{search.kind === "private" ? "Waiting for a friend" : `Searching ${search.kind} ${modeNames[search.mode] ?? ""} opponent...`}</div>
            {search.code && <div className="mt-4 font-mono text-4xl tracking-[0.4em] text-amber-300">{search.code}</div>}
            {search.code && <div className="mt-2 text-xs text-white/60">Share this code with your friend.</div>}
            <div className="mx-auto my-5 h-2 w-full overflow-hidden rounded-full bg-white/10"><div className="h-full w-1/3 animate-pulse bg-emerald-400" /></div>
            <div className="text-xs text-white/60">{search.kind === "private" ? "Room stays open for 10 minutes." : "A labelled AI opponent starts automatically after 12 seconds if no human is found."}</div>
            <Btn tone="danger" className="mt-5" onClick={cancelSearch}>Cancel</Btn>
          </Panel>
        </div>
      )}

      {showSettings && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70">
          <Panel className="w-[min(420px,90vw)] space-y-4">
            <div className="text-lg font-bold">Settings</div>
            <label className="block text-sm">Graphics preset
              <select value={prefs.quality} onChange={(e) => savePrefs({ ...prefs, quality: e.target.value as Prefs["quality"] })} className="mt-1 w-full rounded bg-black/40 p-2">
                <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="ultra">Ultra</option>
              </select>
            </label>
            <label className="block text-sm">Sound volume {Math.round(prefs.volume * 100)}%
              <input type="range" min={0} max={1} step={0.05} value={prefs.volume} onChange={(e) => savePrefs({ ...prefs, volume: Number(e.target.value) })} className="w-full" />
            </label>
            <div className="text-xs text-white/50">Graphics preset applies the next time you open a table.</div>
            <Btn onClick={() => setShowSettings(false)} className="w-full">Done</Btn>
          </Panel>
        </div>
      )}
    </main>
  );
}


function GoogleButton({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    const init = () => {
      const g = (window as any).google;
      if (!g?.accounts?.id || !ref.current) return false;
      g.accounts.id.initialize({
        client_id: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
        callback: async (resp: { credential: string }) => {
          try {
            await api("/api/auth/google", { credential: resp.credential });
            await onSignedIn();
          } catch (e: any) {
            setErr(e.message);
          }
        },
      });
      g.accounts.id.renderButton(ref.current, { theme: "filled_black", size: "large", shape: "pill", width: 300 });
      return true;
    };
    if (!init()) timer = setInterval(() => init() && clearInterval(timer), 400);
    return () => clearInterval(timer);
  }, [onSignedIn]);
  return (
    <div className="space-y-2">
      <div ref={ref} className="flex justify-center" />
      {err && <div className="text-xs text-red-300">{err}</div>}
    </div>
  );
}

function ShopScreen({ me, onChanged, setToast }: { me: any; onChanged: () => Promise<void>; setToast: (s: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [cat, setCat] = useState("cue");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(async () => setData(await api<any>("/api/shop", undefined, "GET")), []);
  useEffect(() => {
    void load();
  }, [load]);
  const items = useMemo(() => (data?.items ?? []).filter((i: any) => i.category === cat), [data, cat]);
  const buy = async (code: string) => {
    setBusy(code);
    setErr("");
    try {
      const rnd = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await api("/api/shop", { action: "buy", code, idempotencyKey: `${code}-${rnd}` });
      setToast("Purchased!");
      await load();
      await onChanged();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };
  const equip = async (code: string, equipped: boolean) => {
    setErr("");
    try {
      await api("/api/shop", { action: "equip", code, equipped });
      await load();
      await onChanged();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  if (!data) return <div>Loading shop...</div>;
  const featured = new Set<string>(data.featured ?? []);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">Club Shop</h2>
          <div className="text-xs text-white/60">Prices are set by the server. Cosmetic items never change physics or ranked balance.</div>
        </div>
        <div className="rounded-full bg-amber-400/20 px-4 py-1 font-semibold text-amber-300">{me.user.coins} coins</div>
      </div>
      <div className="flex flex-wrap gap-2">
        {data.categories.map((c: string) => (
          <button key={c} onClick={() => setCat(c)} className={`rounded-full px-4 py-1.5 text-sm capitalize ${cat === c ? "bg-emerald-500 font-semibold text-black" : "bg-white/10"}`}>{c}</button>
        ))}
      </div>
      {err && <div className="rounded bg-red-700/70 px-3 py-2 text-sm">{err}</div>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((i: any) => (
          <Panel key={i.code} className={`flex flex-col gap-3 border ${RARITY[i.rarity] ?? ""}`}>
            <div className="flex h-24 items-center justify-center rounded-xl bg-gradient-to-br from-white/10 to-black/30 text-4xl">
              {i.category === "cue" ? "🎱" : i.category === "cloth" ? "🟩" : i.category === "pocket" ? "⚫" : i.category === "hair" ? "💇" : i.category === "shoes" ? "👟" : i.category === "emote" ? "🙌" : i.category === "frame" ? "🖼️" : "👕"}
            </div>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-bold">{i.name}</div>
                <div className={`text-xs uppercase ${RARITY[i.rarity]?.split(" ")[0] ?? ""}`}>{i.rarity}{i.limited ? " · limited" : ""}{featured.has(i.code) ? " · featured" : ""}</div>
              </div>
              <div className="text-right text-sm font-semibold text-amber-300">{i.priceCoins === 0 ? "Free" : `${i.priceCoins} coins`}</div>
            </div>
            <div className="text-xs text-white/65">{i.description}</div>
            {i.stats?.mode && <div className="text-[11px] text-white/50">Designed for {i.stats.mode}</div>}
            <div className="mt-auto flex gap-2">
              {!i.owned && i.priceCoins > 0 && <Btn tone="gold" disabled={busy === i.code} onClick={() => buy(i.code)}>{busy === i.code ? "Buying..." : "Buy"}</Btn>}
              {i.owned && !i.equipped && <Btn onClick={() => equip(i.code, true)}>Equip</Btn>}
              {i.owned && i.equipped && <Btn tone="ghost" onClick={() => equip(i.code, false)}>Unequip</Btn>}
              {!i.owned && i.priceCoins === 0 && <span className="text-xs text-white/50">Granted automatically</span>}
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}

function ProfileScreen({ me, onChanged, onLogout, hasGoogle, setToast }: { me: any; onChanged: () => Promise<void>; onLogout: () => void; hasGoogle: boolean; setToast: (s: string) => void }) {
  const [name, setName] = useState(me.user.username);
  const [err, setErr] = useState("");
  const totals = Object.values(me.ranks ?? {}) as any[];
  const wins = totals.reduce((a, r) => a + r.wins, 0);
  const losses = totals.reduce((a, r) => a + r.losses, 0);
  const games = wins + losses;
  const streak = Math.max(0, ...totals.map((r) => r.bestStreak));
  const bestBreak = Math.max(0, ...totals.map((r) => r.highestBreak));
  const saveName = async () => {
    setErr("");
    try {
      await api("/api/me", { username: name }, "PATCH");
      setToast("Profile updated");
      await onChanged();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const modeNames: Record<string, string> = { pool8: "8-Ball", pool9: "9-Ball", snooker: "Snooker" };
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Panel className="space-y-4">
        <div className="flex items-center gap-4">
          <div className="grid h-20 w-20 place-items-center rounded-full border-4 border-amber-400 bg-gradient-to-br from-emerald-500 to-sky-600 text-2xl font-bold">{me.user.username.slice(0, 2).toUpperCase()}</div>
          <div>
            <div className="text-xl font-bold">{me.user.username}</div>
            <div className="text-xs text-white/60">{me.user.isGuest ? "Guest account" : "Google account"} · {me.user.coins} coins</div>
          </div>
        </div>
        <div className="flex gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} className="flex-1 rounded bg-black/40 px-3 py-2 text-sm outline-none" />
          <Btn onClick={saveName}>Save</Btn>
        </div>
        {err && <div className="text-xs text-red-300">{err}</div>}
        {me.user.isGuest && (
          <div className="rounded-lg bg-white/5 p-3 text-xs text-white/70">
            {hasGoogle ? "Sign in with Google from the login screen after logging out to link progress to your account." : "Google sign-in is not configured on this server."}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 text-center text-sm">
          <Stat label="Games" value={games} /><Stat label="Wins" value={wins} />
          <Stat label="Losses" value={losses} /><Stat label="Win rate" value={games ? `${Math.round((wins / games) * 100)}%` : "-"} />
          <Stat label="Best streak" value={streak} /><Stat label="Best break" value={bestBreak} />
        </div>
        <Btn tone="ghost" onClick={onLogout} className="w-full">Log out</Btn>
      </Panel>

      <div className="space-y-6 lg:col-span-2">
        <Panel>
          <div className="mb-4 text-lg font-bold">Ranks · Season {me.season}</div>
          <div className="grid gap-4 md:grid-cols-3">
            {Object.entries(me.ranks ?? {}).map(([k, r]: [string, any]) => (
              <div key={k} className="rounded-xl bg-black/30 p-4 text-center">
                <div className="text-sm text-white/70">{modeNames[k]}</div>
                <div className="mt-2 flex justify-center"><RankBadge tier={r.tierIndex} division={r.division} stars={r.stars} size={64} /></div>
                <div className="mt-2 text-xs text-white/70">{r.points} RP · best {r.highestPoints}</div>
                <div className="mt-2"><RankBar progress={r.progress} /></div>
                <div className="mt-2 text-[11px] text-white/50">{r.wins}W / {r.losses}L · streak {r.currentStreak}</div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel>
          <div className="mb-3 text-lg font-bold">Inventory</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(me.inventory ?? []).map((i: any) => (
              <div key={i.code} className={`rounded-lg border p-2 text-xs ${RARITY[i.rarity] ?? "border-white/10"}`}>
                <div className="font-semibold">{i.name}</div>
                <div className="capitalize text-white/50">{i.category}</div>
                {i.equipped && <div className="mt-1 text-emerald-300">Equipped</div>}
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-black/30 p-2">
      <div className="text-lg font-bold">{value}</div>
      <div className="text-[11px] text-white/60">{label}</div>
    </div>
  );
}

function LeaderboardScreen() {
  const [mode, setMode] = useState("pool8");
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    api<any>(`/api/leaderboard?mode=${mode}`, undefined, "GET").then(setData).catch(() => setData({ entries: [] }));
  }, [mode]);
  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-bold">Season leaderboard</h2>
      <div className="flex gap-2">
        {["pool8", "pool9", "snooker"].map((m) => (
          <button key={m} onClick={() => setMode(m)} className={`rounded-full px-4 py-1.5 text-sm ${mode === m ? "bg-emerald-500 font-semibold text-black" : "bg-white/10"}`}>{m === "pool8" ? "8-Ball" : m === "pool9" ? "9-Ball" : "Snooker"}</button>
        ))}
      </div>
      <Panel className="p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-white/50"><tr><th className="p-3">#</th><th>Player</th><th>Rank</th><th>RP</th><th>W/L</th><th>Best break</th></tr></thead>
          <tbody>
            {(data?.entries ?? []).map((e: any) => (
              <tr key={e.position} className="border-t border-white/5">
                <td className="p-3 font-bold">{e.position}</td>
                <td>{e.name}</td>
                <td className="text-amber-300">{e.rank.tierName} {["V", "IV", "III", "II", "I"][e.rank.division - 1]}</td>
                <td>{e.points}</td>
                <td>{e.wins}/{e.losses}</td>
                <td>{e.highestBreak}</td>
              </tr>
            ))}
            {data && data.entries?.length === 0 && <tr><td className="p-4 text-white/50" colSpan={6}>No ranked players yet this season.</td></tr>}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

function RewardsScreen({ onChanged, setToast }: { onChanged: () => Promise<void>; setToast: (s: string) => void }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => setData(await api<any>("/api/rewards", undefined, "GET")), []);
  useEffect(() => {
    void load().catch((e) => setErr(e.message));
  }, [load]);
  const claim = async (body: Record<string, unknown>, ok: string) => {
    setErr("");
    try {
      await api("/api/rewards", body);
      setToast(ok);
      await load();
      await onChanged();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  if (!data) return <div>{err || "Loading rewards..."}</div>;
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold">Rewards &amp; missions</h2>
      {err && <div className="rounded bg-red-700/70 px-3 py-2 text-sm">{err}</div>}
      <Panel className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-bold">Daily login</div>
          <div className="text-xs text-white/60">Streak {data.loginStreak} · reward {data.dailyReward} coins (up to +350 with a 7-day streak)</div>
        </div>
        <Btn tone="gold" disabled={data.dailyClaimed} onClick={() => claim({ action: "daily" }, "Daily reward claimed")}>{data.dailyClaimed ? "Claimed today" : "Claim daily reward"}</Btn>
      </Panel>
      <div className="grid gap-4 md:grid-cols-2">
        {data.missions.map((m: any) => (
          <Panel key={m.rewardKey} className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="font-bold">{m.title}</div>
              <div className="text-xs uppercase text-white/50">{m.kind}</div>
            </div>
            <div className="text-xs text-white/60">Progress {m.progress}/{m.target} · reward {m.reward} coins</div>
            <div className="h-2 overflow-hidden rounded-full bg-white/10"><div className="h-full bg-emerald-400" style={{ width: `${(m.progress / m.target) * 100}%` }} /></div>
            <Btn disabled={!m.complete || m.claimed} onClick={() => claim({ action: "mission", key: m.key }, "Reward claimed")} className="mt-1">
              {m.claimed ? "Claimed" : m.complete ? "Claim" : "In progress"}
            </Btn>
          </Panel>
        ))}
      </div>
    </div>
  );
}
