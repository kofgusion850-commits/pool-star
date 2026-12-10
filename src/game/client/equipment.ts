import * as THREE from "three";

/* ---------- canvas textures ---------- */
export function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  draw(ctx);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function woodFloorTexture(): THREE.CanvasTexture {
  return canvasTexture(1024, 1024, (ctx) => {
    const planks = 8;
    for (let i = 0; i < planks; i++) {
      const y = (i * 1024) / planks;
      const hue = 26 + (i % 3) * 2;
      ctx.fillStyle = `hsl(${hue}, ${42 + (i % 2) * 6}%, ${26 + (i % 4) * 2.5}%)`;
      ctx.fillRect(0, y, 1024, 1024 / planks + 1);
      for (let g = 0; g < 46; g++) {
        ctx.strokeStyle = `rgba(20,10,4,${0.05 + Math.random() * 0.12})`;
        ctx.lineWidth = 0.6 + Math.random() * 1.6;
        ctx.beginPath();
        const yy = y + Math.random() * (1024 / planks);
        ctx.moveTo(0, yy);
        for (let x = 0; x <= 1024; x += 64) ctx.lineTo(x, yy + Math.sin(x * 0.01 + g) * 3 + (Math.random() - 0.5) * 2);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      ctx.fillRect(0, y, 1024, 2);
    }
    for (let k = 0; k < 900; k++) {
      ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`;
      ctx.fillRect(Math.random() * 1024, Math.random() * 1024, 2, 2);
    }
  });
}

export function plasterTexture(base: string): THREE.CanvasTexture {
  return canvasTexture(512, 512, (ctx) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 3000; i++) {
      const v = Math.random() * 14 - 7;
      ctx.fillStyle = `rgba(${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${Math.abs(v) / 120})`;
      ctx.fillRect(Math.random() * 512, Math.random() * 512, 3, 3);
    }
  });
}

export function clothTexture(color: string): THREE.CanvasTexture {
  return canvasTexture(512, 512, (ctx) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 9000; i++) {
      ctx.fillStyle = Math.random() > 0.5 ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.05)";
      ctx.fillRect(Math.random() * 512, Math.random() * 512, 1, 1);
    }
  });
}

export function scoreboardTexture(title: string, lines: string[]): THREE.CanvasTexture {
  return canvasTexture(512, 256, (ctx) => {
    ctx.fillStyle = "#0b1220";
    ctx.fillRect(0, 0, 512, 256);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, 500, 244);
    ctx.fillStyle = "#fde68a";
    ctx.font = "bold 36px sans-serif";
    ctx.fillText(title, 26, 58);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "28px sans-serif";
    lines.slice(0, 5).forEach((l, i) => ctx.fillText(l, 26, 110 + i * 34));
  });
}

/* ---------- balls ---------- */
export const BALL_COLORS: Record<number, string> = {
  0: "#f8f8f2",
  1: "#f7d117",
  2: "#1d4ed8",
  3: "#dc2626",
  4: "#6d28d9",
  5: "#f97316",
  6: "#166534",
  7: "#7f1d1d",
  8: "#0a0a0a",
  9: "#f7d117",
  10: "#1d4ed8",
  11: "#dc2626",
  12: "#6d28d9",
  13: "#f97316",
  14: "#166534",
  15: "#7f1d1d",
};

const SNOOKER_COLORS: Record<number, string> = {
  16: "#f7d117",
  17: "#15803d",
  18: "#7c2d12",
  19: "#1d4ed8",
  20: "#f472b6",
  21: "#0a0a0a",
};

export function ballColor(id: number): string {
  if (id >= 16) return SNOOKER_COLORS[id] ?? "#ffffff";
  if (id >= 1 && id <= 15) return id >= 1 && id <= 15 && id < 16 && id >= 9 ? BALL_COLORS[id] : BALL_COLORS[id];
  return "#f8f8f2";
}

const ballMatCache = new Map<number, THREE.MeshPhysicalMaterial>();
let sharedSphere: THREE.SphereGeometry | null = null;

export function createBall(id: number, radius: number): THREE.Mesh {
  if (!sharedSphere) sharedSphere = new THREE.SphereGeometry(1, 40, 28);
  let mat = ballMatCache.get(id);
  if (!mat) {
    const isCue = id === 0;
    const isStripe = id >= 9 && id <= 15;
    const color = ballColor(id);
    const tex = canvasTexture(512, 256, (ctx) => {
      ctx.fillStyle = "#f8f8f2";
      ctx.fillRect(0, 0, 512, 256);
      if (isStripe) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 512, 256);
        ctx.fillStyle = "#f8f8f2";
        ctx.fillRect(0, 70, 512, 116);
      } else if (!isCue) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 512, 256);
      }
      if (!isCue) {
        ctx.fillStyle = "#f8f8f2";
        ctx.beginPath();
        ctx.arc(256, 128, 46, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#111";
        ctx.font = "bold 58px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(id), 256, 134);
      }
    });
    mat = new THREE.MeshPhysicalMaterial({
      map: tex,
      roughness: 0.14,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      ior: 1.5,
    });
    ballMatCache.set(id, mat);
  }
  const m = new THREE.Mesh(sharedSphere, mat);
  m.scale.setScalar(radius);
  m.castShadow = true;
  m.receiveShadow = false;
  m.userData.ballId = id;
  return m;
}

/* ---------- cue ---------- */
export interface CueStyle {
  shaft: string;
  wrap: string;
  name: string;
}

export function cueStyleFor(code: string | undefined): CueStyle {
  switch (code) {
    case "cue_ebony_pro":
      return { shaft: "#1c1917", wrap: "#7c2d12", name: "ebony" };
    case "cue_carbon_pro":
      return { shaft: "#262626", wrap: "#b91c1c", name: "carbon" };
    case "cue_rosewood_premium":
      return { shaft: "#4a1d10", wrap: "#0f172a", name: "rosewood" };
    case "cue_snooker_classic":
      return { shaft: "#7a4a22", wrap: "#1e293b", name: "snooker" };
    case "cue_gold_legend":
      return { shaft: "#b45309", wrap: "#fde68a", name: "gold" };
    case "cue_aurora_limited":
      return { shaft: "#1e1b4b", wrap: "#22d3ee", name: "aurora" };
    default:
      return { shaft: "#c9a46a", wrap: "#1e3a8a", name: "maple" };
  }
}

/**
 * Cue built as a lathe (tapered tip, ferrule, shaft, butt cap). Local axis: +Z points
 * from the butt to the tip; the cue tip is at z = 0 and the butt at z = -1.45.
 */
export function createCue(style: CueStyle): THREE.Group {
  const g = new THREE.Group();
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.0042, 0.0),
    new THREE.Vector2(0.006, 0.02),
    new THREE.Vector2(0.0072, 0.03),
    new THREE.Vector2(0.0068, 0.035),
    new THREE.Vector2(0.0135, 0.4),
    new THREE.Vector2(0.0125, 0.42),
    new THREE.Vector2(0.0155, 0.6),
    new THREE.Vector2(0.0165, 0.62),
    new THREE.Vector2(0.0145, 0.63),
    new THREE.Vector2(0.0155, 0.9),
    new THREE.Vector2(0.0185, 1.3),
    new THREE.Vector2(0.0235, 1.42),
    new THREE.Vector2(0.0245, 1.45),
  ];
  const geo = new THREE.LatheGeometry(profile, 32);
  // lathe is around Y; rotate so the cue runs along -Z (tip at z=0, butt at z=-1.45)
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, 0);
  const wood = new THREE.MeshPhysicalMaterial({ color: style.shaft, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const shaft = new THREE.Mesh(geo, wood);
  shaft.castShadow = true;
  g.add(shaft);
  // Lathe rotated: profile y (0..1.45) maps to -z after rotateX(+90deg): z = y? Keep consistent by mirroring
  shaft.geometry.computeVertexNormals();
  const wrap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0168, 0.0168, 0.2, 24),
    new THREE.MeshStandardMaterial({ color: style.wrap, roughness: 0.85, metalness: 0 }),
  );
  wrap.rotation.x = Math.PI / 2;
  wrap.position.z = 0.8;
  g.add(wrap);
  const tip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0069, 0.0069, 0.012, 20),
    new THREE.MeshStandardMaterial({ color: "#2563eb", roughness: 0.9 }),
  );
  tip.rotation.x = Math.PI / 2;
  tip.position.z = 0.005;
  g.add(tip);
  return g;
}

/** Chalk cube (blue). */
export function createChalk(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.032, 0.016, 0.02),
    new THREE.MeshStandardMaterial({ color: "#3b82f6", roughness: 0.95 }),
  );
  g.add(body);
  return g;
}

/** Wall-mounted cue rack with simple slots. Returns the group and slot meshes. */
export function createCueRack(count: number, color: string): { group: THREE.Group; cues: THREE.Group[] } {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.2, 0.05), wood);
  board.position.y = 1.5;
  g.add(board);
  const cues: THREE.Group[] = [];
  for (let i = 0; i < count; i++) {
    const x = -0.55 + (i * 1.1) / Math.max(1, count - 1);
    const c = createCue(cueStyleFor(undefined));
    // stand the cue upright in its slot: tip at the bottom, butt up
    c.scale.setScalar(0.5);
    c.rotation.x = -Math.PI / 2;
    c.position.set(x, 0.95, 0.08);
    g.add(c);
    cues.push(c);
  }
  return { group: g, cues };
}

/** Chalk holder: small brass cup on a table rail. */
export function createChalkHolder(): THREE.Group {
  const g = new THREE.Group();
  const cup = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.02, 0.03, 16),
    new THREE.MeshStandardMaterial({ color: "#b45309", metalness: 0.8, roughness: 0.35 }),
  );
  cup.position.y = 0.015;
  g.add(cup);
  return g;
}
