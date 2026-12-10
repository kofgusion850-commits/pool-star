import * as THREE from "three";
import { createCue, cueStyleFor } from "./equipment";

export type HairStyle = "short" | "curly" | "wavy" | "long";
export type Stance = "stand" | "aim" | "sit";

export interface Appearance {
  gender: "male" | "female";
  skin: string;
  hair: HairStyle;
  hairColor: string;
  shirt: string;
  trousers: string;
  shoes: string;
  cue?: string;
}

export interface HumanPose {
  stance: Stance;
  headLook: THREE.Vector3; // world point to look at
  rightHandWorld?: THREE.Vector3; // grip target (world)
  leftHandWorld?: THREE.Vector3; // bridge target (world)
  cueTipWorld?: THREE.Vector3; // cue tip (world) when holding a cue
  cueDirWorld?: THREE.Vector3; // aim direction (horizontal, world)
  walking?: boolean;
}

const UNIT_CYL = new THREE.CylinderGeometry(1, 1, 1, 14, 1);
const UNIT_SPH = new THREE.SphereGeometry(1, 16, 12);

/** Two-bone IK: returns the elbow/knee position for a chain starting at `a`. */
export function solveTwoBone(a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3): { elbow: THREE.Vector3; end: THREE.Vector3 } {
  const d = new THREE.Vector3().subVectors(target, a);
  let dist = d.length();
  const maxD = l1 + l2 - 1e-3;
  if (dist > maxD) dist = maxD;
  if (dist < 1e-4) return { elbow: a.clone().add(pole.clone().normalize().multiplyScalar(l1)), end: a.clone() };
  const dir = d.clone().normalize();
  const x = (l1 * l1 + dist * dist - l2 * l2) / (2 * dist); // distance along dir
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const p = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir)));
  if (p.lengthSq() < 1e-6) p.set(0, 1, 0).sub(dir.clone().multiplyScalar(dir.y));
  p.normalize();
  const elbow = a.clone().add(dir.clone().multiplyScalar(x)).add(p.multiplyScalar(h));
  const end = a.clone().add(dir.multiplyScalar(dist));
  return { elbow, end };
}

/** Orient a unit cylinder/sphere-based limb between two points. */
function orient(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r: number) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(0.001, dir.length());
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.scale.set(r, len, r);
}

function mat(color: string, roughness = 0.6, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}) {
  return new THREE.MeshPhysicalMaterial({ color, roughness, ...extra });
}

interface Limb {
  upper: THREE.Mesh;
  lower: THREE.Mesh;
  jointA: THREE.Mesh;
  jointB: THREE.Mesh;
  hand?: THREE.Group;
}

/**
 * A full-body procedural human: head with face details, hair variants, torso,
 * arms and legs with IK, hands with five fingers, and a cue for holding.
 */
export class Humanoid {
  readonly root = new THREE.Group();
  private head = new THREE.Group();
  private torso: THREE.Mesh;
  private pelvis: THREE.Mesh;
  private lidL!: THREE.Mesh;
  private lidR!: THREE.Mesh;
  private eyes: THREE.Mesh[] = [];
  private rightArm: Limb;
  private leftArm: Limb;
  private legL: Limb;
  private legR: Limb;
  private cue: THREE.Group;
  private breathT = Math.random() * 10;
  private blinkTimer = 2 + Math.random() * 3;
  private blinkPhase = 0;
  private yawSmooth = 0;
  private pitchSmooth = 0;
  private stepPhase = 0;
  private handR = new THREE.Vector3();
  private handL = new THREE.Vector3();
  private initialized = false;
  private stance: Stance = "stand";
  readonly appearance: Appearance;

