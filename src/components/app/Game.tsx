"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PoolWorld, WorldHud, MatchView } from "@/game/client/world";
import { Quality } from "@/game/client/hall";
import { randomAppearance } from "@/game/client/humanoid";
import { rackBalls, StoredBall, ShotRequest } from "@/game/engine/rules";
import { simulateShot, tableFor, BallBody, ShotInput } from "@/game/engine/physics";
import { api } from "./api";

export interface GameProps {
  mode: "pool8" | "pool9" | "snooker";
  matchId?: string;
  practice?: boolean;
  me: { id: string; name: string; cue?: string; cloth?: string; pocket?: string; avatar: string };
  quality: Quality;
  volume: number;
  onExit: () => void;
}

const MODE_NAMES: Record<string, string> = { pool8: "8-Ball Pool", pool9: "9-Ball Pool", snooker: "Snooker", practice: "Practice" };
const QUICK: Array<[string, string]> = [
  ["hello", "Hello!"], ["good_game", "Good game!"], ["good_luck", "Good luck!"], ["nice_shot", "Nice shot!"], ["great_shot", "Great shot!"],
  ["sorry", "Sorry!"], ["thank_you", "Thank you!"], ["your_turn", "Your turn!"], ["well_played", "Well played!"],
];

export default function Game(props: GameProps) {
  const { mode, matchId, practice, me, quality, onExit } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<PoolWorld | null>(null);
  const [view, setView] = useState<any>(null);
  const viewRef = useRef<any>(null);
  const [hud, setHud] = useState<WorldHud | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [now, setNow] = useState(Date.now());
  const [paused, setPaused] = useState(false);
  const [aiThinking, setAiThinking] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatText, setChatText] = useState("");
  const [localBalls, setLocalBalls] = useState<StoredBall[]>(() => rackBalls(mode));
  const [spin, setSpinState] = useState({ side: 0, top: 0 });
  const [loaded, setLoaded] = useState(false);

  // refs used from the world callbacks (avoid stale closures)
  const seatRef = useRef<0 | 1>(0);
  const animRef = useRef(false);
  const pendingRef = useRef<any>(null);
  const lastBallsRef = useRef<StoredBall[]>(rackBalls(mode));
  const animatedShotNo = useRef(-1);
  const aiPendingRef = useRef(false);
  const aiBusyRef = useRef(false);
  const offsetRef = useRef(0);
  const practiceRef = useRef({ balls: rackBalls(mode), shots: 0 });
  const lastTickRef = useRef(-1);
  const applyRef = useRef<(v: any, delay?: number) => void>(() => undefined);
  const worldHandlers = useRef({
    onHud: (h: WorldHud) => setHud(h),
    onShot: (req: ShotRequest) => void handleShotRef.current(req),
    onMessage: (m: string) => setMsg(m),
    onAnimDone: (kind: "mine" | "theirs") => animDone(kind),
  });
  const handleShotRef = useRef<(req: ShotRequest) => Promise<void>>(async () => undefined);

  const buildMatchView = useCallback((v: any): MatchView => {
    const st = v.state;
    const seat = v.seat as 0 | 1;
    const active = v.status === "active" && st.winnerSeat === null;
    const opp = seat === 0 ? v.players?.guest : v.players?.host;
    return {
      mode: st.mode,
      tableId: st.mode === "snooker" ? "snooker-1" : "pool-1",
      balls: st.balls,
      myTurn: active && st.turn === seat,
      ballInHand: st.ballInHand,
      opponentName: opp?.name ?? "Opponent",
      opponentAppearance: randomAppearance(opp?.avatar ?? "opp"),
      opponentIsAi: !!v.isAi,
      opponentTurn: active && st.turn !== seat,
      seat,
    };
  }, []);

  const animDone = useCallback((kind: "mine" | "theirs") => {
    animRef.current = false;
    setAiThinking(false);
    if (practice) {
      lastBallsRef.current = practiceRef.current.balls;
      setLocalBalls(practiceRef.current.balls);
      return;
    }
    const v = viewRef.current;
    if (v) lastBallsRef.current = v.state.balls;
    void kind;
    const p = pendingRef.current;
    if (p) {
      pendingRef.current = null;
      applyRef.current(p);
    }
  }, [practice]);

  /** Applies authoritative server state. Animates any new shot exactly once. */
  const applyView = useCallback((v: any, delay = 0) => {
    const world = worldRef.current;
    if (!world || !v) return;
    if (delay > 0) {
      aiPendingRef.current = true;
      setTimeout(() => {
        aiPendingRef.current = false;
        applyRef.current(v, 0);
      }, delay);
      return;
    }
    viewRef.current = v;
    setView(v);
    seatRef.current = v.seat ?? 0;
    const st = v.state;
    if (animRef.current) {
      pendingRef.current = v;
      return;
    }
    if (st.lastShot && st.shotNo > animatedShotNo.current && animatedShotNo.current >= 0) {
      const kind = st.lastShot.seat === v.seat ? "mine" : "theirs";
      animRef.current = true;
      animatedShotNo.current = st.shotNo;
      world.setMatch(buildMatchView(v));
      world.playShot(lastBallsRef.current, st.lastShot.shot, st.lastShot.place, kind, 1);
      return;
    }
    animatedShotNo.current = st.shotNo;
    lastBallsRef.current = st.balls;
    world.setMatch(buildMatchView(v));
  }, [buildMatchView]);
  applyRef.current = applyView;

  const handleShot = useCallback(async (req: ShotRequest) => {
    setErr("");
    if (practice) {
      const pr = practiceRef.current;
      const table = tableFor(mode === "snooker" ? "snooker" : "pool");
      const bodies: BallBody[] = pr.balls.map((b) => ({ id: b.id, x: b.x, z: b.z, vx: 0, vz: 0, wx: 0, wy: 0, wz: 0, pocketed: b.pocketed }));
      const shot: ShotInput = { angle: req.angle, power: req.power, side: req.side, top: req.top };
      if (req.placeX !== undefined && req.placeZ !== undefined) {
        const c = bodies.find((b) => b.id === 0);
        if (c) {
          c.x = req.placeX;
          c.z = req.placeZ;
        }
      }
      const sim = simulateShot(table, bodies, shot);
      practiceRef.current.balls = sim.balls.map((b) => ({ id: b.id, x: b.x, z: b.z, pocketed: b.pocketed }));
      animRef.current = true;
      const world = worldRef.current!;
      world.setMatch({
        mode, tableId: mode === "snooker" ? "snooker-1" : "pool-1", balls: lastBallsRef.current, myTurn: true, ballInHand: "none",
        opponentName: "Practice", opponentAppearance: randomAppearance("practice"), opponentIsAi: false, opponentTurn: false, seat: 0,
      });
      world.playShot(lastBallsRef.current, shot, undefined, "mine", 1);
      return;
    }
    try {
      const res = await api<any>(`/api/match/${matchId}`, { action: "shot", ...req });
      applyView(res);
    } catch (e: any) {
      setErr(e.message);
      worldRef.current?.resetToAim();
    }
  }, [applyView, matchId, mode, practice]);
  handleShotRef.current = handleShot;

  // ---- mount the 3D world ----
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const world = new PoolWorld(el, {
      quality,
      cloth: me.cloth ? undefined : undefined,
      cue: me.cue,
      cb: {
        onHud: (h) => worldHandlers.current.onHud(h),
        onShot: (r) => worldHandlers.current.onShot(r),
        onMessage: (m) => worldHandlers.current.onMessage(m),
        onAnimDone: (k) => worldHandlers.current.onAnimDone(k),
      },
    });
    world.getAudio().setVolume(props.volume);
    worldRef.current = world;
    world.start();
    if (practice) {
      world.setMatch({
        mode, tableId: mode === "snooker" ? "snooker-1" : "pool-1", balls: practiceRef.current.balls, myTurn: true, ballInHand: "none",
        opponentName: "Practice", opponentAppearance: randomAppearance("practice"), opponentIsAi: false, opponentTurn: false, seat: 0,
      });
      lastBallsRef.current = practiceRef.current.balls;
      animatedShotNo.current = 0;
      setLoaded(true);
      setMsg("Practice: free shots, no opponent. Walk to the table and press E.");
    }
    return () => {
      world.dispose();
      worldRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- online: poll authoritative state ----
  useEffect(() => {
    if (practice || !matchId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const v = await api<any>(`/api/match/${matchId}`, undefined, "GET");
        if (stopped) return;
        offsetRef.current = v.serverTime - Date.now();
        setLoaded(true);
        if (!aiPendingRef.current) applyRef.current(v);
        if (v.state?.lastShot && v.status === "active" && v.isAi && v.state.turn === 1 && !animRef.current && !aiBusyRef.current && !aiPendingRef.current) {
          // nothing: AI call is triggered below
        }
        // AI turn: ask the server for the AI's move (server-side engine)
        if (v.isAi && v.status === "active" && v.state.turn === 1 && !animRef.current && !aiBusyRef.current && !aiPendingRef.current) {
          aiBusyRef.current = true;
          setAiThinking(true);
          try {
            const r = await api<any>(`/api/match/${matchId}`, { action: "ai" });
            applyRef.current(r, Math.min(4000, r.ai?.thinkMs ?? 1500));
          } catch (e: any) {
            setErr(e.message);
          } finally {
            aiBusyRef.current = false;
          }
        }
      } catch (e: any) {
        if (!stopped) setErr(e.message);
      }
      if (!stopped) timer = setTimeout(poll, 1000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [matchId, practice]);

  // clock
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  // keyboard: Escape pause, Enter chat
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") {
        setPaused((p) => !p);
        if (document.pointerLockElement) document.exitPointerLock();
      }
      if (e.code === "Enter" && !paused && !chatOpen) {
        e.preventDefault();
        setChatOpen(true);
        setTimeout(() => document.getElementById("chat-input")?.focus(), 30);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paused, chatOpen]);

  const serverNow = now + offsetRef.current;
  const st = view?.state;
  const remainingSec = st && view?.status === "active" ? Math.max(0, Math.ceil((st.turnDeadline - serverNow) / 1000)) : 0;

  // shot clock ticks
  useEffect(() => {
    if (!st || view?.status !== "active") return;
    if (remainingSec <= 10 && remainingSec !== lastTickRef.current) {
      lastTickRef.current = remainingSec;
      if (remainingSec <= 5 && remainingSec > 0) worldRef.current?.getAudio().countdown(false);
    }
  }, [remainingSec, st, view?.status]);

  // end of match: sound and refresh wallet
  const ended = !!view && view.status !== "active" && view.status !== "waiting";
  const won = ended && view.state.winnerSeat === view.seat;
  const drawn = ended && view.state.winnerSeat === -1;
  useEffect(() => {
    if (!ended) return;
    if (won) worldRef.current?.getAudio().win();
    else if (!drawn) worldRef.current?.getAudio().lose();
  }, [ended, won, drawn]);

  const sendChat = async (body: Record<string, unknown>) => {
    if (practice) return;
    try {
      const v = await api<any>(`/api/match/${matchId}`, { action: "chat", ...body });
      applyRef.current(v);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const forfeit = async () => {
    try {
      const v = await api<any>(`/api/match/${matchId}`, { action: "forfeit" });
      applyRef.current(v);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const resign = async () => {
    if (practice) return onExit();
    try {
      const v = await api<any>(`/api/match/${matchId}`, { action: "resign" });
      applyRef.current(v);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const setSpin = (side: number, top: number) => {
    setSpinState({ side, top });
    worldRef.current?.setSpin(side, top);
  };

  const onSpinPick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    const d = Math.hypot(x, y);
    if (d > 0.48) return;
    setSpin(Math.max(-0.5, Math.min(0.5, x)), Math.max(-0.5, Math.min(0.5, -y)));
  };

  const myScore = st ? st.scores?.[view.seat] ?? 0 : practiceRef.current.shots;
  const oppScore = st ? st.scores?.[view.seat === 0 ? 1 : 0] ?? 0 : 0;
  const myGroup = st && st.mode === "pool8" ? st.groups?.[view.seat] : null;
  const myTurn = !!view && view.status === "active" && st.turn === view.seat && !animRef.current;
  const oppTurnLabel = view?.isAi ? "AI" : view?.players?.[view.seat === 0 ? "guest" : "host"]?.name ?? "Opponent";
  const oppName = view ? (view.seat === 0 ? view.players?.guest?.name : view.players?.host?.name) ?? "Opponent" : "Practice";
  const youName = me.name;
  const turnLabel = practice ? "Practice" : myTurn ? "Your turn" : aiThinking ? "AI is thinking..." : `${oppTurnLabel}'s turn`;
  const scoreLabel = mode === "snooker" ? "Points" : "Balls";
  const ballsLeft = st ? st.balls.filter((b: StoredBall) => !b.pocketed && b.id !== 0).length : 15;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-black text-white select-none">
      <div ref={containerRef} className="absolute inset-0" />

      {/* top scoreboard */}
      <div className="pointer-events-none absolute left-0 right-0 top-0 flex items-start justify-between gap-4 p-4">
        <div className="pointer-events-auto rounded-xl bg-black/60 px-4 py-2 backdrop-blur">
          <div className="text-xs uppercase tracking-widest text-amber-300">{youName} {myGroup ? `· ${myGroup}` : ""}</div>
          <div className="text-3xl font-bold tabular-nums">{myScore}</div>
          <div className="text-[11px] text-white/60">{scoreLabel}{mode !== "snooker" ? ` · ${ballsLeft} left` : ""}</div>
        </div>
        <div className="flex flex-col items-center gap-1">
          <div className="rounded-full bg-black/60 px-4 py-1 text-sm font-semibold">{MODE_NAMES[practice ? "practice" : mode]} {view?.kind ? `· ${view.kind}` : ""}</div>
          <div className={`rounded-full px-4 py-1 text-sm font-bold ${myTurn ? "bg-emerald-500/90" : "bg-slate-700/80"}`}>{turnLabel}</div>
          {!practice && view?.status === "active" && (
            <div
              className={`rounded-lg px-4 py-1 font-mono text-2xl font-bold tabular-nums ${remainingSec <= 5 ? "animate-pulse bg-red-600" : remainingSec <= 10 ? "bg-orange-500" : "bg-black/60"}`}
            >
              {remainingSec}s
            </div>
          )}
          {st?.mode === "snooker" && <div className="text-xs text-white/80">Next: {st.snookerPhase === "red" ? "red" : "colour"}</div>}
        </div>
        <div className="pointer-events-auto rounded-xl bg-black/60 px-4 py-2 text-right backdrop-blur">
          <div className="text-xs uppercase tracking-widest text-sky-300">
            {oppName} {view?.isAi && <span className="ml-1 rounded bg-sky-600 px-1.5 py-0.5 text-[10px] text-white">AI</span>}
          </div>
          <div className="text-3xl font-bold tabular-nums">{oppScore}</div>
          <div className="text-[11px] text-white/60">{st ? `Break ${st.breakNow?.[view.seat === 0 ? 1 : 0] ?? 0}` : ""}</div>
        </div>
      </div>

      {/* status line */}
      <div className="pointer-events-none absolute left-1/2 top-[190px] w-[min(680px,90vw)] -translate-x-1/2 text-center">
        {(msg || st?.message) && <div className="inline-block rounded-lg bg-black/55 px-4 py-2 text-sm">{st?.message && view ? st.message : msg}</div>}
        {err && <div className="mt-2 inline-block rounded-lg bg-red-700/80 px-4 py-2 text-sm">{err}</div>}
      </div>

      {/* disconnection banner */}
      {view && !practice && !view.opponent?.connected && view.status === "active" && (
        <div className="absolute left-1/2 top-1/2 z-10 w-[min(420px,90vw)] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-slate-900/95 p-5 text-center shadow-2xl">
          <div className="text-lg font-bold">Opponent reconnecting...</div>
          <div className="mt-1 text-sm text-white/70">
            Connection lost for {Math.round((view.opponent.disconnectedMs ?? 0) / 1000)}s. Grace period: 60 seconds. Your match is saved.
          </div>
          {view.opponent.canClaimForfeit ? (
            <button onClick={forfeit} className="mt-4 rounded-lg bg-emerald-500 px-5 py-2 font-bold text-black">Claim victory by forfeit</button>
          ) : (
            <div className="mt-3 text-xs text-white/50">The match continues automatically if they reconnect.</div>
          )}
        </div>
      )}

      {/* bottom-left: chat & hints */}
      <div className="absolute bottom-4 left-4 flex w-[min(360px,40vw)] flex-col gap-2">
        {!practice && (
          <div className="pointer-events-auto rounded-xl bg-black/55 p-2 text-sm backdrop-blur">
            <div className="max-h-28 space-y-1 overflow-y-auto text-xs">
              {(st?.chat ?? []).slice(-8).map((c: any, i: number) => (
                <div key={i} className={c.seat === view.seat ? "text-emerald-200" : "text-sky-200"}>
                  <span className="font-semibold">{c.seat === view.seat ? youName : oppName}:</span> {c.text}
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {QUICK.slice(0, 6).map(([k, label]) => (
                <button key={k} onClick={() => sendChat({ quick: k })} className="rounded bg-white/10 px-2 py-0.5 text-[11px] hover:bg-white/20">{label}</button>
              ))}
            </div>
            {chatOpen && (
              <form
                className="mt-2 flex gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (chatText.trim()) sendChat({ text: chatText.trim() });
                  setChatText("");
                  setChatOpen(false);
                }}
              >
                <input id="chat-input" value={chatText} onChange={(e) => setChatText(e.target.value)} maxLength={140} placeholder="Type a message..." className="flex-1 rounded bg-black/60 px-2 py-1 text-sm outline-none" />
              </form>
            )}
          </div>
        )}
        <div className="pointer-events-none rounded-lg bg-black/50 px-3 py-2 text-xs text-white/85">{hud?.hint}</div>
      </div>

      {/* power meter and spin control */}
      {hud?.mode === "aim" && (
        <div className="pointer-events-none absolute right-8 top-1/2 h-64 w-5 -translate-y-1/2 overflow-hidden rounded-full bg-black/60">
          <div className="absolute bottom-0 w-full bg-gradient-to-t from-emerald-500 via-amber-400 to-red-500" style={{ height: `${Math.round((hud?.power ?? 0) * 100)}%` }} />
        </div>
      )}
      <div className="absolute bottom-4 right-4 flex flex-col items-center gap-2">
        <div onClick={onSpinPick} className="relative h-28 w-28 cursor-crosshair rounded-full border-2 border-white/40 bg-white/90 shadow-lg">
          <div className="absolute left-1/2 top-1/2 h-px w-full -translate-x-1/2 bg-slate-400/50" />
          <div className="absolute left-1/2 top-1/2 h-full w-px -translate-y-1/2 bg-slate-400/50" />
          <div className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500" style={{ left: `${50 + spin.side * 100}%`, top: `${50 - spin.top * 100}%` }} />
        </div>
        <div className="text-[11px] text-white/70">Spin (click) · {(spin.side * 100).toFixed(0)}/{(spin.top * 100).toFixed(0)}</div>
        <button onClick={() => setSpin(0, 0)} className="rounded bg-white/10 px-2 py-0.5 text-xs">Centre</button>
        {mode !== "snooker" && !practice && (
          <button onClick={() => worldRef.current?.replayLast(0.4)} className="rounded bg-white/10 px-2 py-0.5 text-xs">Slow replay</button>
        )}
        {practice && (
          <button onClick={() => { practiceRef.current.balls = rackBalls(mode); lastBallsRef.current = practiceRef.current.balls; worldRef.current?.setMatch({ mode, tableId: mode === "snooker" ? "snooker-1" : "pool-1", balls: practiceRef.current.balls, myTurn: true, ballInHand: "none", opponentName: "Practice", opponentAppearance: randomAppearance("practice"), opponentIsAi: false, opponentTurn: false, seat: 0 }); }} className="rounded bg-white/10 px-2 py-0.5 text-xs">Reset rack</button>
        )}
      </div>

      {/* top-left hud: quick actions */}
      <div className="absolute left-4 top-4 mt-[150px] flex gap-2 text-xs">
        <button onClick={() => setPaused(true)} className="rounded bg-black/60 px-3 py-1">Menu (Esc)</button>
        {!practice && view?.status === "active" && <button onClick={resign} className="rounded bg-black/60 px-3 py-1">Resign</button>}
      </div>

      {/* loading */}
      {!loaded && (
        <div className="absolute inset-0 grid place-items-center bg-black/70">
          <div className="text-lg">Loading the club...</div>
        </div>
      )}

      {/* pause */}
      {paused && (
        <div className="absolute inset-0 grid place-items-center bg-black/70 backdrop-blur-sm">
          <div className="w-[min(360px,90vw)] space-y-3 rounded-2xl bg-slate-900 p-6 text-center">
            <div className="text-xl font-bold">Paused</div>
            <div className="text-sm text-white/60">WASD move · Mouse look · Shift run · E interact · C cue hold · F chalk · Q leave table · Enter chat</div>
            <button onClick={() => setPaused(false)} className="w-full rounded-lg bg-emerald-500 py-2 font-bold text-black">Resume</button>
            <button onClick={() => { setPaused(false); onExit(); }} className="w-full rounded-lg bg-white/10 py-2">{practice ? "Leave practice" : "Leave match screen"}</button>
            {!practice && <div className="text-xs text-white/40">Leaving does not forfeit the match; resign to concede.</div>}
          </div>
        </div>
      )}

      {/* match end */}
      {ended && (
        <div className="absolute inset-0 grid place-items-center bg-black/75 backdrop-blur-sm">
          <div className="w-[min(420px,90vw)] space-y-3 rounded-2xl bg-slate-900 p-6 text-center shadow-2xl">
            <div className={`text-3xl font-extrabold ${won ? "text-emerald-400" : drawn ? "text-amber-300" : "text-red-400"}`}>
              {won ? "VICTORY" : drawn ? "DRAW" : "DEFEAT"}
            </div>
            <div className="text-sm text-white/70">{view.endReason === "forfeit_disconnect" ? "Opponent disconnected." : view.endReason === "resigned" ? "Resignation." : st?.message}</div>
            <div className="text-sm">Score {myScore} - {oppScore}{st?.highBreak ? ` · Best break ${st.highBreak[view.seat]}` : ""}</div>
            {view.kind === "ranked" && !view.isAi && <div className="text-xs text-amber-300">Ranked result recorded by the server.</div>}
            {view.isAi && <div className="text-xs text-sky-300">Played against AI: no rank points.</div>}
            <div className="flex gap-2">
              <button onClick={() => worldRef.current?.replayLast(0.5)} className="flex-1 rounded-lg bg-white/10 py-2">Replay last shot</button>
              <button onClick={onExit} className="flex-1 rounded-lg bg-emerald-500 py-2 font-bold text-black">Back to lobby</button>
            </div>
          </div>
        </div>
      )}
      {hud && hud.nearMatchTable === false && hud.mode === "walk" && !practice && view?.status === "active" && !myTurn && null}
      {hud?.mode === "walk" && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80" />
      )}
      <div className="sr-only">{me.id}{aiThinking ? "ai" : ""}</div>
    </div>
  );
}
