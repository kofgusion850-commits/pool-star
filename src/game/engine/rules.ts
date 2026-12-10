/**
 * Official-style rule engines for 8-ball, 9-ball and snooker.
 * Shared by the client (preview / local play) and the server (authoritative).
 */
import {
  BallBody,
  SimEvent,
  ShotInput,
  TableConfig,
  isPlacementValid,
  makeBall,
  simulateShot,
  tableFor,
} from "./physics";

export type GameMode = "pool8" | "pool9" | "snooker";
export type Seat = 0 | 1;
export type BallZone = "none" | "anywhere" | "d";

export interface StoredBall {
  id: number;
  x: number;
  z: number;
  pocketed: boolean;
}

export interface LastShot {
  seat: Seat;
  shot: ShotInput;
  place?: { x: number; z: number };
  foul: boolean;
  reason: string;
  potted: number[];
  points: number;
}

export interface ChatLine {
  seat: Seat;
  text: string;
  kind: "quick" | "text";
  t: number;
}

export interface MatchState {
  mode: GameMode;
  balls: StoredBall[];
  turn: Seat;
  scores: [number, number];
  groups: [string | null, string | null];
  ballInHand: BallZone;
  snookerPhase: "red" | "color";
  breakNow: [number, number];
  highBreak: [number, number];
  fouls: [number, number];
  shotNo: number;
  winnerSeat: Seat | -1 | null;
  frameOver: boolean;
  lastShot: LastShot | null;
  message: string;
  turnSeconds: number;
  turnDeadline: number;
  lastSeen: [number, number];
  chat: ChatLine[];
  started: boolean;
  disconnectNotice: string | null;
}

export const TURN_SECONDS: Record<GameMode, number> = {
  pool8: 30,
  pool9: 30,
  snooker: 45,
};

export const SNOOKER_VALUES: Record<number, number> = {
  16: 2,
  17: 3,
  18: 4,
  19: 5,
  20: 6,
  21: 7,
};

export function snookerValue(id: number): number {
  if (id >= 1 && id <= 15) return 1;
  return SNOOKER_VALUES[id] ?? 0;
}

const SNOOKER_SPOTS: Record<number, [number, number]> = {
  16: [-1.0475, 0.2915], // yellow
  17: [-1.0475, -0.2915], // green
  18: [-1.0475, 0], // brown
  19: [0, 0], // blue
  20: [0.73, 0], // pink
  21: [1.4605, 0], // black
};

const POOL_FOOT_SPOT: [number, number] = [0.635, 0];
const POOL_HEAD_SPOT: [number, number] = [-0.635, 0];

export function toBodies(balls: StoredBall[]): BallBody[] {
  return balls.map((b) => ({ ...makeBall(b.id, b.x, b.z), pocketed: b.pocketed }));
}

function toStored(bodies: BallBody[]): StoredBall[] {
  return bodies.map((b) => ({ id: b.id, x: round(b.x), z: round(b.z), pocketed: b.pocketed }));
}

function round(v: number) {
  return Math.round(v * 1e6) / 1e6;
}

function rackRows(
  table: TableConfig,
  rows: number[][],
  apex: [number, number],
  dirX: number,
): StoredBall[] {
  const R = table.R;
  const out: StoredBall[] = [];
  const spacing = 2 * R * 1.0005;
  rows.forEach((row, r) => {
    row.forEach((id, k) => {
      const x = apex[0] + dirX * r * spacing * Math.sqrt(3) / 2;
      const z = apex[1] + (k - (row.length - 1) / 2) * spacing;
      out.push({ id, x: round(x), z: round(z), pocketed: false });
    });
  });
  return out;
}

