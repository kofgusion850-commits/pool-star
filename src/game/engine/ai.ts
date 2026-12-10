/**
 * Computer opponent. Uses ONLY public match state, produces shot inputs and
 * evaluates them by running the same physics + rules as a human shot
 * (via applyShot). It never edits balls or physics.
 *
 * Difficulty levels 0..11 map to the rank tiers:
 * 0 Noob, 1 Beginner, 2 Amateur, 3 Intermediate, 4 Advanced, 5 Expert,
 * 6 Master, 7 Grand Master, 8 Epic, 9 Legendary, 10 Mythic, 11 Champion.
 */
import { applyShot, defaultPlacement, MatchState, Seat, ShotRequest, toBodies } from "./rules";
import { isPlacementValid, tableFor } from "./physics";

export const AI_NAMES = [
  "Noob AI",
  "Beginner AI",
  "Amateur AI",
  "Intermediate AI",
  "Advanced AI",
  "Expert AI",
  "Master AI",
  "Grand Master AI",
  "Epic AI",
  "Legendary AI",
  "Mythic AI",
  "Champion AI",
];

export interface AIDecision {
  shot: ShotRequest;
  thinkMs: number;
  note: string;
}

interface Candidate {
  req: ShotRequest;
  value: number;
  note: string;
}

function gauss(rng: () => number) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function targetsFor(state: MatchState, seat: Seat): number[] {
  const onTable = state.balls.filter((b) => !b.pocketed && b.id !== 0);
  if (state.mode === "pool9") {
    const lowest = Math.min(...onTable.map((b) => b.id));
    return [lowest];
  }
  if (state.mode === "pool8") {
    const grp = state.groups[seat];
    const ids = onTable.map((b) => b.id);
    if (!grp) return ids.filter((id) => id !== 8);
    const own = ids.filter((id) => (grp === "solids" ? id >= 1 && id <= 7 : id >= 9 && id <= 15));
    return own.length ? own : [8];
  }
  // snooker
  const reds = onTable.filter((b) => b.id >= 1 && b.id <= 15).map((b) => b.id);
  const colours = onTable.filter((b) => b.id >= 16).map((b) => b.id).sort((a, b) => a - b);
  if (reds.length > 0) return state.snookerPhase === "red" ? reds : colours;
  return colours.length ? [colours[0]] : [];
}