  constructor(app: Appearance) {
    this.appearance = app;
    const skin = app.skin;
    const shirt = mat(app.shirt, 0.92, { sheen: 0.8, sheenRoughness: 0.6, sheenColor: new THREE.Color("#ffffff") });
    const trousers = mat(app.trousers, 0.9);
    const shoes = mat(app.shoes, 0.35, { clearcoat: 0.6 });
    const skinM = mat(skin, 0.5, { sheen: 0.25, sheenColor: new THREE.Color("#ffd7c2"), sheenRoughness: 0.5 });

    // ---- torso & pelvis ----
    const torsoMat = shirt;
    this.torso = new THREE.Mesh(UNIT_CYL, torsoMat);
    this.torso.castShadow = true;
    this.pelvis = new THREE.Mesh(UNIT_CYL, trousers);
    this.pelvis.castShadow = true;
    this.root.add(this.torso, this.pelvis);

    const shoulderL = new THREE.Mesh(UNIT_SPH, torsoMat);
    shoulderL.scale.set(0.085, 0.07, 0.08);
    shoulderL.name = "shoulderL";
    this.root.add(shoulderL);

    // ---- head ----
    const skull = new THREE.Mesh(UNIT_SPH, skinM);
    skull.scale.set(0.094, 0.112, 0.1);
    skull.castShadow = true;
    this.head.add(skull);
    const jaw = new THREE.Mesh(UNIT_SPH, skinM);
    jaw.scale.set(0.078, 0.06, 0.08);
    jaw.position.set(0, -0.068, 0.03);
    this.head.add(jaw);
    const neck = new THREE.Mesh(UNIT_CYL, skinM);
    neck.scale.set(0.048, 0.12, 0.048);
    neck.position.set(0, -0.15, -0.01);
    this.head.add(neck);
    for (const s of [-1, 1]) {
      const ear = new THREE.Mesh(UNIT_SPH, skinM);
      ear.scale.set(0.014, 0.03, 0.02);
      ear.position.set(s * 0.094, -0.005, 0);
      this.head.add(ear);
    }
    // eyes
    const eyeWhite = mat("#f4f1ea", 0.25, { clearcoat: 0.8 });
    const iris = mat(app.gender === "female" ? "#4b3621" : "#3f3a2e", 0.3);
    const lidMat = skinM;
    for (const s of [-1, 1]) {
      const w = new THREE.Mesh(UNIT_SPH, eyeWhite);
      w.scale.set(0.02, 0.012, 0.01);
      w.position.set(s * 0.036, 0.018, 0.086);
      this.head.add(w);
      const i = new THREE.Mesh(UNIT_SPH, iris);
      i.scale.set(0.0085, 0.0085, 0.006);
      i.position.set(s * 0.036, 0.018, 0.094);
      this.head.add(i);
      this.eyes.push(w, i);
      const lid = new THREE.Mesh(UNIT_SPH, lidMat);
      lid.scale.set(0.024, 0.014, 0.012);
      lid.position.set(s * 0.036, 0.03, 0.086);
      this.head.add(lid);
      if (s < 0) this.lidL = lid;
      else this.lidR = lid;
      const brow = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.007, 0.012), mat(app.hairColor, 0.8));
      brow.position.set(s * 0.036, 0.046, 0.088);
      brow.rotation.z = s * -0.12;
      this.head.add(brow);
    }
    const nose = new THREE.Mesh(UNIT_SPH, skinM);
    nose.scale.set(0.014, 0.026, 0.017);
    nose.position.set(0, -0.012, 0.1);
    this.head.add(nose);
    const lips = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.008, 0.01), mat(app.gender === "female" ? "#a8483d" : "#8b4a40", 0.5));
    lips.position.set(0, -0.045, 0.094);
    this.head.add(lips);
    if (app.gender === "male") {
      const stubble = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 8, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45), mat(app.hairColor, 0.95, { transparent: true, opacity: 0.22 }));
      stubble.position.set(0, -0.02, 0);
      stubble.scale.set(1.0, 1.1, 1.02);
      this.head.add(stubble);
    }
    this.addHair(app.hair, app.hairColor);

    // ---- arms ----
    this.rightArm = this.makeLimb(skinM, shirt, 0.04, 0.035);
    this.leftArm = this.makeLimb(skinM, shirt, 0.04, 0.035);
    this.rightArm.hand = this.makeHand(skinM);
    this.leftArm.hand = this.makeHand(skinM);
    this.root.add(this.rightArm.hand!, this.leftArm.hand!);
    this.legL = this.makeLimb(trousers, trousers, 0.07, 0.055);
    this.legR = this.makeLimb(trousers, trousers, 0.07, 0.055);
    for (const leg of [this.legL, this.legR]) {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.07, 0.25), shoes);
      foot.castShadow = true;
      foot.name = "foot";
      leg.hand = foot as unknown as THREE.Group;
      this.root.add(foot);
    }

    // ---- cue held in the right hand ----
    this.cue = createCue(cueStyleFor(app.cue));
    this.cue.visible = false;
    this.root.add(this.cue);

    this.root.add(this.head);
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = true;
    });
    this.applyStanding(0);
    this.head.position.set(0, 1.56, 0);
    this.stance = "stand";
  }

  private addHair(style: HairStyle, color: string) {
    const hm = mat(color, 0.55, { sheen: 0.4, sheenColor: new THREE.Color(color) });
    if (style === "curly") {
      let seed = 7;
      const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      for (let i = 0; i < 26; i++) {
        const a = rnd() * Math.PI * 2;
        const elev = 0.2 + rnd() * 0.9;
        const c = new THREE.Mesh(UNIT_SPH, hm);
        const r = 0.034 + rnd() * 0.014;
        c.scale.setScalar(r);
        c.position.set(Math.cos(a) * 0.08, 0.08 + Math.sin(elev) * 0.06, Math.sin(a) * 0.08 - 0.01);
        this.head.add(c);
      }
      return;
    }
    const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 14, 0, Math.PI * 2, 0, Math.PI / 1.9), hm);
    cap.scale.set(0.103, 0.09, 0.108);
    cap.position.set(0, 0.04, -0.008);
    cap.castShadow = true;
    this.head.add(cap);
    if (style === "wavy") {
      for (const s of [-1, 1]) {
        const side = new THREE.Mesh(UNIT_SPH, hm);
        side.scale.set(0.03, 0.05, 0.06);
        side.position.set(s * 0.09, 0.0, -0.02);
        this.head.add(side);
      }
    }
    if (style === "long") {
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.3, 0.05), hm);
      back.position.set(0, -0.1, -0.075);
      this.head.add(back);
      for (const s of [-1, 1]) {
        const side = new THREE.Mesh(UNIT_CYL, hm);
        side.scale.set(0.024, 0.14, 0.024);
        side.position.set(s * 0.1, -0.05, 0.0);
        this.head.add(side);
      }
    }
  }

  private makeLimb(upperMat: THREE.Material, lowerMat: THREE.Material, r1: number, r2: number): Limb {
    const upper = new THREE.Mesh(UNIT_CYL, upperMat);
    const lower = new THREE.Mesh(UNIT_CYL, lowerMat);
    upper.scale.setScalar(r1);
    lower.scale.setScalar(r2);
    const jointA = new THREE.Mesh(UNIT_SPH, upperMat);
    jointA.scale.setScalar(r1 * 1.05);
    const jointB = new THREE.Mesh(UNIT_SPH, lowerMat);
    jointB.scale.setScalar(r2 * 1.05);
    this.root.add(upper, lower, jointA, jointB);
    return { upper, lower, jointA, jointB };
  }

  private makeHand(skinM: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.024, 0.095), skinM);
    palm.position.z = 0.04;
    g.add(palm);
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(UNIT_CYL, skinM);
      f.scale.set(0.0085, 0.036, 0.0085);
      const x = -0.03 + i * 0.02;
      f.position.set(x, 0, 0.1);
      f.rotation.x = Math.PI / 2;
      g.add(f);
      const nail = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.002, 0.008), mat("#f5d0c5", 0.3));
      nail.position.set(x, 0.009, 0.125);
      g.add(nail);
    }
    const thumb = new THREE.Mesh(UNIT_CYL, skinM);
    thumb.scale.set(0.0095, 0.03, 0.0095);
    thumb.position.set(-0.05, -0.002, 0.05);
    thumb.rotation.z = Math.PI / 3;
    g.add(thumb);
    return g;
  }

  /** Standing rest pose; leg/arm targets are relaxed by default. */
  private applyStanding(_dt: number) {
    /* base positions are set by applyPose each frame */
  }

  /** Walks or stands at a world position facing a yaw. */
  setPlacement(pos: THREE.Vector3, yaw: number) {
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;
    this.root.updateMatrixWorld(true);
  }

  /** Per-frame update: breathing, blinking, head look, IK and optional cue. */
  update(dt: number, t: number, pose: HumanPose) {
    this.breathT += dt;
    this.stance = pose.stance;
    const world = this.root.matrixWorld;
    const toLocal = (v: THREE.Vector3) => v.clone().applyMatrix4(new THREE.Matrix4().copy(world).invert());
    const sitting = pose.stance === "sit";
    const aiming = pose.stance === "aim";
    const breath = Math.sin(this.breathT * 1.7) * 0.006;
    const hipY = sitting ? 0.5 : 0.92;
    const shoulderY = (aiming ? 1.24 : sitting ? 1.02 : 1.42) + breath;
    const shoulderZ = aiming ? 0.2 : 0;
    const neckY = shoulderY + 0.12;

    // torso & pelvis (oriented segments)
    const hip = new THREE.Vector3(0, hipY, 0);
    const chest = new THREE.Vector3(0, shoulderY - 0.1, shoulderZ * 0.7);
    const shoulderC = new THREE.Vector3(0, shoulderY, shoulderZ);
    const pelvisTop = new THREE.Vector3(0, hipY + 0.09, 0);
    const pelvisBottom = new THREE.Vector3(0, hipY - 0.08, 0);
    orient(this.torso, chest, shoulderC, this.appearance.gender === "female" ? 0.148 : 0.165);
    orient(this.pelvis, pelvisBottom, pelvisTop, 0.15);
    this.torso.scale.x *= 1.0;
    const sL = this.root.getObjectByName("shoulderL") as THREE.Mesh;
    sL.position.set(0.18, shoulderY - 0.02, shoulderZ);
    sL.scale.set(0.085, 0.07, 0.08);

    // head look
    const headBase = new THREE.Vector3(0, neckY + 0.14, shoulderZ + 0.02);
    this.head.position.copy(headBase);
    let targetYaw = 0;
    let targetPitch = 0;
    const lookLocal = toLocal(pose.headLook);
    const dirHead = lookLocal.clone().sub(headBase);
    if (dirHead.lengthSq() > 1e-4) {
      targetYaw = Math.atan2(dirHead.x, dirHead.z);
      targetPitch = -Math.atan2(dirHead.y, Math.hypot(dirHead.x, dirHead.z));
    }
    const k = 1 - Math.exp(-dt * 4);
    this.yawSmooth += (targetYaw - this.yawSmooth) * k;
    this.pitchSmooth += (targetPitch - this.pitchSmooth) * k;
    this.head.rotation.set(this.pitchSmooth * 0.7, this.yawSmooth * 0.8, 0);
    // subtle idle sway
    this.head.rotation.z = Math.sin(this.breathT * 0.6) * 0.02;

    // blink
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkPhase = 0.18;
      this.blinkTimer = 2.5 + Math.random() * 4;
    }
    let lidDrop = 0;
    if (this.blinkPhase > 0) {
      this.blinkPhase -= dt;
      lidDrop = Math.sin(Math.max(0, this.blinkPhase) / 0.18 * Math.PI) * 0.018;
    }
    for (const lid of [this.lidL, this.lidR]) {
      lid.position.y = 0.03 - lidDrop;
    }

    // legs (IK to floor) with walking
    const hipL = new THREE.Vector3(-0.1, hipY - 0.06, 0);
    const hipR = new THREE.Vector3(0.1, hipY - 0.06, 0);
    if (sitting) {
      const footL = new THREE.Vector3(-0.1, 0.08, 0.5);
      const footR = new THREE.Vector3(0.1, 0.08, 0.5);
      this.placeLeg(this.legL, hipL, footL);
      this.placeLeg(this.legR, hipR, footR);
    } else {
      if (pose.walking) this.stepPhase += dt * 6.5;
      const sw = pose.walking ? Math.sin(this.stepPhase) * 0.2 : 0;
      this.placeLeg(this.legL, hipL, new THREE.Vector3(-0.1, 0.09, sw));
      this.placeLeg(this.legR, hipR, new THREE.Vector3(0.1, 0.09, -sw));
    }

    // arms
    const shR = new THREE.Vector3(-0.19, shoulderY - 0.02, shoulderZ); // character's right side (x<0 in local)
    const shL = new THREE.Vector3(0.19, shoulderY - 0.02, shoulderZ);
    const idleR = new THREE.Vector3(-0.2, hipY + 0.1, 0.1);
    const idleL = new THREE.Vector3(0.2, hipY + 0.1, 0.1);
    let tR = idleR.clone();
    let tL = idleL.clone();
    if (pose.rightHandWorld) tR = toLocal(pose.rightHandWorld);
    if (pose.leftHandWorld) tL = toLocal(pose.leftHandWorld);
    if (!pose.rightHandWorld && aiming) tR = new THREE.Vector3(-0.2, shoulderY - 0.2, 0.5);
    this.handR.lerp(tR, 1 - Math.exp(-dt * 10));
    this.handL.lerp(tL, 1 - Math.exp(-dt * 10));
    if (!this.initialized) {
      this.handR.copy(tR);
      this.handL.copy(tL);
      this.initialized = true;
    }
    this.placeArm(this.rightArm, shR, this.handR, new THREE.Vector3(-0.5, 0, -0.4));
    this.placeArm(this.leftArm, shL, this.handL, new THREE.Vector3(0.5, 0, -0.3));
    // hand orientation along the forearm
    if (this.rightArm.hand) this.placeHand(this.rightArm.hand, this.handR, pose.cueDirWorld ? toLocal(pose.cueDirWorld.clone().add(this.root.position)).sub(toLocal(this.root.position)) : new THREE.Vector3(0, 0, 1));
    if (this.leftArm.hand) this.placeHand(this.leftArm.hand, this.handL, new THREE.Vector3(0, 0, 1));

    // cue
    if (pose.cueTipWorld && pose.cueDirWorld) {
      const tip = toLocal(pose.cueTipWorld);
      const dirLocal = toLocal(pose.cueTipWorld.clone().add(pose.cueDirWorld)).sub(tip).normalize();
      // the cue lies along the aim line; its butt points back from the tip
      const butt = tip.clone().addScaledVector(dirLocal, -0.7);
      this.cue.visible = true;
      this.cue.position.copy(tip);
      this.cue.lookAt(tip.clone().addScaledVector(dirLocal, -1));
      void butt;
      // grip point on the cue
      const grip = tip.clone().addScaledVector(dirLocal, -0.62);
      this.handR.lerp(grip, 0.6);
    } else {
      this.cue.visible = false;
    }
  }

  private placeArm(limb: Limb, shoulder: THREE.Vector3, target: THREE.Vector3, pole: THREE.Vector3) {
    const { elbow, end } = solveTwoBone(shoulder, target, 0.29, 0.26, pole);
    orient(limb.upper, shoulder, elbow, 0.042);
    orient(limb.lower, elbow, end, 0.034);
    limb.jointA.position.copy(shoulder);
    limb.jointB.position.copy(elbow);
    limb.jointB.scale.setScalar(0.04);
    limb.jointA.scale.setScalar(0.045);
    if (limb.hand) limb.hand.position.copy(end);
    // the wrist point (end) keeps the hand glued to the forearm
  }

  private placeLeg(limb: Limb, hip: THREE.Vector3, foot: THREE.Vector3) {
    const pole = new THREE.Vector3(0, 0, 1);
    const { elbow: knee, end } = solveTwoBone(hip, foot, 0.44, 0.42, pole);
    orient(limb.upper, hip, knee, 0.075);
    orient(limb.lower, knee, end, 0.058);
    limb.jointA.position.copy(hip);
    limb.jointB.position.copy(knee);
    const shoe = limb.hand as unknown as THREE.Mesh;
    shoe.position.set(end.x, 0.04, end.z + 0.05);
  }

  private placeHand(hand: THREE.Group, wrist: THREE.Vector3, dir: THREE.Vector3) {
    hand.position.copy(wrist);
    const fwd = dir.clone().normalize();
    if (fwd.lengthSq() > 0.0001) hand.lookAt(wrist.clone().add(fwd));
  }

  dispose() {
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry !== UNIT_CYL && o.geometry !== UNIT_SPH && o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
  }
}

export function randomAppearance(seed: string, gender: "male" | "female" = "male"): Appearance {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const skins = ["#e0ac86", "#c68a5f", "#8d5a3b", "#f1c7a5", "#a86d46"];
  const hairs = ["#2b1c12", "#4b2e1b", "#8a5a2b", "#161616", "#c9a36b"];
  const shirts = ["#f8fafc", "#1e3a8a", "#7f1d1d", "#14532d", "#111827", "#f59e0b"];
  const trousers = ["#111827", "#334155", "#1f2937", "#78716c"];
  const styles: HairStyle[] = ["short", "curly", "wavy", "long"];
  return {
    gender,
    skin: skins[h % skins.length],
    hair: styles[(h >> 3) % styles.length],
    hairColor: hairs[(h >> 5) % hairs.length],
    shirt: shirts[(h >> 7) % shirts.length],
    trousers: trousers[(h >> 9) % trousers.length],
    shoes: "#18181b",
  };
}