export function rackBalls(mode: GameMode): StoredBall[] {
  if (mode === "snooker") {
    const table = tableFor("snooker");
    const reds: number[][] = [];
    let n = 1;
    for (let r = 0; r < 5; r++) {
      reds.push(Array.from({ length: r + 1 }, () => 0));
      n++;
    }
    // fill red ids 1..15 in triangle order
    let id = 1;
    const rowsIds = reds.map((row) => row.map(() => id++));
    const balls = rackRows(table, rowsIds, [0.73 + 2 * table.R + 0.0005, 0], 1);
    for (const [key, [x, z]] of Object.entries(SNOOKER_SPOTS)) {
      balls.push({ id: Number(key), x, z, pocketed: false });
    }
    balls.push({ id: 0, x: 0.35, z: 0.2915, pocketed: false });
    return balls.sort((a, b) => a.id - b.id);
  }
  const table = tableFor("pool");
  const cue: StoredBall = { id: 0, x: POOL_HEAD_SPOT[0], z: POOL_HEAD_SPOT[1], pocketed: false };
  if (mode === "pool9") {
    const rows = [[1], [2, 3], [4, 9, 5], [6, 7], [8]];
    return [cue, ...rackRows(table, rows, POOL_FOOT_SPOT, 1)];
  }
  const rows = [[1], [2, 9], [3, 8, 10], [4, 11, 12, 5], [6, 13, 7, 14, 15]];
  return [cue, ...rackRows(table, rows, POOL_FOOT_SPOT, 1)];
}

export function newMatchState(mode: GameMode, now: number): MatchState {
  const snooker = mode === "snooker";
  return {
    mode,
    balls: rackBalls(mode),
    turn: 0,
    scores: [0, 0],
    groups: [null, null],
    ballInHand: snooker ? "d" : "none",
    snookerPhase: "red",
    breakNow: [0, 0],
    highBreak: [0, 0],
    fouls: [0, 0],
    shotNo: 0,
    winnerSeat: null,
    frameOver: false,
    lastShot: null,
    message: snooker ? "Frame start. Place the cue ball in the D." : "Break shot.",
    turnSeconds: TURN_SECONDS[mode],
    turnDeadline: now + TURN_SECONDS[mode] * 1000,
    lastSeen: [now, now],
    chat: [],
    started: true,
    disconnectNotice: null,
  };
}

export interface ShotRequest extends ShotInput {
  placeX?: number;
  placeZ?: number;
}

export type ApplyResult = { ok: true; state: MatchState; foul: boolean; reason: string } | { ok: false; error: string };

export function validateShotInput(s: ShotRequest): string | null {
  const fin = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!fin(s.angle) || !fin(s.power) || !fin(s.side) || !fin(s.top)) return "Malformed shot";
  if (s.power < 0 || s.power > 1) return "Power out of range";
  if (Math.abs(s.side) > 0.5 || Math.abs(s.top) > 0.5) return "Tip offset out of range";
  return null;
}

