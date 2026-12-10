import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { BallBody, isPlacementValid, simulateShot, ShotInput, tableFor, TableConfig } from "@/game/engine/physics";
import { StoredBall, ShotRequest, rackBalls } from "@/game/engine/rules";
import { buildHall, Hall, Quality, TableInfo, ROOM } from "./hall";
import { createBall, createChalk, createCue, cueStyleFor } from "./equipment";
import { Humanoid, Appearance, randomAppearance } from "./humanoid";
import { GameAudio } from "./audio";
import { TABLE_HEIGHT } from "./table";

export type WorldMode = "walk" | "approach" | "aim" | "place" | "anim" | "watch";

export interface WorldHud {
  mode: WorldMode;
  power: number;
  canShoot: boolean;
  nearMatchTable: boolean;
  nearRack: boolean;
  cueHeld: boolean;
  hint: string;
  bridge: string;
  pose: string;
  spin: { side: number; top: number };
  fps: number;
}

export interface MatchView {
  mode: "pool8" | "pool9" | "snooker";
  tableId: string;
  balls: StoredBall[];
  myTurn: boolean;
  ballInHand: "none" | "anywhere" | "d";
  opponentName: string;
  opponentAppearance: Appearance;
  opponentIsAi: boolean;
  opponentTurn: boolean;
  seat: 0 | 1;
}

export interface WorldCallbacks {
  onHud: (h: WorldHud) => void;
  onShot: (req: ShotRequest) => void;
  onMessage: (msg: string) => void;
  onAnimDone: (kind: "mine" | "theirs") => void;
}

const R_POOL = 0.028575;
const EYE_STAND = 1.6;
const EYE_AIM = 1.22;
const WALK = 1.4;
const RUN = 3.3;
const SENS = 0.0022;

interface Playback {
  start: StoredBall[];
  frames: number[][];
  idx: number;
  t: number;
  tableId: string;
  kind: "mine" | "theirs";
  pocketedSeen: Set<number>;
  prevPos: Map<number, { x: number; z: number }>;
  final: StoredBall[];
  pocketed: Set<number>;
  shot: ShotInput;
  power: number;
}

export class PoolWorld {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(70, 1, 0.02, 80);
  private hall: Hall;
  private audio = new GameAudio();
  private raf = 0;
  private last = performance.now();
  private running = false;
  private cb: WorldCallbacks;
  private quality: Quality;
  private ballMeshes = new Map<number, THREE.Mesh>();
  private ballTable: TableInfo | null = null;
  private match: MatchView | null = null;
  private ghost: THREE.Mesh;
  private aimLine: THREE.Line;
  private aimLine2: THREE.Line;
  private cueObj: THREE.Group;
  private heldCue: THREE.Group;
  private chalkObj: THREE.Group;
  private chalkT = -1;
  private dust: THREE.Points;
  private dustPos: Float32Array;
  private dustLife: Float32Array;
  private dustCount = 0;
  private opp: Humanoid | null = null;
  private oppPos = new THREE.Vector3();
  private oppStrikeT = -1;
  private oppChalkT = -1;
  private oppYaw = 0;
  private cueStyleCode: string | undefined;
  private playback: Playback | null = null;
  private lastPlayback: Playback | null = null;
  private slowMo = 1;

  // player state
  mode: WorldMode = "walk";
  private pos = new THREE.Vector3(0, 0, 6.2);
  private vel = new THREE.Vector2();
  private yaw = Math.PI;
  private pitch = 0;
  private walkBob = 0;
  private stanceT = 0;
  private fromPos = new THREE.Vector3();
  private fromQuat = new THREE.Quaternion();
  private toPos = new THREE.Vector3();
  private toQuat = new THREE.Quaternion();
  private aimAngle = 0;
  private pull = 0;
  private mouseDown = false;
  private keys = new Set<string>();
  private spin = { side: 0, top: 0 };
  private placement: { x: number; z: number } | null = null;
  private cueHoldPose = 0; // 0 diagonal, 1 vertical, 2 horizontal
  private bridgeStyle = 0; // 0 open, 1 closed, 2 long
  private nearRack: { index: number; rack: Hall["racks"][number] } | null = null;
  private cueHeld = false;
  private strikeT = -1;
  private strikeFrom = 0;
  private hudT = 0;
  private fpsAcc = 0;
  private fpsN = 0;
  private fps = 60;
  private ballHold = false;
  private recoil = 0;
  private breathT = 0;
  private hudHint = "";
  private stanceTable: TableInfo | null = null;
  private placeZoneD = false;
  private canvas: HTMLCanvasElement;
  private onMove: (e: MouseEvent) => void;
  private onDown: (e: MouseEvent) => void;
  private onUp: (e: MouseEvent) => void;
  private onKeyDown: (e: KeyboardEvent) => void;
  private onKeyUp: (e: KeyboardEvent) => void;

  // First-person arms (world space, positioned by IK each frame)
  private fpArmR: { upper: THREE.Mesh; lower: THREE.Mesh; hand: THREE.Group };
  private fpArmL: { upper: THREE.Mesh; lower: THREE.Mesh; hand: THREE.Group };
  private camTarget = new THREE.Vector3();