export function chooseAIShot(
  state: MatchState,
  seat: Seat,
  level: number,
  rng: () => number = Math.random,
  now: number = Date.now(),
): AIDecision {
  const L = Math.max(0, Math.min(11, Math.round(level)));
  const table = tableFor(state.mode === "snooker" ? "snooker" : "pool");
  const R = table.R;
  const deadline = Date.now() + 1400 + L * 60;
  const bodies = toBodies(state.balls);
  const cue = bodies.find((b) => b.id === 0)!;
  const targets = targetsFor(state, seat);
  const zone = state.ballInHand === "d" ? "d" : "anywhere";
  const candidates: Candidate[] = [];

  const opp: Seat = seat === 0 ? 1 : 0;
  const scoreOf = (next: MatchState) => {
    // evaluation of resulting position from the viewpoint of `seat`
    let v = 0;
    if (next.winnerSeat === seat) return 100000;
    if (next.winnerSeat !== null && next.winnerSeat !== -1) return -100000;
    const dMine = next.scores[seat] - state.scores[seat];
    const dOpp = next.scores[opp] - state.scores[opp];
    v += dMine * 12 - dOpp * 12;
    const last = next.lastShot;
    if (last && last.foul && last.seat === seat) v -= 60;
    if (next.turn === seat) {
      // still our turn: reward a good cue ball position for the next target
      const cueNow = next.balls.find((b) => b.id === 0);
      const remaining = next.balls.filter((b) => !b.pocketed && b.id !== 0);
      if (cueNow && !cueNow.pocketed) {
        const nextTargets = remaining.filter((b) => isTarget(next, seat, b.id));
        let best = 9;
        for (const t of nextTargets) best = Math.min(best, Math.hypot(t.x - cueNow.x, t.z - cueNow.z));
        v += 30 - Math.abs(best - 0.8) * 25;
        if (state.mode === "snooker") v += 8 * (next.snookerPhase === "red" ? 0 : 1);
        v += (last?.potted.length ?? 0) * 6;
      }
    } else {
      // opponent to play: penalise leaving them easy pots
      let easy = 0;
      const oppTargets = remainingTargets(next, opp);
      for (const id of oppTargets) {
        const b = next.balls.find((x) => x.id === id);
        if (!b || b.pocketed) continue;
        let near = 9;
        for (const p of table.pockets) near = Math.min(near, Math.hypot(p.x - b.x, p.z - b.z));
        if (near < 0.75) easy++;
      }
      v -= easy * (L >= 5 ? 14 : 6);
    }
    return v;
  };

  // ball-in-hand: choose placements that line up with a target
  const placementOptions: Array<{ x: number; z: number } | null> = [];
  if (state.ballInHand !== "none") {
    const def = defaultPlacement(state);
    if (def) placementOptions.push(def);
  } else {
    placementOptions.push(null);
  }

  const ordered = targets
    .map((id) => bodies.find((b) => b.id === id)!)
    .filter(Boolean);

  for (const tb of ordered) {
    if (Date.now() > deadline) break;
    for (const pocket of table.pockets) {
      const dx = pocket.x - tb.x;
      const dz = pocket.z - tb.z;
      const dl = Math.hypot(dx, dz);
      if (dl < 1e-6) continue;
      const ux = dx / dl;
      const uz = dz / dl;
      const gx = tb.x - ux * 2 * R;
      const gz = tb.z - uz * 2 * R;
      const starts: Array<{ x: number; z: number; placed: boolean }> = [];
      if (state.ballInHand !== "none") {
        for (const off of [0, 0.12, -0.12]) {
          const px = gx - ux * 0.35 - uz * off;
          const pz = gz - uz * 0.35 + ux * off;
          if (isPlacementValid(table, bodies, px, pz, zone)) starts.push({ x: px, z: pz, placed: true });
        }
        if (placementOptions[0]) starts.push({ x: placementOptions[0].x, z: placementOptions[0].z, placed: true });
      } else {
        starts.push({ x: cue.x, z: cue.z, placed: false });
      }
      for (const st of starts) {
        const aimX = gx - st.x;
        const aimZ = gz - st.z;
        const dCue = Math.hypot(aimX, aimZ);
        if (dCue < 0.02) continue;
        // skip extreme cuts (ghost ball unreachable at a sensible angle)
        const cosCut = (aimX * ux + aimZ * uz) / dCue;
        if (cosCut < 0.25) continue;
        const angle = Math.atan2(aimZ, aimX);
        const base = 0.2 + 0.13 * (dl + dCue * 0.7);
        const powers = [clamp01(base * 0.95), clamp01(base * 1.15)];
        const spins: Array<[number, number]> = [[0, 0]];
        if (L >= 3) spins.push([0.25, 0], [-0.25, 0]);
        if (L >= 6) spins.push([0, 0.18], [0, -0.18]);
        for (const pw of powers) {
          for (const [top, side] of spins) {
            const req: ShotRequest = {
              angle,
              power: pw,
              side,
              top,
              placeX: st.placed ? st.x : undefined,
              placeZ: st.placed ? st.z : undefined,
            };
            if (Date.now() > deadline) break;
            const r = applyShot(state, seat, req, now);
            if (!r.ok) continue;
            candidates.push({
              req,
              value: scoreOf(r.state) + (r.foul ? -60 : 0),
              note: `pot ${tb.id}`,
            });
          }
        }
      }
    }
  }

  // safety candidates (medium+ levels): soft hits towards the nearest target
  if (L >= 5 && targets.length) {
    const nearest = ordered
      .slice()
      .sort((a, b) => Math.hypot(a.x - cue.x, a.z - cue.z) - Math.hypot(b.x - cue.x, b.z - cue.z))[0];
    if (nearest && state.ballInHand === "none") {
      const angle = Math.atan2(nearest.z - cue.z, nearest.x - cue.x);
      for (const pw of [0.12, 0.2, 0.28]) {
        for (const [top, side] of [[0, 0], [-0.3, 0], [0.3, 0]] as Array<[number, number]>) {
          const req: ShotRequest = { angle, power: pw, side, top };
          const r = applyShot(state, seat, req, now);
          if (!r.ok) continue;
          candidates.push({ req, value: scoreOf(r.state) + 4, note: "safety" });
        }
      }
    }
  }

  if (candidates.length === 0) {
    // no legal shot found: aim at the cue ball's current direction with minimal power
    const fallback: ShotRequest = {
      angle: 0,
      power: 0.2,
      side: 0,
      top: 0,
      placeX: state.ballInHand !== "none" ? defaultPlacement(state)?.x : undefined,
      placeZ: state.ballInHand !== "none" ? defaultPlacement(state)?.z : undefined,
    };
    return { shot: fallback, thinkMs: 800, note: "no plan" };
  }

  candidates.sort((a, b) => b.value - a.value);
  // Mistake model: weaker AIs sometimes pick a less good option from the top few.
  const mistakeChance = 0.5 * (1 - L / 11.5);
  let chosen = candidates[0];
  if (rng() < mistakeChance) {
    const k = Math.min(candidates.length - 1, 1 + Math.floor(rng() * (4 + (11 - L) * 0.8)));
    chosen = candidates[k];
  }

  // Execution error: angle/power noise proportional to the lack of skill.
  const skill = 1 - L / 11.5;
  const angleSigma = 0.05 * skill * skill + 0.0012;
  const powerSigma = 0.07 * skill * skill + 0.003;
  const req = { ...chosen.req };
  req.angle += gauss(rng) * angleSigma;
  req.power = clamp01(req.power + gauss(rng) * powerSigma);
  // weaker AIs also misjudge spin
  if (L < 4) {
    req.top = clamp(req.top * 0.4, -0.5, 0.5);
    req.side = clamp(req.side * 0.4, -0.5, 0.5);
  }
  req.power = clamp01(req.power);

  const thinkMs = Math.round(3200 - L * 170 + rng() * 900);
  return { shot: req, thinkMs, note: chosen.note };
}

function isTarget(state: MatchState, seat: Seat, id: number): boolean {
  return remainingTargets(state, seat).includes(id);
}

function remainingTargets(state: MatchState, seat: Seat): number[] {
  return targetsFor(state, seat);
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