/** Apply a shot submitted by `seat`. Always re-simulates on the authoritative table. */
export function applyShot(state: MatchState, seat: Seat, req: ShotRequest, now: number): ApplyResult {
  if (state.frameOver || state.winnerSeat !== null) return { ok: false, error: "Match already finished" };
  if (seat !== state.turn) return { ok: false, error: "Not your turn" };
  const bad = validateShotInput(req);
  if (bad) return { ok: false, error: bad };

  const table = tableFor(state.mode === "snooker" ? "snooker" : "pool");
  const bodies = toBodies(state.balls);
  const cue = bodies.find((b) => b.id === 0)!;

  if (state.ballInHand !== "none") {
    if (typeof req.placeX !== "number" || typeof req.placeZ !== "number") {
      return { ok: false, error: "Cue ball must be placed first" };
    }
    const zone = state.ballInHand === "d" ? "d" : "anywhere";
    if (!isPlacementValid(table, bodies, req.placeX, req.placeZ, zone)) {
      return { ok: false, error: "Invalid cue ball placement" };
    }
    cue.x = req.placeX;
    cue.z = req.placeZ;
    cue.pocketed = false;
  } else if (cue.pocketed) {
    return { ok: false, error: "Cue ball is not on the table" };
  }

  const pre = bodies.map((b) => ({ ...b }));
  const sim = simulateShot(table, pre, req, { recordFrames: false });
  const outcome =
    state.mode === "snooker"
      ? resolveSnooker(state, seat, sim.balls, sim.events)
      : resolvePool(state, seat, sim.balls, sim.events, state.mode === "pool9");

  const next = outcome.state;
  next.balls = toStored(sim.balls);
  next.shotNo = state.shotNo + 1;
  next.lastShot = {
    seat,
    shot: { angle: req.angle, power: req.power, side: req.side, top: req.top },
    place: typeof req.placeX === "number" && typeof req.placeZ === "number" && state.ballInHand !== "none"
      ? { x: req.placeX, z: req.placeZ }
      : undefined,
    foul: outcome.foul,
    reason: outcome.reason,
    potted: outcome.potted,
    points: outcome.points,
  };
  next.message = outcome.reason;
  next.lastSeen = [...state.lastSeen] as [number, number];
  next.disconnectNotice = null;
  // server-controlled shot clock restarts for whoever is now to play
  next.turnDeadline = now + next.turnSeconds * 1000;
  return { ok: true, state: next, foul: outcome.foul, reason: outcome.reason };
}

interface Outcome {
  state: MatchState;
  foul: boolean;
  reason: string;
  potted: number[];
  points: number;
}

function cloneState(s: MatchState): MatchState {
  return JSON.parse(JSON.stringify(s)) as MatchState;
}

function shotFacts(bodies: BallBody[], events: SimEvent[]) {
  let firstContact: number | null = null;
  let firstIdx = -1;
  events.forEach((e, i) => {
    if (firstIdx === -1 && e.t === "ball" && (e.a === 0 || e.b === 0)) {
      firstIdx = i;
      firstContact = e.a === 0 ? e.b : e.a;
    }
  });
  const cushionAfter = firstIdx >= 0 && events.some((e, i) => i > firstIdx && e.t === "cushion");
  const potted = events.filter((e): e is Extract<SimEvent, { t: "pocket" }> => e.t === "pocket").map((e) => e.a);
  const cueScratch = bodies.find((b) => b.id === 0)?.pocketed ?? true;
  return { firstContact, cushionAfter, potted, cueScratch, contacted: firstIdx >= 0 };
}

/** Changes the seat to move. The deadline is refreshed by applyShot with server time. */
function setTurn(s: MatchState, seat: Seat, _now: number) {
  s.turn = seat;
}

