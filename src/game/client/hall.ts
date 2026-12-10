import * as THREE from "three";
import { POOL_TABLE, SNOOKER_TABLE, TableConfig } from "@/game/engine/physics";
import { createTable, TableBuild, POOL_CLOTH_DEFAULT, SNOOKER_CLOTH_DEFAULT } from "./table";
import { createChalkHolder, createCueRack, plasterTexture, scoreboardTexture, woodFloorTexture } from "./equipment";
import { Humanoid, randomAppearance } from "./humanoid";

export type Quality = "low" | "medium" | "high" | "ultra";

export interface TableInfo {
  id: string;
  kind: "pool" | "snooker";
  cfg: TableConfig;
  position: THREE.Vector3;
  build: TableBuild;
}

export interface Box2 {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface Hall {
  tables: TableInfo[];
  colliders: Box2[];
  bounds: Box2;
  racks: Array<{ group: THREE.Group; cues: THREE.Group[]; position: THREE.Vector3 }>;
  background: Humanoid[];
  lights: THREE.Light[];
  spawn: THREE.Vector3;
}

export const ROOM = { minX: -11.6, maxX: 11.6, minZ: -8.6, maxZ: 8.6, height: 4.6 };

export const TABLE_LAYOUT: Array<{ id: string; kind: "pool" | "snooker"; x: number; z: number; cloth?: string }> = [
  { id: "pool-1", kind: "pool", x: -7, z: -3 },
  { id: "pool-2", kind: "pool", x: -2, z: -3 },
  { id: "pool-3", kind: "pool", x: 3, z: -3 },
  { id: "pool-4", kind: "pool", x: -7, z: 3.5 },
  { id: "pool-5", kind: "pool", x: -2, z: 3.5 },
  { id: "snooker-1", kind: "snooker", x: 4.6, z: 3.5 },
];

export function buildHall(scene: THREE.Scene, quality: Quality, opts: { cloth?: string; wood?: string; pocket?: string; cue?: string }): Hall {
  const shadowsOn = quality !== "low";
  const shadowSize = quality === "ultra" ? 4096 : quality === "high" ? 2048 : 1024;
  const lights: THREE.Light[] = [];

  // ---- room shell ----
  const floorTex = woodFloorTexture();
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set(7, 5);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.maxX * 2, ROOM.maxZ * 2),
    new THREE.MeshPhysicalMaterial({ map: floorTex, roughness: 0.32, clearcoat: 0.5, clearcoatRoughness: 0.2 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const wallTex = plasterTexture("#d9cdb6");
  wallTex.wrapS = wallTex.wrapT = THREE.RepeatWrapping;
  wallTex.repeat.set(4, 2);
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.9 });
  const wainscot = new THREE.MeshPhysicalMaterial({ color: "#4a2f1d", roughness: 0.35, clearcoat: 0.6 });
  const walls: Array<[THREE.Vector3, THREE.Vector3, number]> = [
    [new THREE.Vector3(0, ROOM.height / 2, ROOM.minZ), new THREE.Vector3(ROOM.maxX * 2, ROOM.height, 0.1), 0],
    [new THREE.Vector3(0, ROOM.height / 2, ROOM.maxZ), new THREE.Vector3(ROOM.maxX * 2, ROOM.height, 0.1), 0],
    [new THREE.Vector3(ROOM.minX, ROOM.height / 2, 0), new THREE.Vector3(0.1, ROOM.height, ROOM.maxZ * 2), 0],
    [new THREE.Vector3(ROOM.maxX, ROOM.height / 2, 0), new THREE.Vector3(0.1, ROOM.height, ROOM.maxZ * 2), 0],
  ];
  for (const [p, s] of walls) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(s.x, s.y, s.z), wallMat);
    m.position.copy(p);
    m.receiveShadow = true;
    scene.add(m);
    // wainscot panel
    const w = new THREE.Mesh(new THREE.BoxGeometry(s.x > 1 ? s.x : 0.12, 1.1, s.z > 1 ? s.z : 0.12), wainscot);
    w.position.set(p.x, 0.55, p.z);
    w.receiveShadow = true;
    scene.add(w);
  }
  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(ROOM.maxX * 2, ROOM.maxZ * 2),
    new THREE.MeshStandardMaterial({ color: "#2b2118", roughness: 0.9 }),
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.y = ROOM.height;
  scene.add(ceiling);
  const beamMat = new THREE.MeshStandardMaterial({ color: "#3d2817", roughness: 0.6 });
  for (let x = -10; x <= 10; x += 4) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.4, ROOM.maxZ * 2), beamMat);
    b.position.set(x, ROOM.height - 0.2, 0);
    scene.add(b);
  }

  // windows on the back wall (z = minZ) with an emissive daylight backdrop
  const frameMat = new THREE.MeshStandardMaterial({ color: "#2a1d12", roughness: 0.5 });
  const glassMat = new THREE.MeshBasicMaterial({ color: "#bfe3ff" });
  for (const x of [-8, -3, 2, 7]) {
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.6), glassMat);
    glass.position.set(x, 2.2, ROOM.minZ + 0.06);
    scene.add(glass);
    for (const [w, h, px, py] of [[3.3, 0.1, 0, 0.9], [3.3, 0.1, 0, 3.5], [0.1, 2.7, -1.6, 2.2], [0.1, 2.7, 1.6, 2.2], [0.1, 2.7, 0, 2.2]] as const) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.12), frameMat);
      bar.position.set(x + px, py, ROOM.minZ + 0.09);
      scene.add(bar);
    }
  }
  // front door
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.3, 2.4, 0.08), new THREE.MeshStandardMaterial({ color: "#3f2a18", roughness: 0.4 }));
  door.position.set(-10.2, 1.2, ROOM.maxZ - 0.04);
  scene.add(door);

  // ---- ceiling lamps ----
  const lampShade = new THREE.MeshStandardMaterial({ color: "#1f2937", roughness: 0.6, emissive: "#fde68a", emissiveIntensity: 0.9, side: THREE.DoubleSide });
  const addLamp = (x: number, z: number, shadow: boolean, intensity: number) => {
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1.2, 6), new THREE.MeshStandardMaterial({ color: "#111" }));
    cord.position.set(x, ROOM.height - 0.6, z);
    scene.add(cord);
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.22, 24, 1, true), lampShade);
    shade.position.set(x, 2.95, z);
    shade.rotation.x = Math.PI;
    scene.add(shade);
    const spot = new THREE.SpotLight("#ffe4b5", intensity, 9, Math.PI / 4.2, 0.55, 1.6);
    spot.position.set(x, 2.9, z);
    spot.target.position.set(x, 0.78, z);
    if (shadow && shadowsOn) {
      spot.castShadow = true;
      spot.shadow.mapSize.set(shadowSize, shadowSize);
      spot.shadow.bias = -0.0004;
      spot.shadow.radius = 4;
    }
    scene.add(spot, spot.target);
    lights.push(spot);
  };

  const hemi = new THREE.HemisphereLight("#fff4e0", "#3b2a1c", 0.55);
  scene.add(hemi);
  lights.push(hemi);
  const fill = new THREE.PointLight("#ffd9a8", 6, 14, 1.4);
  fill.position.set(0, 3.6, 0);
  scene.add(fill);
  lights.push(fill);

  // ---- tables ----
  const tables: TableInfo[] = [];
  const colliders: Box2[] = [];
  for (const t of TABLE_LAYOUT) {
    const cfg = t.kind === "snooker" ? SNOOKER_TABLE : POOL_TABLE;
    const build = createTable(cfg, {
      cloth: t.cloth ?? opts.cloth ?? (t.kind === "snooker" ? SNOOKER_CLOTH_DEFAULT : POOL_CLOTH_DEFAULT),
      woodColor: opts.wood ?? "#4a2a16",
      pocketColor: opts.pocket ?? "#1f2937",
      name: t.id,
    });
    build.group.position.set(t.x, 0, t.z);
    scene.add(build.group);
    tables.push({ id: t.id, kind: t.kind, cfg, position: new THREE.Vector3(t.x, 0, t.z), build });
    colliders.push({
      minX: t.x - build.footprint.hx,
      maxX: t.x + build.footprint.hx,
      minZ: t.z - build.footprint.hz,
      maxZ: t.z + build.footprint.hz,
    });
    // chalk holder on the near rail (one per table)
    const ch = createChalkHolder();
    ch.position.copy(build.chalkHolder);
    build.group.add(ch);
    // lamp above each table
    addLamp(t.x, t.z, t.id === "pool-2" || t.id === "snooker-1", t.kind === "snooker" ? 70 : 55);
  }

  // ---- furniture ----
  const leather = new THREE.MeshPhysicalMaterial({ color: "#5b3a29", roughness: 0.55, sheen: 0.4 });
  const sofa = (x: number, z: number, rotY: number) => {
    const g = new THREE.Group();
    const base = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.45, 0.9), leather);
    base.position.y = 0.3;
    const back = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.6, 0.22), leather);
    back.position.set(0, 0.75, -0.34);
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.9), leather);
    armL.position.set(-1.1, 0.6, 0);
    const armR = armL.clone();
    armR.position.x = 1.1;
    for (const m of [base, back, armL, armR]) {
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    scene.add(g);
    colliders.push({ minX: x - 1.4, maxX: x + 1.4, minZ: z - 1.0, maxZ: z + 1.0 });
  };
  sofa(-9.5, 7.6, 0);
  sofa(-6, 7.6, 0);

  const desk = new THREE.Mesh(
    new THREE.BoxGeometry(3.2, 1.05, 0.9),
    new THREE.MeshPhysicalMaterial({ color: "#3b2415", roughness: 0.35, clearcoat: 0.8 }),
  );
  desk.position.set(9.3, 0.52, -6.5);
  desk.castShadow = true;
  scene.add(desk);
  colliders.push({ minX: 7.6, maxX: 11.0, minZ: -7.1, maxZ: -5.9 });
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 1.3),
    new THREE.MeshBasicMaterial({ map: scoreboardTexture("ARENA CLUB", ["Ranked: open", "Pool tables: 5", "Snooker: 1", "Shop open 24/7"]) }),
  );
  board.position.set(9.3, 2.5, ROOM.minZ + 0.15);
  scene.add(board);

  // plants
  for (const [x, z] of [[-10.9, -7.8], [10.9, 7.8]] as const) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.5, 18), new THREE.MeshStandardMaterial({ color: "#7c2d12", roughness: 0.8 }));
    pot.position.set(x, 0.25, z);
    scene.add(pot);
    const leaves = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), new THREE.MeshStandardMaterial({ color: "#166534", roughness: 0.9 }));
    leaves.position.set(x, 1.0, z);
    leaves.scale.set(1, 1.3, 1);
    scene.add(leaves);
  }

  // cue racks on the left wall
  const racks: Hall["racks"] = [];
  for (const z of [-5.5, -1.5]) {
    const rack = createCueRack(6, "#4a2a16");
    rack.group.rotation.y = Math.PI / 2;
    rack.group.position.set(ROOM.minX + 0.12, 0, z);
    scene.add(rack.group);
    racks.push({ group: rack.group, cues: rack.cues, position: rack.group.position.clone() });
  }

  // background players (seated on sofas and standing)
  const background: Humanoid[] = [];
  const bgSpots: Array<[number, number, number, "sit" | "stand"]> = [
    [-9.5, 7.2, 0, "sit"],
    [-6.0, 7.2, 0, "sit"],
    [8.1, -2.5, Math.PI, "stand"],
  ];
  bgSpots.forEach(([x, z, yaw, st], i) => {
    const h = new Humanoid(randomAppearance(`bg${i}`, i % 2 ? "female" : "male"));
    h.setPlacement(new THREE.Vector3(x, st === "sit" ? 0.45 : 0, z), yaw);
    scene.add(h.root);
    h.update(0, 0, { stance: st === "sit" ? "sit" : "stand", headLook: new THREE.Vector3(0, 1, 0) });
    background.push(h);
  });

  return {
    tables,
    colliders,
    bounds: { minX: ROOM.minX + 0.4, maxX: ROOM.maxX - 0.4, minZ: ROOM.minZ + 0.4, maxZ: ROOM.maxZ - 0.4 },
    racks,
    background,
    lights,
    spawn: new THREE.Vector3(0, 0, 6.2),
  };
}
