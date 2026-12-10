/**
 * Deterministic billiards physics shared by the browser and the game server.
 * The server re-simulates every submitted shot with this exact code, so the
 * outcome of a shot can never be decided by the client.
 *
 * Coordinate system: table plane is X/Z, Y is up. Units are metres / seconds.
 * Spin: wx/wz are horizontal-axis spins (top/back, running friction),
 * wy is vertical-axis spin (side spin / English).
 */

export type TableKind = "pool" | "snooker";

export interface Pocket {
  x: number;
  z: number;
  r: number;
}

export interface TableConfig {
  kind: TableKind;
  /** half of playing-area length (X axis) */
  halfL: number;
  /** half of playing-area width (Z axis) */
  halfW: number;
  /** ball radius */
  R: number;
  /** ball mass kg */
  mass: number;
  /** cushion restitution */
  cushionE: number;
  /** cloth sliding friction coefficient */
  slideMu: number;
  /** cloth rolling deceleration m/s^2 */
  rollDecel: number;
  /** ball-ball restitution */
  ballE: number;
  /** ball-ball sliding friction coefficient */
  ballMu: number;
  /** cushion sliding friction coefficient */
  cushionMu: number;
  pockets: Pocket[];
}

/** 9ft pool table: 2.54m x 1.27m playing area, 57.15mm balls, 170g. */
export const POOL_TABLE: TableConfig = {
  kind: "pool",
  halfL: 1.27,
  halfW: 0.635,
  R: 0.028575,
  mass: 0.17,
  cushionE: 0.82,
  slideMu: 0.2,
  rollDecel: 0.22,
  ballE: 0.94,
  ballMu: 0.06,
  cushionMu: 0.2,
  pockets: [
    { x: -1.27, z: -0.635, r: 0.062 },
    { x: 1.27, z: -0.635, r: 0.062 },
    { x: -1.27, z: 0.635, r: 0.062 },
    { x: 1.27, z: 0.635, r: 0.062 },
    { x: 0, z: -0.635, r: 0.066 },
    { x: 0, z: 0.635, r: 0.066 },
  ],
};

/** Snooker table: 3.569m x 1.778m playing area, 52.5mm balls, 142g. */
export const SNOOKER_TABLE: TableConfig = {
  kind: "snooker",
  halfL: 1.7845,
  halfW: 0.889,
  R: 0.02625,
  mass: 0.142,
  cushionE: 0.8,
  slideMu: 0.2,
  rollDecel: 0.2,
  ballE: 0.93,
  ballMu: 0.05,
  cushionMu: 0.18,
  pockets: [
    { x: -1.7845, z: -0.889, r: 0.052 },
    { x: 1.7845, z: -0.889, r: 0.052 },
    { x: -1.7845, z: 0.889, r: 0.052 },
    { x: 1.7845, z: 0.889, r: 0.052 },
    { x: 0, z: -0.889, r: 0.055 },
    { x: 0, z: 0.889, r: 0.055 },
  ],
};

export function tableFor(kind: TableKind): TableConfig {
  return kind === "snooker" ? SNOOKER_TABLE : POOL_TABLE;
}

export interface BallBody {
  id: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  wx: number;
  wy: number;
  wz: number;
  pocketed: boolean;
}

export interface ShotInput {
  /** aim angle in radians on the X/Z plane */
  angle: number;
  /** 0..1 */
  power: number;
  /** horizontal tip offset -0.5..0.5 (positive = right english) */
  side: number;
  /** vertical tip offset -0.5..0.5 (positive = top spin) */
  top: number;
}

export type SimEvent =
  | { t: "ball"; a: number; b: number }
  | { t: "cushion"; a: number }
  | { t: "pocket"; a: number; p: number };

export interface SimOutput {
  balls: BallBody[];
  events: SimEvent[];
  time: number;
  /** optional 60Hz frames: per frame, [id,x,z,wx,wy,wz,pocketed] per ball */
  frames?: number[][];
}

export const CUE_MASS = 0.54;
const G = 9.81;
const DT = 1 / 600;
const MAX_TIME = 14;
const STOP_SPEED = 0.004;
export const MAX_CUE_SPEED = 4.6;

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v: number) {
  return clamp(v, 0, 1);
}

/** Cue speed (m/s) from normalised power. */
export function cueSpeedFromPower(power: number): number {
  return 0.45 + clamp01(power) * (MAX_CUE_SPEED - 0.45);
}

export function cloneBalls(balls: BallBody[]): BallBody[] {
  return balls.map((b) => ({ ...b }));
}

export function makeBall(id: number, x: number, z: number): BallBody {
  return { id, x, z, vx: 0, vz: 0, wx: 0, wy: 0, wz: 0, pocketed: false };
}