function resolvePool(
  prev: MatchState,
  seat: Seat,
  bodies: BallBody[],
  events: SimEvent[],
  nine: boolean,
): Outcome {
  const s = cloneState(prev);
  const opp: Seat = seat === 0 ? 1 : 0;
  const pre = prev.balls.filter((b) => !b.pocketed && b.id !== 0);
  const facts = shotFacts(bodies, events);
  const potted = facts.potted.filter((id) => id !== 0);
  let foul = false;
  let reason = "";

  if (facts.cueScratch) {
    foul = true;
    reason = "Scratch: cue ball pocketed";
  } else if (nine) {
    const lowest = Math.min(...pre.map((b) => b.id));
    if (facts.firstContact === null) {
      foul = true;
      reason = "Foul: no ball hit";
    } else if (facts.firstContact !== lowest) {
      foul = true;
      reason = `Foul: must hit ball ${lowest} first`;
    }
  } else {
    const myGroup = prev.groups[seat];
    const ownLeft = myGroup ? pre.filter((b) => groupOf(b.id) === myGroup) : [];
    const legal = !myGroup ? pre.filter((b) => b.id !== 8).map((b) => b.id) : ownLeft.length ? ownLeft.map((b) => b.id) : [8];
    if (facts.firstContact === null) {
      foul = true;
      reason = "Foul: no ball hit";
    } else if (!legal.includes(facts.firstContact)) {
      foul = true;
      reason = facts.firstContact === 8 ? "Foul: 8-ball hit first" : "Foul: wrong ball hit first";
    }
  }

  if (!foul && facts.firstContact !== null && potted.length === 0 && !facts.cushionAfter) {
    foul = true;
    reason = "Foul: no ball pocketed and no cushion contacted";
  }

  if (!nine) {
    // assign groups on first legal pot in open play
    if (!foul && !s.groups[seat]) {
      const firstType = potted.map(groupOf).find((g) => g !== null) ?? null;
      if (firstType) {
        s.groups[seat] = firstType;
        s.groups[opp] = firstType === "solids" ? "stripes" : "solids";
      }
    }
  }

  // Respot 9-ball on foul, otherwise balls stay down.
  if (nine && foul && potted.includes(9)) {
    respotBall(bodies, 9, POOL_FOOT_SPOT);
    s.balls = toStored(bodies);
    reason += " (9-ball respotted)";
  }

  const eightPotted = potted.includes(8);
  if (eightPotted && !nine) {
    const grp = s.groups[seat];
    const ownLeft = grp
      ? bodies.filter((b) => !b.pocketed && groupOf(b.id) === grp).length
      : 1;
    const won = !foul && grp !== null && ownLeft === 0;
    s.winnerSeat = won ? seat : opp;
    s.frameOver = true;
    reason = won ? "8-ball pocketed legally. You win!" : foul ? "8-ball pocketed on a foul. You lose." : "8-ball pocketed early. You lose.";
    s.lastShot = null;
    return finishOutcome(s, seat, foul, reason, potted, potted.length);
  }
  if (nine && potted.includes(9) && !foul) {
    s.winnerSeat = seat;
    s.frameOver = true;
    reason = "9-ball pocketed legally. You win!";
    return finishOutcome(s, seat, foul, reason, potted, potted.length);
  }

  if (foul) {
    s.fouls[seat] += 1;
    if (!reason) reason = "Foul";
    if (facts.cueScratch) {
      // cue ball comes back in hand for opponent
    }
    s.ballInHand = "anywhere";
    s.breakNow[seat] = 0;
    setTurn(s, opp, Date.now());
    return finishOutcome(s, opp, true, reason, potted, 0);
  }

  // legal shot
  const continues = potted.length > 0;
  if (continues) {
    s.breakNow[seat] += potted.length;
    s.highBreak[seat] = Math.max(s.highBreak[seat], s.breakNow[seat]);
    reason = `${potted.length} ball${potted.length > 1 ? "s" : ""} pocketed. Continue.`;
    s.ballInHand = "none";
    return finishOutcome(s, seat, false, reason, potted, potted.length, true);
  }
  s.breakNow[seat] = 0;
  s.ballInHand = "none";
  reason = reason || "No pot. Turn passes.";
  setTurn(s, opp, Date.now());
  return finishOutcome(s, opp, false, reason, potted, 0);
}

function finishOutcome(
  s: MatchState,
  _turnSeat: Seat,
  foul: boolean,
  reason: string,
  potted: number[],
  points: number,
  _keepTurn = false,
): Outcome {
  return { state: s, foul, reason, potted, points };
}

function groupOf(id: number): "solids" | "stripes" | null {
  if (id >= 1 && id <= 7) return "solids";
  if (id >= 9 && id <= 15) return "stripes";
  return null;
}

function respotBall(bodies: BallBody[], id: number, spot: [number, number]) {
  const b = bodies.find((x) => x.id === id);
  if (!b) return;
  let x = spot[0];
  const z = spot[1];
  for (let k = 0; k < 40; k++) {
    const blocked = bodies.some((o) => o.id !== id && !o.pocketed && Math.hypot(o.x - x, o.z - z) < 2 * 0.028575 + 0.001);
    if (!blocked) break;
    x -= 0.06;
  }
  b.x = x;
  b.z = z;
  b.pocketed = false;
  b.vx = 0;
  b.vz = 0;
}

