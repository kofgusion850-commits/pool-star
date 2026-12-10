/**
 * Rank tiers, divisions and rating math. Pure functions, shared by the UI and
 * the server (the server is the only place where rating is written).
 */

export const TIERS = [
  { name: "Noob", color: "#9ca3af", accent: "#e5e7eb" },
  { name: "Beginner", color: "#84cc16", accent: "#d9f99d" },
  { name: "Amateur", color: "#22c55e", accent: "#bbf7d0" },
  { name: "Intermediate", color: "#06b6d4", accent: "#a5f3fc" },
  { name: "Advanced", color: "#3b82f6", accent: "#bfdbfe" },
  { name: "Expert", color: "#6366f1", accent: "#c7d2fe" },
  { name: "Master", color: "#8b5cf6", accent: "#ddd6fe" },
  { name: "Grand Master", color: "#d946ef", accent: "#f5d0fe" },
  { name: "Epic", color: "#f43f5e", accent: "#fecdd3" },
  { name: "Legendary", color: "#f59e0b", accent: "#fde68a" },
  { name: "Mythic", color: "#14b8a6", accent: "#99f6e4" },
  { name: "Champion", color: "#facc15", accent: "#fef08a" },
] as const;

/** Each tier has 5 divisions (stars I..V); each division needs 100 points. */
export const POINTS_PER_DIVISION = 100;
export const DIVISIONS_PER_TIER = 5;
export const POINTS_PER_TIER = POINTS_PER_DIVISION * DIVISIONS_PER_TIER;
export const MAX_POINTS = TIERS.length * POINTS_PER_TIER - 1;

export interface RankInfo {
  tierIndex: number;
  tierName: string;
  color: string;
  accent: string;
  division: number; // 1..5 (V..I displayed as stars)
  stars: number; // filled stars inside the division 0..4
  pointsInDivision: number;
  progress: number; // 0..1 inside the division
  points: number;
}

export function rankInfo(points: number): RankInfo {
  const p = Math.max(0, Math.min(MAX_POINTS, Math.floor(points)));
  const tierIndex = Math.floor(p / POINTS_PER_TIER);
  const inTier = p % POINTS_PER_TIER;
  const division = Math.floor(inTier / POINTS_PER_DIVISION) + 1;
  const pointsInDivision = inTier % POINTS_PER_DIVISION;
  const tier = TIERS[tierIndex];
  return {
    tierIndex,
    tierName: tier.name,
    color: tier.color,
    accent: tier.accent,
    division,
    stars: Math.floor(pointsInDivision / 20),
    pointsInDivision,
    progress: pointsInDivision / POINTS_PER_DIVISION,
    points: p,
  };
}

/**
 * Rating change for one ranked human-vs-human result.
 * - Beating higher-ranked players pays more.
 * - Losing to lower-ranked players costs more.
 * - Repeated wins over the same opponent in 24h earn nothing (anti-farming).
 */
export function ratingDelta(
  won: boolean,
  myPoints: number,
  oppPoints: number,
  sameOpponentWinsIn24h: number,
): number {
  const myTier = rankInfo(myPoints).tierIndex;
  const oppTier = rankInfo(oppPoints).tierIndex;
  if (won) {
    if (sameOpponentWinsIn24h >= 3) return 0;
    const d = 25 + 3 * (oppTier - myTier);
    return Math.max(10, Math.min(40, d));
  }
  const d = 20 + 2 * (myTier - oppTier);
  return -Math.max(12, Math.min(30, d));
}

/** Current season id. Configure with SEASON_ID env; defaults to a yearly id. */
export function currentSeason(): string {
  return process.env.SEASON_ID ?? "S1-2026";
}

/** Points after a season soft reset: keeps progress but pulls ranks toward the middle. */
export function seasonSoftReset(points: number): number {
  const tier = Math.floor(points / POINTS_PER_TIER);
  const target = Math.max(0, tier - 1) * POINTS_PER_TIER;
  return Math.max(0, Math.min(points, Math.floor(target + (points - tier * POINTS_PER_TIER) * 0.5)));
}