/** Apply horizontal impulse (jx, jz) at offset r. */
function applyImpulse(
  b: BallBody,
  jx: number,
  jz: number,
  rx: number,
  ry: number,
  rz: number,
  R: number,
  mass: number,
) {
  const inv = 1 / mass;
  b.vx += jx * inv;
  b.vz += jz * inv;
  // L = r x J with J.y = 0
  const I = 0.4 * mass * R * R;
  b.wx += (ry * jz) / I;
  b.wy += (rz * jx - rx * jz) / I;
  b.wz += (-ry * jx) / I;
}

/** Strike the cue ball. Mutates the cue ball only. */
export function strikeCue(table: TableConfig, cue: BallBody, shot: ShotInput) {
  const R = table.R;
  const M = table.mass;
  const speed = cueSpeedFromPower(shot.power);
  const e = 0.93;
  const j = (CUE_MASS * speed * (1 + e)) / (1 + CUE_MASS / M);
  const dx = Math.cos(shot.angle);
  const dz = Math.sin(shot.angle);
  const nx = -dz; // right-of-aim unit vector
  const nz = dx;
  const s = clamp(shot.side, -0.5, 0.5);
  const h = clamp(shot.top, -0.5, 0.5);
  applyImpulse(cue, j * dx, j * dz, s * R * nx, h * R, s * R * nz, R, M);
}

function pocketAt(table: TableConfig, b: BallBody): number {
  for (let i = 0; i < table.pockets.length; i++) {
    const p = table.pockets[i];
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    if (dx * dx + dz * dz < p.r * p.r) return i;
  }
  return -1;
}

function cushionHit(
  table: TableConfig,
  b: BallBody,
  nx: number,
  nz: number,
  meff: number,
  events: SimEvent[],
) {
  const R = table.R;
  const M = table.mass;
  const vn = b.vx * nx + b.vz * nz; // negative when approaching the wall
  const jn = -M * (1 + table.cushionE) * vn;
  // contact point faces the wall: r = -R * n_in (horizontal)
  const rx = -R * nx;
  const rz = -R * nz;
  applyImpulse(b, jn * nx, jn * nz, rx, 0, rz, R, M);
  // tangential friction at cushion (vertical-axis spin matters)
  const ux = b.vx + b.wy * rz;
  const uz = b.vz - b.wy * rx;
  const tx = -nz;
  const tz = nx;
  const ut = ux * tx + uz * tz;
  if (Math.abs(ut) > 1e-6) {
    const mag = Math.min(table.cushionMu * Math.abs(jn), Math.abs(ut) * meff);
    const s = ut > 0 ? -1 : 1;
    applyImpulse(b, s * mag * tx, s * mag * tz, rx, 0, rz, R, M);
  }
  events.push({ t: "cushion", a: b.id });
}