/** Deterministic free position for a red re-spotted after a foul (inside the pack area). */
function freeRedSlot(bodies: BallBody[], R: number): [number, number] {
  const slots = rackBalls("snooker").filter((b) => b.id >= 1 && b.id <= 15);
  for (const slot of slots) {
    const blocked = bodies.some((o) => o.id !== slot.id && !o.pocketed && Math.hypot(o.x - slot.x, o.z - slot.z) < 2 * R + 0.001);
    if (!blocked) return [slot.x, slot.z];
  }
  return [0.9, 0];
}

function spotFreeOrNext(bodies: BallBody[], id: number, R: number) {
  const spot = SNOOKER_SPOTS[id];
  let x = spot[0];
  const z = spot[1];
  // move towards the blue spot until the spot is clear
  for (let k = 0; k < 60; k++) {
    const blocked = bodies.some((o) => o.id !== id && !o.pocketed && o.id !== 0 && Math.hypot(o.x - x, o.z - z) < 2 * R + 0.001);
    const blockedCue = bodies.some((o) => o.id === 0 && !o.pocketed && Math.hypot(o.x - x, o.z - z) < 2 * R + 0.001);
    if (!blocked && !blockedCue) break;
    x = x > 0 ? x - 2 * R : x + 2 * R;
  }
  return [x, z] as [number, number];
}

function resolveSnooker(prev: MatchState, seat: Seat, bodies: BallBody[], events: SimEvent[]): Outcome {
  const s = cloneState(prev);
  const opp: Seat = seat === 0 ? 1 : 0;
  const table = tableFor("snooker");
  const pre = prev.balls.filter((b) => !b.pocketed && b.id !== 0);
  const reds = pre.filter((b) => b.id >= 1 && b.id <= 15);
  const colours = pre.filter((b) => b.id >= 16).sort((a, b) => a.id - b.id);
  const facts = shotFacts(bodies, events);
  const potted = facts.potted.filter((id) => id !== 0);

  let target: number[];
  if (reds.length > 0) {
    target = prev.snookerPhase === "red" ? reds.map((b) => b.id) : colours.map((b) => b.id);
  } else {
    target = colours.length ? [colours[0].id] : [];
  }

  let foul = false;
  let reason = "";
  let foulValue = 4;
  if (facts.cueScratch) {
    foul = true;
    reason = "Foul: cue ball pocketed";
  } else if (facts.firstContact === null) {
    foul = true;
    reason = "Foul: no ball hit";
  } else if (!target.includes(facts.firstContact)) {
    foul = true;
    reason = "Foul: wrong ball first";
    foulValue = Math.max(4, snookerValue(facts.firstContact), ...target.map(snookerValue).slice(0, 1));
  }

  if (foul) {
    // any ball potted in a foul is respotted
    for (const id of potted) {
      if (id >= 16) {
        const [x, z] = spotFreeOrNext(bodies, id, table.R);
        const b = bodies.find((q) => q.id === id)!;
        b.x = x;
        b.z = z;
        b.pocketed = false;
      } else if (id >= 1 && id <= 15) {
        const b = bodies.find((q) => q.id === id)!;
        const [x, z] = freeRedSlot(bodies, table.R);
        b.x = x;
        b.z = z;
        b.pocketed = false;
      }
    }
    s.scores[opp] += foulValue;
    s.fouls[seat] += 1;
    s.breakNow[seat] = 0;
    s.ballInHand = "d";
    s.balls = toStored(bodies);
    setTurn(s, opp, Date.now());
    return { state: s, foul: true, reason: `${reason} (+${foulValue} to opponent)`, potted, points: 0 };
  }

  // legal shot: score
  let pts = 0;
  let phase = prev.snookerPhase;
  const legalPots = potted.filter((id) => id >= 1);
  const redsAfter = reds.filter((b) => !potted.includes(b.id)).length;
  for (const id of legalPots) {
    if (id <= 15) {
      pts += 1;
      phase = "color";
    } else {
      pts += snookerValue(id);
      if (redsAfter > 0) {
        const b = bodies.find((q) => q.id === id)!;
        const [x, z] = spotFreeOrNext(bodies, id, table.R);
        b.x = x;
        b.z = z;
        b.pocketed = false;
      }
      phase = "red";
    }
  }
  s.scores[seat] += pts;
  s.snookerPhase = phase;
  s.balls = toStored(bodies);
  s.ballInHand = "none";

  // frame end checks
  const remainingReds = bodies.filter((b) => !b.pocketed && b.id >= 1 && b.id <= 15).length;
  const remainingColours = bodies.filter((b) => !b.pocketed && b.id >= 16).length;
  const remainingPoints =
    remainingReds * 8 + bodies.filter((b) => !b.pocketed && b.id >= 16).reduce((a, b) => a + snookerValue(b.id), 0);
  if (remainingReds === 0 && remainingColours === 0) {
    s.frameOver = true;
    s.winnerSeat = s.scores[0] === s.scores[1] ? -1 : s.scores[0] > s.scores[1] ? 0 : 1;
    return { state: s, foul: false, reason: "Frame complete", potted, points: pts };
  }
  if (Math.abs(s.scores[0] - s.scores[1]) > remainingPoints) {
    s.frameOver = true;
    s.winnerSeat = s.scores[0] > s.scores[1] ? 0 : 1;
    return { state: s, foul: false, reason: "Frame conceded on unreachable score", potted, points: pts };
  }

  if (legalPots.length > 0) {
    s.breakNow[seat] += pts;
    s.highBreak[seat] = Math.max(s.highBreak[seat], s.breakNow[seat]);
    return { state: s, foul: false, reason: `+${pts} points. Continue.`, potted, points: pts };
  }
  s.breakNow[seat] = 0;
  setTurn(s, opp, Date.now());
  return { state: s, foul: false, reason: "No pot. Turn passes.", potted, points: 0 };
}