  constructor(container: HTMLElement, opts: { quality: Quality; cloth?: string; wood?: string; pocket?: string; cue?: string; cb: WorldCallbacks }) {
    this.cb = opts.cb;
    this.quality = opts.quality;
    this.cueStyleCode = opts.cue;
    this.renderer = new THREE.WebGLRenderer({ antialias: opts.quality !== "low", powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.quality === "low" ? 1 : opts.quality === "medium" ? 1.25 : 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = opts.quality !== "low";
    this.renderer.shadowMap.type = opts.quality === "ultra" ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.canvas = this.renderer.domElement;
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    this.canvas.style.display = "block";
    container.appendChild(this.canvas);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.background = new THREE.Color("#1a120c");
    this.scene.fog = new THREE.Fog("#1a120c", 16, 42);

    this.hall = buildHall(this.scene, opts.quality, { cloth: opts.cloth, wood: opts.wood, pocket: opts.pocket, cue: opts.cue });
    this.pos.copy(this.hall.spawn);
    this.camera.position.set(this.pos.x, EYE_STAND, this.pos.z);

    // ghost ball & aim lines
    this.ghost = new THREE.Mesh(new THREE.SphereGeometry(R_POOL, 24, 16), new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.35 }));
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    const lm = new THREE.LineBasicMaterial({ color: "#fff7d6", transparent: true, opacity: 0.8 });
    this.aimLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), lm);
    this.aimLine2 = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), lm.clone());
    this.aimLine.visible = false;
    this.aimLine2.visible = false;
    this.scene.add(this.aimLine, this.aimLine2);

    this.cueObj = createCue(cueStyleFor(opts.cue));
    this.cueObj.visible = false;
    this.scene.add(this.cueObj);
    this.heldCue = createCue(cueStyleFor(opts.cue));
    this.heldCue.visible = false;
    this.camera.add(this.heldCue);
    this.scene.add(this.camera);

    this.chalkObj = createChalk();
    this.chalkObj.visible = false;
    this.scene.add(this.chalkObj);

    const dGeo = new THREE.BufferGeometry();
    this.dustPos = new Float32Array(300 * 3);
    this.dustLife = new Float32Array(300);
    dGeo.setAttribute("position", new THREE.BufferAttribute(this.dustPos, 3));
    this.dust = new THREE.Points(dGeo, new THREE.PointsMaterial({ color: "#f8fafc", size: 0.012, transparent: true, opacity: 0.7, depthWrite: false }));
    this.scene.add(this.dust);

    this.fpArmR = this.makeFpArm("#c68a5f", "#2d3f66");
    this.fpArmL = this.makeFpArm("#c68a5f", "#2d3f66");
    this.scene.add(this.fpArmR.upper, this.fpArmR.lower, this.fpArmR.hand, this.fpArmL.upper, this.fpArmL.lower, this.fpArmL.hand);

    // input
    this.onMove = (e) => this.mouseMove(e);
    this.onDown = (e) => this.mouseDownH(e);
    this.onUp = (e) => this.mouseUpH(e);
    this.onKeyDown = (e) => this.keyDown(e);
    this.onKeyUp = (e) => this.keys.delete(e.code);
    window.addEventListener("mousemove", this.onMove);
    this.canvas.addEventListener("mousedown", this.onDown);
    window.addEventListener("mouseup", this.onUp);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("resize", this.resize);
    this.resize();
    this.audio.startAmbience();
  }

  private resize = () => {
    const w = this.canvas.parentElement?.clientWidth ?? window.innerWidth;
    const h = this.canvas.parentElement?.clientHeight ?? window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  };

  private makeFpArm(skin: string, sleeve: string) {
    const skinM = new THREE.MeshStandardMaterial({ color: skin, roughness: 0.55 });
    const sleeveM = new THREE.MeshStandardMaterial({ color: sleeve, roughness: 0.9 });
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 14), sleeveM);
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 14), sleeveM);
    const hand = new THREE.Group();
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.03, 0.1), skinM);
    palm.position.z = 0.04;
    hand.add(palm);
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.07, 8), skinM);
      f.rotation.x = Math.PI / 2;
      f.position.set(-0.03 + i * 0.02, 0, 0.11);
      hand.add(f);
    }
    upper.castShadow = lower.castShadow = true;
    return { upper, lower, hand };
  }

  /* ---------------- public API ---------------- */

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.update(dt, now / 1000);
      this.renderer.render(this.scene, this.camera);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("mousemove", this.onMove);
    this.canvas.removeEventListener("mousedown", this.onDown);
    window.removeEventListener("mouseup", this.onUp);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("resize", this.resize);
    this.audio.stopAmbience();
    this.renderer.dispose();
    this.canvas.remove();
  }

  getAudio() {
    return this.audio;
  }

  setQuality(_q: Quality) {
    // quality is fixed at construction for shadow maps; pixel ratio can change at runtime
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, _q === "low" ? 1 : 1.5));
  }

  /** Bind the match: places balls on the match table and updates opponent. */
  setMatch(m: MatchView) {
    const prevTable = this.ballTable?.id;
    this.match = m;
    const table = this.hall.tables.find((t) => t.id === m.tableId) ?? this.hall.tables[0];
    this.ballTable = table;
    if (prevTable !== table.id) {
      for (const mesh of this.ballMeshes.values()) this.scene.remove(mesh);
      this.ballMeshes.clear();
    }
    if (!this.playback) this.syncBalls(m.balls);
    this.placeOpponent(table);
    if (m.ballInHand !== "none" && m.myTurn) this.placement = null;
    if (!m.myTurn) this.placement = null;
    if (m.opponentTurn && !m.opponentIsAi) this.oppChalkT = 0;
  }

  /** Snap balls to an authoritative state (no animation). */
  syncBalls(balls: StoredBall[]) {
    const table = this.ballTable;
    if (!table) return;
    const seen = new Set<number>();
    for (const b of balls) {
      seen.add(b.id);
      let mesh = this.ballMeshes.get(b.id);
      if (!mesh) {
        mesh = createBall(b.id, this.ballRadius());
        this.ballMeshes.set(b.id, mesh);
        this.scene.add(mesh);
      }
      const p = this.toWorld(b.x, b.z);
      mesh.position.set(p.x, TABLE_HEIGHT + this.ballRadius(), p.z);
      mesh.visible = !b.pocketed;
    }
    for (const [id, mesh] of this.ballMeshes) {
      if (!seen.has(id)) {
        this.scene.remove(mesh);
        this.ballMeshes.delete(id);
      }
    }
  }

  setSpin(side: number, top: number) {
    this.spin = { side: Math.max(-0.5, Math.min(0.5, side)), top: Math.max(-0.5, Math.min(0.5, top)) };
  }

  /** Visual playback of a shot resolved by the engine (both mine and the opponent's). */
  playShot(balls: StoredBall[], shot: ShotInput, place: { x: number; z: number } | undefined, kind: "mine" | "theirs", slow = 1) {
    if (!this.ballTable) return;
    const table = tableFor(this.ballTable.kind);
    const start: BallBody[] = balls.map((b) => ({ id: b.id, x: b.x, z: b.z, vx: 0, vz: 0, wx: 0, wy: 0, wz: 0, pocketed: b.pocketed }));
    if (place) {
      const cue = start.find((b) => b.id === 0);
      if (cue) {
        cue.x = place.x;
        cue.z = place.z;
        cue.pocketed = false;
      }
    }
    const sim = simulateShot(table as TableConfig, start, shot, { recordFrames: true });
    const finalState: StoredBall[] = sim.balls.map((b) => ({ id: b.id, x: b.x, z: b.z, pocketed: b.pocketed }));
    const pre: StoredBall[] = start.map((b) => ({ id: b.id, x: b.x, z: b.z, pocketed: b.pocketed }));
    this.slowMo = slow;
    this.mode = "anim";
    this.playback = {
      start: pre,
      frames: sim.frames ?? [],
      idx: 0,
      t: 0,
      tableId: this.ballTable.id,
      kind,
      pocketedSeen: new Set(),
      prevPos: new Map(),
      final: finalState,
      pocketed: new Set(),
      shot,
      power: shot.power,
    };
    this.lastPlayback = this.playback;
    // apply the pre-shot (and placed) positions
    this.syncBalls(pre.map((b) => (place && b.id === 0 ? { ...b, x: place.x, z: place.z } : b)));
    if (kind === "mine") this.strikeT = 0;
    else {
      this.oppStrikeT = 0;
      this.oppChalkT = -1;
    }
    this.audio.ensure();
    this.strikeFrom = shot.power;
  }

  replayLast(slow = 0.4) {
    const p = this.lastPlayback;
    if (!p || this.playback) return;
    this.playShot(p.start, p.shot, undefined, p.kind, slow);
  }

  /** Ball-in-hand: returns true when a valid placement is confirmed. */
  get placementValid() {
    return !!this.placement;
  }

  getPlacement() {
    return this.placement;
  }

  /** Used when the server rejects a shot: restore the authoritative positions and aim. */
  resetToAim() {
    this.playback = null;
    this.strikeT = -1;
    this.mouseDown = false;
    this.pull = 0;
    if (this.match) this.syncBalls(this.match.balls);
    this.mode = this.match?.myTurn ? (this.match.ballInHand !== "none" && !this.placement ? "place" : "aim") : "watch";
  }

  /* ---------------- coordinates ---------------- */

  private ballRadius() {
    return this.ballTable?.kind === "snooker" ? 0.02625 : R_POOL;
  }

  private toWorld(x: number, z: number) {
    const t = this.ballTable?.position ?? new THREE.Vector3();
    return new THREE.Vector3(t.x + x, 0, t.z + z);
  }

  private toLocal(v: THREE.Vector3) {
    const t = this.ballTable?.position ?? new THREE.Vector3();
    return { x: v.x - t.x, z: v.z - t.z };
  }

  private cueBallPos(): { x: number; z: number } | null {
    const cue = this.match?.balls.find((b) => b.id === 0);
    return cue && !cue.pocketed ? { x: cue.x, z: cue.z } : null;
  }

  private placeOpponent(table: TableInfo) {
    const m = this.match;
    if (!m) return;
    if (!this.opp || this.opp.appearance.hair !== m.opponentAppearance.hair || this.opp.appearance.skin !== m.opponentAppearance.skin) {
      if (this.opp) {
        this.scene.remove(this.opp.root);
        this.opp.dispose();
      }
      this.opp = new Humanoid(m.opponentAppearance);
      this.opp.root.traverse((o) => (o.castShadow = this.quality !== "low"));
      this.scene.add(this.opp.root);
    }
    // opponent stands on the side of the table across from the player
    const t = table.position;
    const toPlayer = new THREE.Vector3(this.pos.x - t.x, 0, this.pos.z - t.z);
    if (toPlayer.lengthSq() < 0.01) toPlayer.set(0, 0, 1);
    const dirOpp = toPlayer.clone().normalize().multiplyScalar(-1);
    const along = Math.abs(dirOpp.x) > Math.abs(dirOpp.z);
    const dist = along ? table.cfg.halfL + 0.85 : table.cfg.halfW + 0.95;
    this.oppPos.set(t.x + dirOpp.x * dist, 0, t.z + dirOpp.z * dist);
    this.oppYaw = Math.atan2(t.x - this.oppPos.x, t.z - this.oppPos.z);
    this.opp.setPlacement(this.oppPos, this.oppYaw);
  }

  /* ---------------- input ---------------- */

  private keyDown(e: KeyboardEvent) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    this.keys.add(e.code);
    if (e.repeat) return;
    switch (e.code) {
      case "KeyE":
        this.interact();
        break;
      case "KeyC":
        if (this.mode === "aim") {
          this.bridgeStyle = (this.bridgeStyle + 1) % 3;
          this.cb.onMessage(["Open bridge", "Closed bridge", "Long-reach bridge"][this.bridgeStyle]);
        } else {
          this.cueHoldPose = (this.cueHoldPose + 1) % 3;
          this.cb.onMessage(["Relaxed diagonal hold", "Vertical hold", "Horizontal hold"][this.cueHoldPose]);
        }
        this.audio.ui();
        break;
      case "KeyF":
        if (this.mode === "aim" && this.chalkT < 0) this.chalkT = 0;
        break;
      case "KeyQ":
        if (this.mode === "aim" || this.mode === "place" || this.mode === "watch") this.leaveTable();
        break;
      case "KeyR":
        if (this.mode === "aim") this.pull = 0;
        break;
    }
  }

  private mouseDownH(e: MouseEvent) {
    if (e.button !== 0) return;
    this.audio.ensure();
    if (this.mode === "place") {
      const p = this.placement;
      if (p) {
        this.mode = "aim";
        this.cb.onMessage("Cue ball placed. Aim and shoot.");
        this.audio.place();
      }
      return;
    }
    if (this.mode === "aim" && this.canShoot()) {
      this.mouseDown = true;
      this.pull = 0;
    }
    if (this.mode === "walk" && document.pointerLockElement !== this.canvas) {
      this.canvas.requestPointerLock?.();
    }
  }

  private mouseUpH(e: MouseEvent) {
    if (e.button !== 0) return;
    if (this.mouseDown && this.mode === "aim") {
      this.mouseDown = false;
      const power = Math.min(1, Math.max(0, this.pull / 0.32));
      if (power > 0.02 && this.canShoot()) {
        this.fire(power);
      }
      this.pull = 0;
    }
    this.mouseDown = false;
  }

  private mouseMove(e: MouseEvent) {
    const dx = e.movementX ?? 0;
    const dy = e.movementY ?? 0;
    if (this.mode === "walk" || this.mode === "approach") {
      if (document.pointerLockElement === this.canvas || this.mouseDown) {
        this.yaw -= dx * SENS;
        this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - dy * SENS));
      }
    } else if (this.mode === "aim" || this.mode === "place") {
      if (this.mode === "aim") {
        if (this.mouseDown) {
          this.pull = Math.max(0, Math.min(0.32, this.pull + dy * 0.0009));
        } else {
          this.aimAngle += dx * 0.0011;
        }
      }
    }
    if (this.mode === "place") this.mouseHover(e);
  }

  private mouseHover(e: MouseEvent) {
    if (!this.ballTable) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(TABLE_HEIGHT + this.ballRadius()));
    const hit = new THREE.Vector3();
    if (ray.ray.intersectPlane(plane, hit)) {
      const local = this.toLocal(hit);
      const valid = this.isValidPlacement(local.x, local.z);
      this.placement = valid ? local : null;
      this.ghost.visible = true;
      this.ghost.position.set(hit.x, TABLE_HEIGHT + this.ballRadius(), hit.z);
      (this.ghost.material as THREE.MeshBasicMaterial).color.set(valid ? "#86efac" : "#fca5a5");
    }
  }

  private isValidPlacement(x: number, z: number) {
    const m = this.match;
    if (!m || !this.ballTable) return false;
    const table = tableFor(this.ballTable.kind);
    const bodies: BallBody[] = m.balls.map((b) => ({ id: b.id, x: b.x, z: b.z, vx: 0, vz: 0, wx: 0, wy: 0, wz: 0, pocketed: b.pocketed }));
    return isPlacementValid(table as TableConfig, bodies, x, z, m.ballInHand === "d" ? "d" : "anywhere");
  }

  private canShoot() {
    return !!this.match && this.match.myTurn && !this.playback && this.cueBallPos() !== null && (this.match.ballInHand === "none" || !!this.placement);
  }

  private interact() {
    if (this.mode === "walk") {
      if (this.nearRack && !this.cueHeld) {
        this.cueHeld = true;
        this.heldCue.visible = true;
        this.nearRack.rack.cues[this.nearRack.index].visible = false;
        this.audio.pickup();
        this.cb.onMessage("Cue picked up. Press E at the rack to return it.");
        return;
      }
      if (this.cueHeld && this.nearRack) {
        this.cueHeld = false;
        this.heldCue.visible = false;
        this.nearRack.rack.cues[this.nearRack.index].visible = true;
        this.audio.place();
        this.cb.onMessage("Cue returned to the rack.");
        return;
      }
      const table = this.nearestMatchTable();
      if (table && this.match?.tableId === table.id) {
        this.startApproach(table);
      } else if (!this.match) {
        this.cb.onMessage("Start a match from the menu to play. Walk to the racks to pick up cues.");
      }
      return;
    }
    if (this.mode === "watch" || this.mode === "aim") {
      if (this.mode === "watch") this.leaveTable();
    }
  }

  private nearestMatchTable(): TableInfo | null {
    const m = this.match;
    if (!m) return null;
    const t = this.hall.tables.find((x) => x.id === m.tableId);
    if (!t) return null;
    const dx = Math.max(0, Math.abs(this.pos.x - t.position.x) - t.cfg.halfL);
    const dz = Math.max(0, Math.abs(this.pos.z - t.position.z) - t.cfg.halfW);
    return Math.hypot(dx, dz) < 1.6 ? t : null;
  }

  private startApproach(table: TableInfo) {
    this.stanceTable = table;
    const cue = this.cueBallPos();
    const cb = cue ? this.toWorld(cue.x, cue.z) : table.position.clone();
    // aim direction: from the player toward the cue ball
    this.aimAngle = Math.atan2(cb.z - this.pos.z, cb.x - this.pos.x);
    this.fromPos.copy(this.camera.position);
    this.fromQuat.copy(this.camera.quaternion);
    this.mode = "approach";
    this.stanceT = 0;
    this.cb.onMessage("Aim: move mouse to aim, hold left button and pull back to shoot. F: chalk. C: bridge. Q: leave.");
  }

  private leaveTable() {
    if (this.mode === "aim" || this.mode === "watch" || this.mode === "place" || this.mode === "approach") {
      this.mode = "walk";
      this.ghost.visible = false;
      this.aimLine.visible = false;
      this.aimLine2.visible = false;
      this.cueObj.visible = false;
      this.yaw = this.yaw;
      this.pitch = 0;
      this.placement = null;
      this.audio.ui();
    }
  }

  private fire(power: number) {
    if (!this.match || !this.ballTable) return;
    const cue = this.cueBallPos();
    if (!cue) return;
    this.audio.ensure();
    const req: ShotRequest = { angle: this.aimAngle, power, side: this.spin.side, top: this.spin.top };
    if (this.match.ballInHand !== "none" && this.placement) {
      req.placeX = this.placement.x;
      req.placeZ = this.placement.z;
    }
    this.strikeT = 0;
    this.strikeFrom = power;
    this.mode = "anim";
    this.cb.onShot(req);
  }

  /** Called by the host when a shot has been accepted and must be animated. */
  onRemoteShot(state: StoredBall[], shot: ShotInput, place: { x: number; z: number } | undefined, kind: "mine" | "theirs") {
    this.playShot(state, shot, place, kind, 1);
  }

  /** Prepares the match table after a rejected or completed shot. */
  finishAnimationToWatch() {
    if (this.mode === "anim") this.mode = this.match?.myTurn ? "aim" : "watch";
  }

  /* ---------------- update ---------------- */

  private update(dt: number, t: number) {
    this.fpsAcc += dt;
    this.fpsN++;
    if (this.fpsAcc > 0.5) {
      this.fps = Math.round(this.fpsN / this.fpsAcc);
      this.fpsAcc = 0;
      this.fpsN = 0;
    }
    this.breathT += dt;

    if (this.mode === "walk") this.updateWalk(dt);
    else if (this.mode === "approach") this.updateApproach(dt);
    else if (this.mode === "aim" || this.mode === "watch" || this.mode === "place") this.updateStance(dt, t);
    else if (this.mode === "anim") this.updateStance(dt, t);

    this.updatePlayback(dt);
    this.updateStrike(dt);
    this.updateChalk(dt);
    this.updateDust(dt);
    this.updateOpponent(dt, t);
    this.updateFpArms(dt, t);
    this.updateCueLines();
    this.updateNearby();

    if (this.hudT <= 0) {
      this.hudT = 0.12;
      this.emitHud();
    }
    this.hudT -= dt;
  }

  private updateWalk(dt: number) {
    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const input = new THREE.Vector2();
    if (this.keys.has("KeyW")) input.y += 1;
    if (this.keys.has("KeyS")) input.y -= 1;
    if (this.keys.has("KeyD")) input.x += 1;
    if (this.keys.has("KeyA")) input.x -= 1;
    const running = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    const maxV = running ? RUN : WALK;
    if (input.lengthSq() > 0) input.normalize();
    const target = new THREE.Vector2(
      fwd.x * input.y + right.x * input.x,
      fwd.z * input.y + right.z * input.x,
    ).multiplyScalar(maxV);
    const accel = input.lengthSq() > 0 ? 9 : 12;
    this.vel.lerp(target, 1 - Math.exp(-accel * dt));
    const speed = this.vel.length();
    const next = new THREE.Vector3(this.pos.x + this.vel.x * dt, 0, this.pos.z + this.vel.y * dt);
    this.resolveCollisions(next);
    this.pos.copy(next);
    if (speed > 0.1) {
      this.walkBob += dt * speed * 4.2;
    }
    const bob = Math.sin(this.walkBob) * 0.022 * Math.min(1, speed / WALK);
    const breath = Math.sin(this.breathT * 1.5) * 0.006;
    this.camera.position.set(this.pos.x, EYE_STAND + bob + breath, this.pos.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
    // walking footsteps
    if (speed > 0.6 && Math.floor(this.walkBob / Math.PI) !== Math.floor((this.walkBob - dt * speed * 4.2) / Math.PI)) {
      this.audio.footstep(0, 0.5);
    }
  }

  private resolveCollisions(p: THREE.Vector3) {
    const r = 0.28;
    p.x = Math.max(this.hall.bounds.minX, Math.min(this.hall.bounds.maxX, p.x));
    p.z = Math.max(this.hall.bounds.minZ, Math.min(this.hall.bounds.maxZ, p.z));
    for (const b of this.hall.colliders) {
      const cx = Math.max(b.minX, Math.min(b.maxX, p.x));
      const cz = Math.max(b.minZ, Math.min(b.maxZ, p.z));
      const dx = p.x - cx;
      const dz = p.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r) {
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          p.x = cx + (dx / d) * r;
          p.z = cz + (dz / d) * r;
        } else {
          // inside the box: push out through the nearest face
          const pushes: Array<[number, number]> = [
            [b.minX - r - p.x, 0],
            [b.maxX + r - p.x, 0],
            [0, b.minZ - r - p.z],
            [0, b.maxZ + r - p.z],
          ];
          let best: [number, number] = pushes[0];
          for (const pu of pushes) if (Math.abs(pu[0] + pu[1]) < Math.abs(best[0] + best[1])) best = pu;
          p.x += best[0];
          p.z += best[1];
        }
      }
    }
  }

  private updateApproach(dt: number) {
    const table = this.stanceTable;
    if (!table) {
      this.mode = "walk";
      return;
    }
    this.stanceT = Math.min(1, this.stanceT + dt / 0.9);
    const e = this.stanceT * this.stanceT * (3 - 2 * this.stanceT);
    const { pos, quat } = this.stancePose();
    const cam = this.camera;
    cam.position.lerpVectors(this.fromPos, pos, e);
    const look = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(cam.position, this.aimLookPoint(), new THREE.Vector3(0, 1, 0)));
    cam.quaternion.copy(this.fromQuat).slerp(look, e);
    void quat;
    if (this.stanceT >= 1) {
      this.mode = this.match?.myTurn ? "aim" : "watch";
      this.pos.set(pos.x, 0, pos.z);
      this.yaw = Math.atan2(-(this.aimLookPoint().x - pos.x), -(this.aimLookPoint().z - pos.z));
    }
  }

  private aimLookPoint(): THREE.Vector3 {
    const cue = this.cueBallPos();
    if (!cue || !this.ballTable) return new THREE.Vector3(0, TABLE_HEIGHT, 0);
    const w = this.toWorld(cue.x, cue.z);
    w.y = TABLE_HEIGHT + this.ballRadius();
    w.x += Math.cos(this.aimAngle) * 0.4;
    w.z += Math.sin(this.aimAngle) * 0.4;
    return w;
  }

  /** Camera position behind the cue ball on the aim line. */
  private stancePose() {
    const cue = this.cueBallPos();
    const base = cue ? this.toWorld(cue.x, cue.z) : (this.ballTable?.position.clone() ?? new THREE.Vector3());
    const ax = Math.cos(this.aimAngle);
    const az = Math.sin(this.aimAngle);
    const dist = 0.78;
    const pos = new THREE.Vector3(base.x - ax * dist + (-az) * 0.12, EYE_AIM, base.z - az * dist + ax * 0.12);
    const quat = new THREE.Quaternion();
    return { pos, quat };
  }

  private updateStance(dt: number, _t: number) {
    if (!this.ballTable) return;
    const { pos } = this.stancePose();
    const sway = this.mode === "aim" ? Math.sin(this.breathT * 1.3) * 0.004 : Math.sin(this.breathT * 1.1) * 0.006;
    // keep the stance centred on the cue ball while the aim angle changes
    this.camera.position.set(pos.x, EYE_AIM + sway, pos.z);
    this.camera.lookAt(this.aimLookPoint());
    if (this.mode === "aim" && this.mouseDown === false) {
      this.pull = Math.max(0, this.pull - dt * 0.2);
    }
    this.stanceT += dt;
    // pull animation for player's cue
    this.recoil = this.mode === "aim" ? this.pull : 0;
    if (this.mode === "aim" && this.match && !this.canShoot() && this.match.myTurn && this.match.ballInHand !== "none") {
      this.mode = "place";
    }
    if (this.mode === "watch" && this.match?.myTurn && !this.playback) {
      this.mode = this.match.ballInHand !== "none" ? "place" : "aim";
    }
    if (this.mode === "place" && this.match?.ballInHand === "none") this.mode = "aim";
    void dt;
  }

  private updatePlayback(dt: number) {
    const p = this.playback;
    if (!p) return;
    p.t += dt * this.slowMo;
    const target = Math.floor(p.t * 60);
    while (p.idx < p.frames.length && p.idx < target) {
      const frame = p.frames[p.idx];
      const pocketedNow = new Set<number>();
      const ballsNow: StoredBall[] = [];
      for (let i = 0; i < frame.length; i += 7) {
        const id = frame[i];
        const x = frame[i + 1];
        const z = frame[i + 2];
        const wx = frame[i + 3];
        const wy = frame[i + 4];
        const wz = frame[i + 5];
        const pk = frame[i + 6] === 1;
        ballsNow.push({ id, x, z, pocketed: pk });
        const mesh = this.ballMeshes.get(id);
        const prev = p.prevPos.get(id);
        if (pk) pocketedNow.add(id);
        if (mesh) {
          const w = this.toWorld(x, z);
          mesh.position.set(w.x, TABLE_HEIGHT + this.ballRadius(), w.z);
          mesh.visible = !pk || (p.pocketed.has(id) && false) ? true : !pk;
          const om = Math.hypot(wx, wy, wz);
          if (om > 1e-6 && !pk) {
            const axis = new THREE.Vector3(wx / om, wy / om, wz / om);
            mesh.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, om / 60));
          }
        }
        if (prev && !pk) {
          const moved = Math.hypot(prev.x - x, prev.z - z);
          void moved;
        }
        p.prevPos.set(id, { x, z });
      }
      // audio events inferred from frames
      for (const id of pocketedNow) {
        if (!p.pocketed.has(id)) {
          p.pocketed.add(id);
          this.audio.pocket(0, this.distanceToCamera(id));
        }
      }
      const cue = ballsNow.find((b) => b.id === 0);
      if (cue && p.idx === 0) this.audio.cueHit(this.strikeFrom, 0, 0.6);
      if (ballsNow.length) {
        this.detectContacts(ballsNow);
      }
      p.idx++;
    }
    if (p.idx >= p.frames.length) {
      const kind = p.kind;
      this.playback = null;
      this.syncBalls(p.final);
      this.mode = this.match?.myTurn ? "aim" : "watch";
      if (this.mode === "aim" && this.match && this.match.ballInHand !== "none") this.placement = null;
      if (kind === "mine") this.strikeT = -1;
      if (kind === "theirs") this.oppStrikeT = -1;
      this.cb.onAnimDone(kind);
    }
  }

  private contactCache = new Set<string>();
  private detectContacts(balls: StoredBall[]) {
    const R = this.ballRadius();
    const pos = balls.filter((b) => !b.pocketed);
    const next = new Set<string>();
    for (let i = 0; i < pos.length; i++) {
      for (let k = i + 1; k < pos.length; k++) {
        const a = pos[i];
        const b = pos[k];
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        if (d < 2 * R * 1.02) {
          const key = `${a.id}-${b.id}`;
          next.add(key);
          if (!this.contactCache.has(key)) {
            this.audio.ballHit(0.5, this.panFor(a.x, a.z), this.distanceToCamera(a.id));
          }
        }
      }
    }
    this.contactCache = next;
    const xMax = (this.ballTable?.cfg.halfL ?? 1) - R;
    const zMax = (this.ballTable?.cfg.halfW ?? 1) - R;
    for (const b of pos) {
      if (Math.abs(b.x) > xMax - 0.0005 || Math.abs(b.z) > zMax - 0.0005) {
        const key = `c${b.id}`;
        if (!this.contactCache.has(key)) this.audio.cushion(0.5, this.panFor(b.x, b.z), this.distanceToCamera(b.id));
        next.add(key);
      }
    }
  }

  private panFor(x: number, z: number) {
    const w = this.toWorld(x, z);
    const local = w.clone().sub(this.camera.position);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    return Math.max(-1, Math.min(1, local.dot(right) / 3));
  }

  private distanceToCamera(id: number): number {
    const m = this.ballMeshes.get(id);
    return m ? m.position.distanceTo(this.camera.position) : 1;
  }

  private updateStrike(dt: number) {
    if (this.strikeT >= 0) {
      this.strikeT += dt;
      if (this.strikeT > 0.9) this.strikeT = -1;
    }
  }

  private updateChalk(dt: number) {
    if (this.chalkT < 0 || !this.ballTable) {
      this.chalkObj.visible = false;
      return;
    }
    const cue = this.cueBallPos();
    if (!cue) return;
    this.chalkT += dt;
    const t = this.chalkT;
    const holder = this.hall.tables.find((x) => x.id === this.match?.tableId)?.build.chalkHolder;
    const holderW = holder ? this.ballTable.position.clone().add(holder) : new THREE.Vector3();
    const tip = this.cueTipWorld();
    const aimDir = new THREE.Vector3(Math.cos(this.aimAngle), 0, Math.sin(this.aimAngle));
    const tipChalk = tip.clone().add(new THREE.Vector3(0, 0.005, 0)).addScaledVector(aimDir, -0.01);
    this.chalkObj.visible = true;
    let p = new THREE.Vector3();
    if (t < 0.5) {
      p = holderW.clone().lerp(tipChalk, t / 0.5);
      p.y += Math.sin((t / 0.5) * Math.PI) * 0.12;
    } else if (t < 1.4) {
      const a = (t - 0.5) * Math.PI * 4;
      p.copy(tipChalk).add(new THREE.Vector3(Math.cos(a) * 0.004, Math.sin(a) * 0.004, 0));
      this.chalkObj.rotation.set(0, this.aimAngle, Math.sin(a) * 0.4);
      if (Math.random() < 0.6) this.spawnDust(tipChalk);
      if (Math.abs(t - 0.5) < dt) this.audio.chalk(this.panFor(cue.x, cue.z), 0.6);
    } else if (t < 2.0) {
      p = tipChalk.clone().lerp(holderW, (t - 1.4) / 0.6);
    } else {
      this.chalkT = -1;
      this.chalkObj.visible = false;
      this.audio.place(0, 0.6);
      return;
    }
    this.chalkObj.position.copy(p);
    if (t < 0.5) this.chalkObj.rotation.set(0, this.aimAngle, 0);
    this.dustUpdateNoop();
  }

  private dustUpdateNoop() {
    /* placeholder hook for future per-frame chalk effects */
  }

  private spawnDust(at: THREE.Vector3) {
    for (let k = 0; k < 2; k++) {
      const i = this.dustCount % 300;
      this.dustCount++;
      this.dustPos[i * 3] = at.x + (Math.random() - 0.5) * 0.02;
      this.dustPos[i * 3 + 1] = at.y + Math.random() * 0.02;
      this.dustPos[i * 3 + 2] = at.z + (Math.random() - 0.5) * 0.02;
      this.dustLife[i] = 1.2;
    }
  }

  private updateDust(dt: number) {
    for (let i = 0; i < 300; i++) {
      if (this.dustLife[i] > 0) {
        this.dustLife[i] -= dt;
        this.dustPos[i * 3 + 1] += dt * 0.04;
        if (this.dustLife[i] <= 0) this.dustPos[i * 3 + 1] = -10;
      }
    }
    (this.dust.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  }

  private cueTipWorld(): THREE.Vector3 {
    const cue = this.cueBallPos();
    if (!cue || !this.ballTable) return new THREE.Vector3();
    const w = this.toWorld(cue.x, cue.z);
    const ax = Math.cos(this.aimAngle);
    const az = Math.sin(this.aimAngle);
    const gap = this.ballRadius() + 0.012 + (this.mode === "aim" ? this.pull : 0);
    return new THREE.Vector3(w.x - ax * gap, TABLE_HEIGHT + this.ballRadius() + this.spin.top * this.ballRadius(), w.z - az * gap);
  }

  private updateCueLines() {
    const cue = this.cueBallPos();
    const showAim = this.mode === "aim" && cue && this.canShoot();
    this.aimLine.visible = !!showAim;
    this.aimLine2.visible = !!showAim;
    if (!showAim || !cue || !this.ballTable) {
      this.cueObj.visible = false;
      return;
    }
    const ballW = this.toWorld(cue.x, cue.z);
    ballW.y = TABLE_HEIGHT + this.ballRadius();
    const dir = new THREE.Vector3(Math.cos(this.aimAngle), 0, Math.sin(this.aimAngle));
    // predicted first contact
    const R = this.ballRadius();
    let bestT = Infinity;
    let hit: { x: number; z: number; id: number } | null = null;
    for (const b of this.match!.balls) {
      if (b.pocketed || b.id === 0) continue;
      const bw = this.toWorld(b.x, b.z);
      const rel = new THREE.Vector3(bw.x - ballW.x, 0, bw.z - ballW.z);
      const proj = rel.dot(dir);
      if (proj <= 0) continue;
      const perp = rel.clone().addScaledVector(dir, -proj).length();
      if (perp < 2 * R) {
        const t = proj - Math.sqrt(4 * R * R - perp * perp);
        if (t < bestT) {
          bestT = t;
          hit = { x: b.x, z: b.z, id: b.id };
        }
      }
    }
    const cfg = this.ballTable.cfg;
    const xMax = cfg.halfL - R;
    const zMax = cfg.halfW - R;
    let wallT = Infinity;
    if (dir.x > 0.0001) wallT = Math.min(wallT, (xMax - ballW.x + this.ballTable.position.x) / dir.x);
    if (dir.x < -0.0001) wallT = Math.min(wallT, (-xMax - ballW.x + this.ballTable.position.x) / dir.x);
    if (dir.z > 0.0001) wallT = Math.min(wallT, (zMax - ballW.z + this.ballTable.position.z) / dir.z);
    if (dir.z < -0.0001) wallT = Math.min(wallT, (-zMax - ballW.z + this.ballTable.position.z) / dir.z);
    const endT = hit ? Math.min(bestT, 4) : Math.min(wallT, 4);
    const endPt = ballW.clone().addScaledVector(dir, Math.max(0, endT));
    this.aimLine.geometry.setFromPoints([ballW, endPt]);
    this.aimLine.computeLineDistances?.();
    if (hit) {
      const hw = this.toWorld(hit.x, hit.z);
      hw.y = ballW.y;
      const toObj = hw.clone().sub(endPt).normalize();
      this.aimLine2.geometry.setFromPoints([hw, hw.clone().addScaledVector(toObj, 0.35)]);
    } else {
      this.aimLine2.visible = false;
    }
    // cue visual: tip at the cue ball, butt behind, slight elevation from bridge
    this.cueObj.visible = true;
    const tip = this.cueTipWorld();
    this.cueObj.position.copy(tip);
    const back = tip.clone().addScaledVector(dir, -1);
    this.cueObj.lookAt(back);
    this.ghost.visible = false;
  }

  private updateNearby() {
    this.nearRack = null;
    for (let i = 0; i < this.hall.racks.length; i++) {
      const r = this.hall.racks[i];
      for (let c = 0; c < r.cues.length; c++) {
        const dz = this.pos.z - r.position.z;
        const dx = this.pos.x - r.position.x;
        if (Math.hypot(dx, dz) < 1.7) {
          if (!this.nearRack || c >= 0) this.nearRack = { index: c, rack: r };
          break;
        }
      }
      if (this.nearRack) break;
    }
  }

  private updateOpponent(dt: number, t: number) {
    if (!this.opp || !this.match) return;
    const m = this.match;
    let stance: "stand" | "aim" | "sit" = "stand";
    const look = m.opponentTurn ? this.cueBallLook() : this.camera.position.clone();
    let rightHand: THREE.Vector3 | undefined;
    let leftHand: THREE.Vector3 | undefined;
    let cueTip: THREE.Vector3 | undefined;
    let cueDir: THREE.Vector3 | undefined;
    let walking = false;
    if (m.opponentTurn) {
      stance = "aim";
      // opponent lines up the shot on their side of the table
      const cue = this.cueBallPos();
      if (cue && this.ballTable) {
        const cb = this.toWorld(cue.x, cue.z);
        cb.y = TABLE_HEIGHT + this.ballRadius();
        const toBall = cb.clone().sub(this.oppPos);
        toBall.y = 0;
        toBall.normalize();
        cueDir = toBall;
        const pull = this.oppStrikeT >= 0 ? Math.max(0, 0.18 - this.oppStrikeT * 0.8) : 0.1 + Math.sin(t * 1.1) * 0.02;
        const tip = cb.clone().addScaledVector(toBall, -(this.ballRadius() + 0.012 + pull));
        tip.y = cb.y + 0.0;
        cueTip = tip;
        rightHand = tip.clone().addScaledVector(toBall, -0.6).add(new THREE.Vector3(0, -0.06, 0));
        leftHand = cb.clone().addScaledVector(toBall, -0.28);
        leftHand.y = TABLE_HEIGHT + 0.02;
        if (this.oppChalkT >= 0) {
          // chalking with the cue tip
          this.oppChalkT += dt;
          if (this.oppChalkT > 2.2) this.oppChalkT = -1;
        }
        // occasional practice strokes before the shot
        if (this.oppStrikeT < 0 && Math.sin(t * 0.7) > 0.98) {
          this.oppStrikeT = 0;
        }
      }
    } else {
      stance = "stand";
      // watch the table / the player occasionally
      if (Math.sin(t * 0.25) > 0.6) walking = false;
    }
    if (this.oppStrikeT >= 0) {
      this.oppStrikeT += dt;
      if (this.oppStrikeT > 1.0) this.oppStrikeT = -1;
    }
    if (m.opponentTurn && this.oppStrikeT >= 0) {
      walking = false;
    }
    const cueTipV = cueTip ?? new THREE.Vector3();
    this.opp.update(dt, t, {
      stance,
      headLook: look,
      rightHandWorld: rightHand,
      leftHandWorld: leftHand,
      cueTipWorld: cueTip ? cueTipV : undefined,
      cueDirWorld: cueDir,
      walking,
    });
  }

  private cueBallLook() {
    const cue = this.cueBallPos();
    if (!cue) return this.camera.position.clone();
    const w = this.toWorld(cue.x, cue.z);
    w.y = TABLE_HEIGHT + 0.05;
    return w;
  }

  private updateFpArms(_dt: number, t: number) {
    // hide in walk mode when no cue is held
    const showCueArms = this.mode === "aim" || this.mode === "anim" || this.mode === "approach" || this.mode === "place" || this.cueHeld || this.chalkT >= 0;
    const arms = [this.fpArmR, this.fpArmL];
    for (const a of arms) {
      a.upper.visible = showCueArms;
      a.lower.visible = showCueArms;
      a.hand.visible = showCueArms;
    }
    if (!showCueArms) return;
    const camPos = this.camera.position;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const shR = camPos.clone().addScaledVector(right, 0.2).addScaledVector(up, -0.2).addScaledVector(fwd, 0.02);
    const shL = camPos.clone().addScaledVector(right, -0.2).addScaledVector(up, -0.2).addScaledVector(fwd, 0.02);
    let handR: THREE.Vector3;
    let handL: THREE.Vector3;
    let dirR = fwd.clone();
    if (this.mode === "aim" || this.mode === "anim" || this.mode === "place") {
      const cueDir = new THREE.Vector3(Math.cos(this.aimAngle), 0, Math.sin(this.aimAngle));
      const tip = this.cueTipWorld();
      const grip = tip.clone().addScaledVector(cueDir, -(0.45 + this.recoil));
      handR = grip;
      dirR = cueDir.clone().negate();
      const cue = this.cueBallPos();
      const bridgeDist = [0.26, 0.2, 0.36][this.bridgeStyle];
      const base = cue ? this.toWorld(cue.x, cue.z) : tip;
      handL = base.clone().addScaledVector(cueDir, -bridgeDist);
      handL.y = TABLE_HEIGHT + 0.03 + (this.bridgeStyle === 1 ? 0.01 : 0);
      if (this.chalkT >= 0 && this.chalkT < 2) {
        handR = this.chalkObj.position.clone();
      }
    } else if (this.cueHeld) {
      handR = camPos.clone().addScaledVector(right, 0.24).addScaledVector(up, -0.36).addScaledVector(fwd, 0.45);
      handL = camPos.clone().addScaledVector(right, -0.08).addScaledVector(up, -0.36).addScaledVector(fwd, 0.4);
      dirR = fwd.clone().addScaledVector(up, -0.3).normalize();
    } else {
      handR = camPos.clone().addScaledVector(right, 0.22).addScaledVector(up, -0.5).addScaledVector(fwd, 0.3);
      handL = camPos.clone().addScaledVector(right, -0.2).addScaledVector(up, -0.5).addScaledVector(fwd, 0.25);
    }
    // gentle idle sway
    const sway = Math.sin(t * 1.2) * 0.003;
    handR.y += sway;
    this.placeLimb(this.fpArmR, shR, handR, dirR);
    this.placeLimb(this.fpArmL, shL, handL, new THREE.Vector3(fwd.x, fwd.y, fwd.z));
    if (this.cueHeld && !(this.mode === "aim")) {
      this.heldCue.visible = true;
    }
  }

  private placeLimb(arm: { upper: THREE.Mesh; lower: THREE.Mesh; hand: THREE.Group }, shoulder: THREE.Vector3, wrist: THREE.Vector3, handDir: THREE.Vector3) {
    const l1 = 0.3;
    const l2 = 0.27;
    const d = wrist.clone().sub(shoulder);
    const dist = Math.min(d.length(), l1 + l2 - 0.01);
    const dir = d.normalize();
    const elbowPole = new THREE.Vector3(0, -1, 0);
    const x = (l1 * l1 + dist * dist - l2 * l2) / (2 * dist);
    const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const pole = elbowPole.clone().addScaledVector(dir, -elbowPole.dot(dir)).normalize();
    const elbow = shoulder.clone().addScaledVector(dir, x).addScaledVector(pole, h);
    const end = shoulder.clone().addScaledVector(dir, dist);
    this.orientSeg(arm.upper, shoulder, elbow, 0.04);
    this.orientSeg(arm.lower, elbow, end, 0.034);
    arm.hand.position.copy(end);
    const hd = handDir.clone().normalize();
    if (hd.lengthSq() > 0.0001) arm.hand.lookAt(end.clone().add(hd));
  }

  private orientSeg(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r: number) {
    const dir = b.clone().sub(a);
    const len = Math.max(0.001, dir.length());
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.scale.set(r, len, r);
  }

  private emitHud() {
    const m = this.match;
    const nearMatch = !!this.nearestMatchTable();
    let hint = "";
    if (this.mode === "walk") {
      hint = nearMatch ? "E: play this table" : this.nearRack ? (this.cueHeld ? "E: return cue" : "E: pick up cue") : "WASD move · Shift run · E interact · C cue hold";
    } else if (this.mode === "approach") hint = "Moving to the table...";
    else if (this.mode === "aim") hint = this.canShoot() ? "Drag down to pull back, release to shoot · F chalk · C bridge · Q leave" : "Waiting for your turn · Q leave";
    else if (this.mode === "place") hint = "Click on the table to place the cue ball";
    else if (this.mode === "watch") hint = "Opponent's turn · Q to walk away";
    else hint = "";
    this.cb.onHud({
      mode: this.mode,
      power: Math.min(1, this.pull / 0.32),
      canShoot: this.canShoot(),
      nearMatchTable: nearMatch,
      nearRack: !!this.nearRack,
      cueHeld: this.cueHeld,
      hint,
      bridge: ["Open bridge", "Closed bridge", "Long-reach bridge"][this.bridgeStyle],
      pose: ["Relaxed diagonal", "Vertical", "Horizontal"][this.cueHoldPose],
      spin: { ...this.spin },
      fps: this.fps,
    });
  }

  /** Current on-table state clone for UI (not authoritative). */
  get rackPreview(): StoredBall[] {
    return rackBalls(this.match?.mode ?? "pool8");
  }
}

export { ROOM, randomAppearance };