function integrateStep(
  table: TableConfig,
  all: BallBody[],
  events: SimEvent[],
  dt: number,
): boolean {
  const R = table.R;
  const M = table.mass;
  const xMax = table.halfL - R;
  const zMax = table.halfW - R;
  const I = 0.4 * M * R * R;
  const meffTable = 1 / (1 / M + (R * R) / I);
  const meffBall = M / 7;
  const alive = all.filter((b) => !b.pocketed);
  const n = alive.length;

  // cloth friction / rolling
  for (let i = 0; i < n; i++) {
    const b = alive[i];
    const ux = b.vx + R * b.wz;
    const uz = b.vz - R * b.wx;
    const us = Math.hypot(ux, uz);
    if (us > 1e-5) {
      const imp = Math.min(table.slideMu * M * G * dt, us * meffTable);
      applyImpulse(b, (-ux / us) * imp, (-uz / us) * imp, 0, -R, 0, R, M);
    } else {
      const sp = Math.hypot(b.vx, b.vz);
      if (sp > 0) {
        const ns = Math.max(0, sp - table.rollDecel * dt) / sp;
        b.vx *= ns;
        b.vz *= ns;
      }
      b.wx = b.vz / R;
      b.wz = -b.vx / R;
    }
    b.wy *= Math.exp(-0.9 * dt);
    b.x += b.vx * dt;
    b.z += b.vz * dt;
  }

  // ball-ball collisions
  for (let i = 0; i < n; i++) {
    const a = alive[i];
    for (let k = i + 1; k < n; k++) {
      const c = alive[k];
      const dxp = c.x - a.x;
      const dzp = c.z - a.z;
      const d2 = dxp * dxp + dzp * dzp;
      if (d2 >= 4 * R * R || d2 === 0) continue;
      const d = Math.sqrt(d2);
      const nx = dxp / d;
      const nz = dzp / d;
      const overlap = 2 * R - d;
      a.x -= (nx * overlap) / 2;
      a.z -= (nz * overlap) / 2;
      c.x += (nx * overlap) / 2;
      c.z += (nz * overlap) / 2;
      const vn = (a.vx - c.vx) * nx + (a.vz - c.vz) * nz;
      if (vn <= 0) continue;
      events.push({ t: "ball", a: a.id, b: c.id });
      const J = (M * (1 + table.ballE) * vn) / 2;
      applyImpulse(a, -J * nx, -J * nz, R * nx, 0, R * nz, R, M);
      applyImpulse(c, J * nx, J * nz, -R * nx, 0, -R * nz, R, M);
      // tangential contact friction (sidespin "throw")
      const utx = a.vx + a.wy * R * nz - (c.vx - c.wy * R * nz);
      const utz = a.vz - a.wy * R * nx - (c.vz + c.wy * R * nx);
      const ut = Math.hypot(utx, utz);
      if (ut > 1e-6) {
        const mag = Math.min(table.ballMu * J, ut * meffBall);
        const fx = (-utx / ut) * mag;
        const fz = (-utz / ut) * mag;
        applyImpulse(a, fx, fz, R * nx, 0, R * nz, R, M);
        applyImpulse(c, -fx, -fz, -R * nx, 0, -R * nz, R, M);
      }
    }
  }

  // cushions
  for (let i = 0; i < n; i++) {
    const b = alive[i];
    if (b.x > xMax || b.x < -xMax) {
      if (pocketAt(table, b) < 0) {
        const nIn = b.x > 0 ? -1 : 1;
        if (b.vx * nIn < 0) cushionHit(table, b, nIn, 0, meffTable, events);
        b.x = clamp(b.x, -xMax, xMax);
      }
    }
    if (b.z > zMax || b.z < -zMax) {
      if (pocketAt(table, b) < 0) {
        const nIn = b.z > 0 ? -1 : 1;
        if (b.vz * nIn < 0) cushionHit(table, b, 0, nIn, meffTable, events);
        b.z = clamp(b.z, -zMax, zMax);
      }
    }
  }

  // pockets
  for (let i = 0; i < n; i++) {
    const b = alive[i];
    const p = pocketAt(table, b);
    if (p >= 0) {
      b.pocketed = true;
      b.vx = 0;
      b.vz = 0;
      events.push({ t: "pocket", a: b.id, p });
    }
  }

  // motion check
  for (const b of all) {
    if (b.pocketed) continue;
    if (Math.hypot(b.vx, b.vz) > STOP_SPEED || Math.abs(b.wy) > 0.5) return true;
  }
  for (const b of all) {
    if (b.pocketed) continue;
    b.vx = 0;
    b.vz = 0;
    b.wx = 0;
    b.wy = 0;
    b.wz = 0;
  }
  return false;
}

function snapshot(balls: BallBody[]): number[] {
  const out: number[] = [];
  for (const b of balls) {
    out.push(b.id, b.x, b.z, b.wx, b.wy, b.wz, b.pocketed ? 1 : 0);
  }
  return out;
}

/**
 * Run a complete shot simulation. Input balls are not mutated.
 * Set recordFrames to get 60Hz samples for animation and replay.
 */
export function simulateShot(
  table: TableConfig,
  input: BallBody[],
  shot: ShotInput,
  options: { recordFrames?: boolean; maxTime?: number; dt?: number } = {},
): SimOutput {
  const balls = cloneBalls(input);
  const events: SimEvent[] = [];
  const dt = options.dt ?? DT;
  const maxTime = options.maxTime ?? MAX_TIME;
  const frames: number[][] | undefined = options.recordFrames ? [] : undefined;
  const cue = balls.find((b) => b.id === 0);
  if (!cue || cue.pocketed) return { balls, events, time: 0, frames };
  strikeCue(table, cue, shot);

  const frameEvery = Math.max(1, Math.round(1 / 60 / dt));
  const maxSteps = Math.floor(maxTime / dt);
  let step = 0;
  while (step < maxSteps) {
    step++;
    const moving = integrateStep(table, balls, events, dt);
    if (frames && step % frameEvery === 0) frames.push(snapshot(balls));
    if (!moving) break;
  }
  if (frames) frames.push(snapshot(balls));
  return { balls, events, time: step * dt, frames };
}

/** Ball-in-hand placement check: inside the playing area and clear of other balls. */
export function isPlacementValid(
  table: TableConfig,
  balls: BallBody[],
  x: number,
  z: number,
  zone: "anywhere" | "d",
): boolean {
  const R = table.R;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Math.abs(x) > table.halfL - R || Math.abs(z) > table.halfW - R) return false;
  if (zone === "d") {
    const baulkX = -table.halfL + 0.737;
    const dr = 0.2915;
    if (x > baulkX) return false;
    if (Math.hypot(x - baulkX, z) > dr) return false;
  }
  for (const b of balls) {
    if (b.pocketed || b.id === 0) continue;
    if (Math.hypot(b.x - x, b.z - z) < 2 * R + 0.001) return false;
  }
  return true;
}