/** Server-side turn timeout: automatic foul / loss of turn. */
export function applyTimeout(state: MatchState, now: number): MatchState | null {
  if (state.frameOver || state.winnerSeat !== null) return null;
  if (now < state.turnDeadline) return null;
  const s = cloneState(state);
  const seat = s.turn;
  const opp: Seat = seat === 0 ? 1 : 0;
  s.fouls[seat] += 1;
  s.breakNow[seat] = 0;
  if (s.mode === "snooker") {
    s.scores[opp] += 4;
    s.ballInHand = "d";
  } else {
    s.ballInHand = "anywhere";
  }
  s.lastShot = { seat, shot: { angle: 0, power: 0, side: 0, top: 0 }, foul: true, reason: "Shot timer expired", potted: [], points: 0 };
  s.message = "Shot timer expired - turn lost";
  setTurn(s, opp, now);
  return s;
}

/** Cue placement that is always legal (used by AI and timeouts). */
export function defaultPlacement(state: MatchState): { x: number; z: number } | null {
  const table = tableFor(state.mode === "snooker" ? "snooker" : "pool");
  const bodies = toBodies(state.balls);
  const zone = state.ballInHand === "d" ? "d" : "anywhere";
  const cands: Array<[number, number]> = zone === "d"
    ? [[-1.1, 0], [-1.1, 0.12], [-1.1, -0.12], [-1.2, 0], [-1.0, 0.2]]
    : [[-0.635, 0], [-0.3, 0], [0, 0], [0.3, 0.2], [-0.6, -0.2]];
  for (const [x, z] of cands) {
    if (isPlacementValid(table, bodies, x, z, zone)) return { x, z };
  }
  return null;
}
