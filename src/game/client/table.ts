import * as THREE from "three";
import { TableConfig } from "@/game/engine/physics";
import { clothTexture } from "./equipment";

export const TABLE_HEIGHT = 0.78;

export interface TableBuild {
  group: THREE.Group;
  /** world-space chalk holder offsets relative to table centre (local) */
  chalkHolder: THREE.Vector3;
  /** half-extents including rails, used by collision */
  footprint: { hx: number; hz: number };
  clothY: number;
}

export interface TableOptions {
  cloth: string;
  woodColor: string;
  pocketColor: string;
  name: string;
}

/**
 * Builds a table in local coordinates: centre at origin, long axis along X,
 * cloth surface at TABLE_HEIGHT. Physics coordinates (metres) match 1:1.
 */
export function createTable(cfg: TableConfig, opts: TableOptions): TableBuild {
  const g = new THREE.Group();
  g.name = opts.name;
  const wood = new THREE.MeshPhysicalMaterial({ color: opts.woodColor, roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.25 });
  const rubber = new THREE.MeshStandardMaterial({ color: "#14532d", roughness: 0.55 });
  const clothMat = new THREE.MeshPhysicalMaterial({
    map: clothTexture(opts.cloth),
    roughness: 0.82,
    sheen: 0.6,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color("#6ee7b7"),
  });
  const pocketMat = new THREE.MeshStandardMaterial({ color: opts.pocketColor, roughness: 0.6 });

  const { halfL, halfW } = cfg;
  const railW = 0.16;
  const railH = 0.1;
  const railY = TABLE_HEIGHT - railH / 2 + 0.005;

  // cloth/slate
  const slate = new THREE.Mesh(new THREE.BoxGeometry(halfL * 2 + 0.04, 0.05, halfW * 2 + 0.04), new THREE.MeshStandardMaterial({ color: "#111827", roughness: 0.7 }));
  slate.position.y = TABLE_HEIGHT - 0.03;
  slate.receiveShadow = true;
  g.add(slate);
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(halfL * 2, halfW * 2), clothMat);
  cloth.rotation.x = -Math.PI / 2;
  cloth.position.y = TABLE_HEIGHT + 0.001;
  cloth.receiveShadow = true;
  g.add(cloth);

  // wooden rails (outer frame)
  const longRail = new THREE.BoxGeometry(halfL * 2 + railW * 2, railH, railW);
  const shortRail = new THREE.BoxGeometry(railW, railH, halfW * 2 + railW * 2 - 0.02);
  for (const s of [-1, 1]) {
    const r = new THREE.Mesh(longRail, wood);
    r.position.set(0, railY, s * (halfW + railW / 2));
    r.castShadow = true;
    g.add(r);
    const e = new THREE.Mesh(shortRail, wood);
    e.position.set(s * (halfL + railW / 2), railY, 0);
    e.castShadow = true;
    g.add(e);
  }

  // rubber cushions with gaps at middle pockets
  const cushT = 0.035;
  const gap = cfg.kind === "snooker" ? 0.12 : 0.14;
  const longSeg = halfL - 0.085 - gap / 2;
  for (const s of [-1, 1]) {
    for (const side of [-1, 1]) {
      const seg = new THREE.Mesh(new THREE.BoxGeometry(longSeg, 0.03, cushT), rubber);
      seg.position.set(side * (gap / 2 + longSeg / 2), TABLE_HEIGHT - 0.012, s * (halfW + cushT / 2));
      g.add(seg);
    }
  }
  const shortLen = halfW * 2 - 0.12;
  for (const s of [-1, 1]) {
    const seg = new THREE.Mesh(new THREE.BoxGeometry(cushT, 0.03, shortLen), rubber);
    seg.position.set(s * (halfL + cushT / 2), TABLE_HEIGHT - 0.012, 0);
    g.add(seg);
  }

  // pockets: dark open holes with leather rim
  for (const p of cfg.pockets) {
    const hole = new THREE.Mesh(
      new THREE.CylinderGeometry(p.r, p.r * 0.8, 0.16, 24, 1, true),
      new THREE.MeshStandardMaterial({ color: "#050505", side: THREE.DoubleSide, roughness: 1 }),
    );
    hole.position.set(p.x, TABLE_HEIGHT - 0.08, p.z);
    g.add(hole);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(p.r, 0.0045, 8, 28), pocketMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(p.x, TABLE_HEIGHT + 0.002, p.z);
    g.add(rim);
    const net = new THREE.Mesh(new THREE.CircleGeometry(p.r * 0.95, 20), new THREE.MeshBasicMaterial({ color: "#000" }));
    net.rotation.x = -Math.PI / 2;
    net.position.set(p.x, TABLE_HEIGHT - 0.01, p.z);
    g.add(net);
  }

  // legs and apron
  const legGeo = new THREE.CylinderGeometry(0.04, 0.05, TABLE_HEIGHT - 0.06, 18);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, wood);
      leg.position.set(sx * (halfL - 0.12), (TABLE_HEIGHT - 0.06) / 2, sz * (halfW - 0.1));
      leg.castShadow = true;
      g.add(leg);
    }
  }
  const footBox = new THREE.BoxGeometry(halfL * 2 - 0.2, 0.08, 0.03);
  for (const s of [-1, 1]) {
    const f = new THREE.Mesh(footBox, wood);
    f.position.set(0, 0.12, s * (halfW - 0.1));
    g.add(f);
  }

  return {
    group: g,
    chalkHolder: new THREE.Vector3(halfL - 0.25, TABLE_HEIGHT + 0.03, -halfW - railW - 0.01),
    footprint: { hx: halfL + railW + 0.35, hz: halfW + railW + 0.35 },
    clothY: TABLE_HEIGHT + 0.002,
  };
}

export const POOL_CLOTH_DEFAULT = "#0f6b3d";
export const SNOOKER_CLOTH_DEFAULT = "#0b5c36";
